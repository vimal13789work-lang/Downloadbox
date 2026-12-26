"""YouTube inspection and background download engine powered by yt-dlp and ffmpeg."""

from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import threading
import time
import unicodedata
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional
from urllib.parse import parse_qs, urlparse

import yt_dlp

from app.extras import parse_timestamp
from app.models import (
    ChapterItem,
    CreateJobRequest,
    DownloadItemInput,
    HealthResponse,
    InspectMode,
    InspectResponse,
    JobItemState,
    JobState,
    OutputFormat,
    ProcessingOptions,
    StatsResponse,
    SubtitleInfo,
    VideoItem,
)

logger = logging.getLogger("downloadbox")

ALLOWED_YOUTUBE_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
}

AUDIO_FORMATS = {"mp3", "wav", "flac", "m4a", "opus"}
VIDEO_FORMATS = {"mp4", "webm", "mkv"}

BASE_DIR = Path(__file__).resolve().parent.parent
DOWNLOAD_ROOT = Path(os.environ.get("DOWNLOAD_DIR", str(BASE_DIR / "downloads"))).resolve()
DOWNLOAD_ROOT.mkdir(parents=True, exist_ok=True)

JOB_TTL_SECONDS = int(os.environ.get("JOB_TTL_SECONDS", str(60 * 60)))  # 1 hour default
MAX_PLAYLIST_ITEMS = int(os.environ.get("MAX_PLAYLIST_ITEMS", "200"))
MAX_WORKERS = int(os.environ.get("MAX_WORKERS", "3"))
MAX_ACTIVE_JOBS = int(os.environ.get("MAX_ACTIVE_JOBS", "12"))
COOKIES_FILE = os.environ.get("YTDLP_COOKIES_FILE", "").strip() or None


class DownloadCancelled(Exception):
    """Raised inside a yt-dlp progress hook when a user cancels a job."""


class ValidationError(ValueError):
    """Raised when user input fails URL or parameter validation."""


class ExtractionError(RuntimeError):
    """Raised when yt-dlp cannot extract metadata for the provided URL."""


class CapacityError(RuntimeError):
    """Raised when the server queue is temporarily at capacity."""


def format_duration(seconds: Optional[float | int]) -> str:
    """Format seconds as M:SS or H:MM:SS."""
    if seconds is None or seconds < 0:
        return "—"
    total = int(round(seconds))
    hours, rem = divmod(total, 3600)
    minutes, secs = divmod(rem, 60)
    if hours > 0:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes}:{secs:02d}"


def format_speed(bytes_per_sec: Optional[float]) -> Optional[str]:
    if not bytes_per_sec or bytes_per_sec <= 0:
        return None
    if bytes_per_sec >= 1024 * 1024:
        return f"{bytes_per_sec / (1024 * 1024):.1f} MB/s"
    if bytes_per_sec >= 1024:
        return f"{bytes_per_sec / 1024:.0f} KB/s"
    return f"{bytes_per_sec:.0f} B/s"


def format_eta(seconds: Optional[float | int]) -> Optional[str]:
    if seconds is None or seconds < 0:
        return None
    return format_duration(seconds)


def sanitize_filename(name: str, fallback: str = "download", max_len: int = 100) -> str:
    """Produce a cross-platform safe filename stem without path separators."""
    text = unicodedata.normalize("NFKC", name or "").strip()
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", text)
    text = re.sub(r"\s+", " ", text).strip(" .")
    if len(text) > max_len:
        text = text[:max_len].rstrip(" .")
    return text or fallback


def parse_youtube_url(raw_url: str) -> tuple[str, Optional[str], Optional[str]]:
    """Validate and clean a YouTube URL, returning (normalized_url, video_id, playlist_id)."""
    url = (raw_url or "").strip()
    if not url:
        raise ValidationError("Please enter a YouTube video or playlist URL.")

    if not url.startswith(("http://", "https://")):
        if url.startswith(("www.youtube.com", "youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be")):
            url = f"https://{url}"
        else:
            raise ValidationError("URL must start with https:// and point to YouTube.")

    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_YOUTUBE_HOSTS:
        raise ValidationError("Only YouTube URLs (youtube.com, music.youtube.com, youtu.be) are supported.")

    query = parse_qs(parsed.query)
    playlist_id = query.get("list", [None])[0]
    video_id: Optional[str] = None

    if host in ("youtu.be", "www.youtu.be"):
        candidate = parsed.path.strip("/").split("/")[0]
        video_id = candidate or None
    elif parsed.path.startswith(("/shorts/", "/embed/", "/live/")):
        parts = [p for p in parsed.path.split("/") if p]
        if len(parts) >= 2:
            video_id = parts[1]
    elif "v" in query:
        video_id = query["v"][0] or None

    if not video_id and not playlist_id and not parsed.path.startswith("/playlist"):
        raise ValidationError("Please paste a specific YouTube video or playlist URL.")

    # Return cleaned URL without tracking params like si=, feature=, pp=
    if playlist_id and not video_id:
        clean_url = f"https://www.youtube.com/playlist?list={playlist_id}"
    elif video_id and playlist_id:
        clean_url = f"https://www.youtube.com/watch?v={video_id}&list={playlist_id}"
    elif video_id:
        clean_url = f"https://www.youtube.com/watch?v={video_id}"
    else:
        clean_url = url

    return clean_url, video_id, playlist_id


def _pick_thumbnail(entry: dict[str, Any], video_id: Optional[str] = None) -> Optional[str]:
    thumb = entry.get("thumbnail")
    if isinstance(thumb, str) and thumb.startswith("http"):
        return thumb
    thumbnails = entry.get("thumbnails")
    if isinstance(thumbnails, list) and thumbnails:
        best = sorted(
            [t for t in thumbnails if isinstance(t, dict) and isinstance(t.get("url"), str)],
            key=lambda t: (t.get("width") or 0) * (t.get("height") or 0),
        )
        if best:
            return best[-1]["url"]
    if video_id and re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        return f"https://i.ytimg.com/vi/{video_id}/mqdefault.jpg"
    return None


def _is_unavailable_entry(entry: dict[str, Any]) -> bool:
    title = (entry.get("title") or "").strip().lower()
    if title in ("[private video]", "[deleted video]", "private video", "deleted video"):
        return True
    availability = (entry.get("availability") or "").strip().lower()
    if availability in ("private", "needs_auth", "subscriber_only"):
        return True
    return False


def _detect_ffmpeg() -> tuple[bool, Optional[str]]:
    path = shutil.which("ffmpeg")
    if not path:
        return False, None
    try:
        out = subprocess.run([path, "-version"], capture_output=True, text=True, timeout=5, check=False)
        first_line = (out.stdout or "").splitlines()[0] if out.stdout else None
        if first_line:
            match = re.search(r"ffmpeg version\s+([^\s]+)", first_line)
            return True, match.group(1) if match else first_line
        return True, None
    except Exception:
        return True, None


def _clean_yt_error(exc: Exception) -> str:
    msg = str(exc)
    msg = re.sub(r"\x1b\[[0-9;]*m", "", msg)
    msg = re.sub(r"^ERROR:\s*", "", msg).strip()
    if len(msg) > 220:
        msg = msg[:220].rstrip() + "…"
    return msg or "Unexpected error while processing video."


def _dir_size_bytes(directory: Path) -> int:
    total = 0
    if not directory.exists():
        return 0
    for p in directory.rglob("*"):
        if p.is_file():
            try:
                total += p.stat().st_size
            except OSError:
                pass
    return total


def _quality_label(fmt: OutputFormat, audio_bitrate: str, video_quality: str, opts: ProcessingOptions) -> str:
    fmt_up = fmt.upper()
    if fmt == "wav":
        ch = "Mono" if opts.channels == "mono" else "Stereo"
        sr = f"{int(opts.sample_rate) / 1000:g} kHz"
        return f"WAV · {sr} {ch}"
    if fmt == "flac":
        ch = "Mono" if opts.channels == "mono" else "Stereo"
        return f"FLAC · Lossless {ch}"
    if fmt in ("mp3", "m4a", "opus"):
        ch = " Mono" if opts.channels == "mono" else ""
        return f"{fmt_up} · {audio_bitrate} kbps{ch}"
    res = "Best" if video_quality == "best" else f"{video_quality}p"
    return f"{fmt_up} · {res}"


def _build_options_summary(opts: ProcessingOptions, fmt: OutputFormat) -> list[str]:
    tags: list[str] = []
    if opts.trim_start or opts.trim_end:
        tags.append(f"Trim {opts.trim_start or '0:00'}–{opts.trim_end or 'end'}")
    if opts.normalize_audio:
        tags.append("Normalized")
    if abs(opts.speed - 1.0) > 0.01:
        tags.append(f"{opts.speed:g}× speed")
    if opts.fade_in > 0 or opts.fade_out > 0:
        tags.append(f"Fade {opts.fade_in:g}s/{opts.fade_out:g}s")
    if opts.subtitle_mode != "off":
        tags.append(f"Subs: {opts.subtitle_mode.upper()} ({opts.subtitle_lang})")
    if opts.sponsorblock_categories:
        tags.append(f"SponsorBlock ({len(opts.sponsorblock_categories)})")
    if opts.split_chapters:
        tags.append("Split chapters")
    if fmt in VIDEO_FORMATS and opts.video_codec != "auto":
        tags.append("H.264" if opts.video_codec == "h264" else "VP9/AV1")
    if fmt in VIDEO_FORMATS and opts.fps_cap == "30":
        tags.append("≤30fps")
    if opts.metadata_overrides and any(
        [opts.metadata_overrides.artist, opts.metadata_overrides.album, opts.metadata_overrides.year, opts.metadata_overrides.genre]
    ):
        tags.append("Custom tags")
    return tags


def _extract_chapters(info: dict[str, Any]) -> list[ChapterItem]:
    raw = info.get("chapters") or []
    chapters: list[ChapterItem] = []
    for ch in raw:
        if not isinstance(ch, dict):
            continue
        start = float(ch.get("start_time") or 0.0)
        end = float(ch.get("end_time") or start)
        chapters.append(
            ChapterItem(
                title=str(ch.get("title") or "Chapter"),
                start_time=start,
                end_time=end,
                start_text=format_duration(start),
                end_text=format_duration(end),
            )
        )
    return chapters


def _extract_subtitles(info: dict[str, Any]) -> list[SubtitleInfo]:
    result: list[SubtitleInfo] = []
    seen: set[str] = set()
    for is_auto, key in ((False, "subtitles"), (True, "automatic_captions")):
        subs = info.get(key) or {}
        if not isinstance(subs, dict):
            continue
        for code, entries in subs.items():
            if code in seen or code == "live_chat":
                continue
            name = code
            if isinstance(entries, list) and entries and isinstance(entries[0], dict):
                name = str(entries[0].get("name") or code)
            seen.add(code)
            result.append(SubtitleInfo(code=code, name=name, is_auto=is_auto))
    # Prioritize common languages first
    priority = {"en": 0, "en-US": 1, "hi": 2, "es": 3, "fr": 4, "de": 5, "ja": 6}
    result.sort(key=lambda s: (1 if s.is_auto else 0, priority.get(s.code, 99), s.code))
    return result[:24]


def _extract_heights(info: dict[str, Any]) -> list[int]:
    formats = info.get("formats") or []
    heights = {
        int(f["height"])
        for f in formats
        if isinstance(f, dict) and isinstance(f.get("height"), int) and f.get("vcodec") not in (None, "none")
    }
    standard = [2160, 1440, 1080, 720, 480, 360, 240]
    found = [h for h in standard if h in heights]
    return found or sorted(heights, reverse=True)[:6]


def inspect_youtube_url(raw_url: str, mode: InspectMode = "auto") -> InspectResponse:
    """Fetch metadata for a single video or playlist without downloading media."""
    url, video_id, playlist_id = parse_youtube_url(raw_url)
    has_playlist_context = bool(playlist_id)

    is_mix = bool(playlist_id and playlist_id.startswith("RD"))
    if mode == "playlist":
        if not playlist_id:
            raise ValidationError("This URL does not contain a playlist.")
        target_as_playlist = True
    elif mode == "video":
        target_as_playlist = False
    else:
        target_as_playlist = bool(playlist_id and (not video_id or not is_mix))

    if target_as_playlist and playlist_id:
        inspect_target = f"https://www.youtube.com/playlist?list={playlist_id}"
        opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "extract_flat": "in_playlist",
            "playlistend": MAX_PLAYLIST_ITEMS,
            "ignoreerrors": True,
            "no_color": True,
            "socket_timeout": 20,
        }
    else:
        inspect_target = f"https://www.youtube.com/watch?v={video_id}" if video_id else url
        opts = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "noplaylist": True,
            "no_color": True,
            "socket_timeout": 20,
        }

    if COOKIES_FILE and Path(COOKIES_FILE).is_file():
        opts["cookiefile"] = COOKIES_FILE

    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(inspect_target, download=False)
    except yt_dlp.utils.DownloadError as exc:
        raise ExtractionError(_clean_yt_error(exc)) from exc
    except Exception as exc:
        raise ExtractionError(f"Could not inspect URL: {_clean_yt_error(exc)}") from exc

    if not info:
        raise ExtractionError("No video or playlist metadata found. Check that the URL is public and valid.")

    if target_as_playlist or info.get("_type") == "playlist":
        raw_entries = info.get("entries") or []
        items: list[VideoItem] = []
        seen_ids: set[str] = set()
        total_duration = 0
        idx = 1
        for entry in raw_entries:
            if not isinstance(entry, dict):
                continue
            eid = str(entry.get("id") or f"item-{idx}")
            if eid in seen_ids:
                continue
            seen_ids.add(eid)
            entry_url = entry.get("url") or ""
            if not entry_url.startswith("http"):
                entry_url = f"https://www.youtube.com/watch?v={eid}" if re.fullmatch(r"[A-Za-z0-9_-]{11}", eid) else ""
            duration = entry.get("duration")
            dur_int = int(round(duration)) if isinstance(duration, (int, float)) and duration >= 0 else None
            available = bool(entry_url) and not _is_unavailable_entry(entry)
            if dur_int and available:
                total_duration += dur_int
            items.append(
                VideoItem(
                    id=eid,
                    index=idx,
                    title=str(entry.get("title") or "Untitled video"),
                    url=entry_url or f"https://www.youtube.com/watch?v={eid}",
                    duration=dur_int,
                    duration_text=format_duration(dur_int),
                    channel=entry.get("channel") or entry.get("uploader"),
                    thumbnail=_pick_thumbnail(entry, eid),
                    availability=entry.get("availability"),
                    is_available=available,
                    upload_date=entry.get("upload_date"),
                    view_count=entry.get("view_count"),
                )
            )
            idx += 1
        if not items:
            raise ExtractionError("This playlist appears to be empty or private.")

        return InspectResponse(
            source_type="playlist",
            title=str(info.get("title") or "YouTube Playlist"),
            uploader=info.get("uploader") or info.get("channel"),
            webpage_url=str(info.get("webpage_url") or inspect_target),
            has_playlist_context=has_playlist_context,
            playlist_id=playlist_id or info.get("id"),
            video_id=video_id,
            item_count=len(items),
            total_duration=total_duration,
            total_duration_text=format_duration(total_duration) if total_duration > 0 else "—",
            items=items,
        )

    vid = str(info.get("id") or video_id or "video")
    dur = info.get("duration")
    dur_int = int(round(dur)) if isinstance(dur, (int, float)) and dur >= 0 else None
    desc = str(info.get("description") or "").strip()
    if len(desc) > 1200:
        desc = desc[:1200].rstrip() + "…"

    item = VideoItem(
        id=vid,
        index=1,
        title=str(info.get("title") or "Untitled video"),
        url=str(info.get("webpage_url") or inspect_target),
        duration=dur_int,
        duration_text=format_duration(dur_int),
        channel=info.get("channel") or info.get("uploader"),
        thumbnail=_pick_thumbnail(info, vid),
        availability=info.get("availability"),
        is_available=True,
        upload_date=info.get("upload_date"),
        view_count=info.get("view_count"),
        like_count=info.get("like_count"),
        description=desc or None,
        tags=list(info.get("tags") or [])[:12],
        categories=list(info.get("categories") or [])[:4],
        is_live=bool(info.get("is_live")),
        chapters=_extract_chapters(info),
        available_heights=_extract_heights(info),
        subtitles=_extract_subtitles(info),
    )
    return InspectResponse(
        source_type="video",
        title=item.title,
        uploader=item.channel,
        webpage_url=item.url,
        has_playlist_context=has_playlist_context,
        playlist_id=playlist_id,
        video_id=vid,
        item_count=1,
        total_duration=dur_int or 0,
        total_duration_text=format_duration(dur_int),
        items=[item],
    )


def inspect_batch_urls(raw_urls: list[str]) -> InspectResponse:
    """Inspect multiple YouTube video URLs concurrently and deduplicate them."""
    cleaned: list[str] = []
    seen_input: set[str] = set()
    errors: list[str] = []
    for raw in raw_urls:
        raw = raw.strip()
        if not raw:
            continue
        try:
            url, _, _ = parse_youtube_url(raw)
            if url not in seen_input:
                seen_input.add(url)
                cleaned.append(url)
        except ValidationError as exc:
            errors.append(f"{raw}: {exc}")

    if not cleaned:
        raise ValidationError(errors[0] if errors else "Paste at least one valid YouTube URL.")

    items: list[VideoItem] = []
    seen_ids: set[str] = set()

    def _fetch_one(u: str) -> Optional[InspectResponse]:
        return inspect_youtube_url(u, mode="video")

    with ThreadPoolExecutor(max_workers=4, thread_name_prefix="batch_inspect") as pool:
        futures = [(u, pool.submit(_fetch_one, u)) for u in cleaned[:20]]
        for u, fut in futures:
            try:
                res = fut.result(timeout=25)
                if res and res.items:
                    it = res.items[0]
                    if it.id in seen_ids:
                        continue
                    seen_ids.add(it.id)
                    it.index = len(items) + 1
                    items.append(it)
            except Exception as exc:
                errors.append(f"{u}: {_clean_yt_error(exc)}")

    if not items:
        raise ExtractionError(errors[0] if errors else "Could not inspect any of the provided URLs.")

    total_dur = sum(i.duration or 0 for i in items if i.is_available)
    return InspectResponse(
        source_type="batch",
        title=f"Batch Queue ({len(items)} videos)",
        uploader=None,
        webpage_url=items[0].url,
        has_playlist_context=False,
        item_count=len(items),
        total_duration=total_dur,
        total_duration_text=format_duration(total_dur) if total_dur > 0 else "—",
        errors=errors,
        items=items,
    )


def _format_outtmpl_stem(template: str, index: int, pad_width: int) -> str:
    idx_str = f"{index:0{pad_width}d}"
    mapping = {
        "{index} - {title}": f"{idx_str} - %(title).90s",
        "{title} - {channel}": "%(title).80s - %(uploader).35s",
        "{channel} - {title}": "%(uploader).35s - %(title).80s",
        "{index}. {title} [{id}]": f"{idx_str}. %(title).80s [%(id)s]",
        "{upload_date} - {title}": "%(upload_date|00000000)s - %(title).85s",
    }
    return mapping.get(template, f"{idx_str} - %(title).90s")


@dataclass
class _JobRecord:
    state: JobState
    request: CreateJobRequest
    owner_id: str
    work_dir: Path
    output_path: Optional[Path] = None
    item_paths: dict[int, Path] = field(default_factory=dict)
    cancel_event: threading.Event = field(default_factory=threading.Event)


class DownloadManager:
    """Thread-safe manager for background yt-dlp download jobs."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._jobs: dict[str, _JobRecord] = {}
        self._executor = ThreadPoolExecutor(max_workers=MAX_WORKERS, thread_name_prefix="downloadbox")
        self._cleanup_orphaned_dirs()

    def _cleanup_orphaned_dirs(self) -> None:
        if not DOWNLOAD_ROOT.exists():
            return
        for entry in DOWNLOAD_ROOT.iterdir():
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)

    def health(self) -> HealthResponse:
        ffmpeg_ok, ffmpeg_ver = _detect_ffmpeg()
        with self._lock:
            active = sum(
                1 for rec in self._jobs.values() if rec.state.status in ("queued", "running", "packaging")
            )
        return HealthResponse(
            status="ok",
            yt_dlp_version=yt_dlp.version.__version__,
            ffmpeg_available=ffmpeg_ok,
            ffmpeg_version=ffmpeg_ver,
            active_jobs=active,
        )

    def stats(self, owner_id: Optional[str]) -> StatsResponse:
        ffmpeg_ok, ffmpeg_ver = _detect_ffmpeg()
        with self._lock:
            active = sum(
                1 for rec in self._jobs.values() if rec.state.status in ("queued", "running", "packaging")
            )
            session_jobs = [r for r in self._jobs.values() if owner_id and r.owner_id == owner_id]
            session_completed = sum(r.state.completed_items for r in session_jobs)
        usage = shutil.disk_usage(DOWNLOAD_ROOT)
        return StatsResponse(
            status="ok",
            yt_dlp_version=yt_dlp.version.__version__,
            ffmpeg_available=ffmpeg_ok,
            ffmpeg_version=ffmpeg_ver,
            active_jobs=active,
            max_active_jobs=MAX_ACTIVE_JOBS,
            session_jobs=len(session_jobs),
            session_completed_items=session_completed,
            disk_free_bytes=usage.free,
            disk_total_bytes=usage.total,
            downloads_bytes=_dir_size_bytes(DOWNLOAD_ROOT),
            job_ttl_minutes=max(1, JOB_TTL_SECONDS // 60),
        )

    def _cleanup_expired_jobs(self) -> None:
        now = time.time()
        to_remove: list[tuple[str, Path]] = []
        with self._lock:
            for job_id, rec in list(self._jobs.items()):
                if rec.state.status in ("done", "partial", "failed", "cancelled"):
                    if now - rec.state.updated_at > JOB_TTL_SECONDS:
                        to_remove.append((job_id, rec.work_dir))
                        del self._jobs[job_id]
        for _, path in to_remove:
            shutil.rmtree(path, ignore_errors=True)

    def _validate_trim(self, opts: ProcessingOptions) -> tuple[Optional[float], Optional[float]]:
        try:
            start = parse_timestamp(opts.trim_start)
            end = parse_timestamp(opts.trim_end)
        except ValueError as exc:
            raise ValidationError(str(exc)) from exc
        if start is not None and end is not None and end <= start:
            raise ValidationError("Trim end time must be greater than start time.")
        return start, end

    def create_job(self, req: CreateJobRequest, owner_id: str) -> JobState:
        self._cleanup_expired_jobs()
        self._validate_trim(req.options)

        seen_ids: set[str] = set()
        validated_items: list[JobItemState] = []
        for item in req.items:
            parsed_url, _, _ = parse_youtube_url(item.url)
            if item.id in seen_ids:
                continue
            seen_ids.add(item.id)
            validated_items.append(
                JobItemState(
                    id=item.id,
                    title=item.title.strip() or "Untitled video",
                    url=parsed_url,
                    channel=item.channel,
                    upload_date=item.upload_date,
                )
            )
        if not validated_items:
            raise ValidationError("Select at least one video to download.")

        with self._lock:
            active_count = sum(
                1 for rec in self._jobs.values() if rec.state.status in ("queued", "running", "packaging")
            )
            if active_count >= MAX_ACTIVE_JOBS:
                raise CapacityError(
                    "The download queue is currently busy. Please wait a moment and try again."
                )

            job_id = uuid.uuid4().hex[:12]
            work_dir = DOWNLOAD_ROOT / job_id
            work_dir.mkdir(parents=True, exist_ok=True)
            now = time.time()

            default_bundle = (
                sanitize_filename(req.bundle_name, fallback="downloadbox-playlist", max_len=80)
                if req.bundle_name
                else (
                    sanitize_filename(validated_items[0].title, fallback="video", max_len=80)
                    if len(validated_items) == 1
                    else f"downloadbox-{req.format}-{len(validated_items)}-items"
                )
            )

            state = JobState(
                job_id=job_id,
                status="queued",
                format=req.format,
                quality_label=_quality_label(req.format, req.audio_bitrate, req.video_quality, req.options),
                bundle_name=default_bundle,
                total_items=len(validated_items),
                created_at=now,
                updated_at=now,
                options_summary=_build_options_summary(req.options, req.format),
                items=validated_items,
            )
            record = _JobRecord(state=state, request=req, owner_id=owner_id, work_dir=work_dir)
            self._jobs[job_id] = record

        self._executor.submit(self._run_job, job_id)
        return state.model_copy(deep=True)

    def retry_failed(self, job_id: str, owner_id: str) -> Optional[JobState]:
        """Create a new job containing only the failed or cancelled items from an existing job."""
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec or rec.owner_id != owner_id:
                return None
            failed_items = [
                DownloadItemInput(
                    id=it.id,
                    title=it.title,
                    url=it.url,
                    channel=it.channel,
                    upload_date=it.upload_date,
                )
                for it in rec.state.items
                if it.status in ("failed", "cancelled")
            ]
            if not failed_items:
                raise ValidationError("There are no failed items to retry in this job.")
            new_req = rec.request.model_copy(
                update={
                    "items": failed_items,
                    "bundle_name": f"{rec.state.bundle_name} (retry)",
                }
            )
        return self.create_job(new_req, owner_id=owner_id)

    def get_job(self, job_id: str, owner_id: str) -> Optional[JobState]:
        self._cleanup_expired_jobs()
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec or rec.owner_id != owner_id:
                return None
            return rec.state.model_copy(deep=True)

    def list_jobs(self, owner_id: str) -> list[JobState]:
        self._cleanup_expired_jobs()
        with self._lock:
            jobs = [
                rec.state.model_copy(deep=True)
                for rec in self._jobs.values()
                if rec.owner_id == owner_id
            ]
        jobs.sort(key=lambda j: j.created_at, reverse=True)
        return jobs[:30]

    def cancel_job(self, job_id: str, owner_id: str) -> Optional[JobState]:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec or rec.owner_id != owner_id:
                return None
            rec.cancel_event.set()
            if rec.state.status in ("queued", "running", "packaging"):
                rec.state.status = "cancelled"
                rec.state.updated_at = time.time()
                for item in rec.state.items:
                    if item.status in ("queued", "downloading", "converting"):
                        item.status = "cancelled"
                        item.speed = None
                        item.eta = None
            return rec.state.model_copy(deep=True)

    def delete_job(self, job_id: str, owner_id: str) -> bool:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec or rec.owner_id != owner_id:
                return False
            self._jobs.pop(job_id, None)
            rec.cancel_event.set()
            work_dir = rec.work_dir
        shutil.rmtree(work_dir, ignore_errors=True)
        return True

    def get_output_file(self, job_id: str, owner_id: str) -> Optional[tuple[Path, str]]:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec or rec.owner_id != owner_id or not rec.output_path:
                return None
            path = rec.output_path.resolve()
            root = rec.work_dir.resolve()
            if not path.is_relative_to(root) or not path.is_file():
                return None
            return path, rec.state.output_file_name or path.name

    def get_item_file(self, job_id: str, item_index: int, owner_id: str) -> Optional[tuple[Path, str]]:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec or rec.owner_id != owner_id or item_index not in rec.item_paths:
                return None
            path = rec.item_paths[item_index].resolve()
            root = rec.work_dir.resolve()
            if not path.is_relative_to(root) or not path.is_file():
                return None
            file_name = rec.state.items[item_index].file_name or path.name
            return path, file_name

    def _recalc_progress(self, rec: _JobRecord) -> None:
        total = max(len(rec.state.items), 1)
        sum_pct = 0.0
        completed = 0
        failed = 0
        for item in rec.state.items:
            if item.status == "done":
                sum_pct += 100.0
                completed += 1
            elif item.status in ("failed", "cancelled"):
                sum_pct += 100.0
                if item.status == "failed":
                    failed += 1
            else:
                sum_pct += min(max(item.progress, 0.0), 99.0)
        rec.state.completed_items = completed
        rec.state.failed_items = failed
        rec.state.overall_progress = round(sum_pct / total, 1)
        rec.state.updated_at = time.time()

    def _build_ffmpeg_args(self, req: CreateJobRequest, include_audio_filters: bool = True) -> list[str]:
        opts = req.options
        args: list[str] = []

        if req.format in AUDIO_FORMATS:
            args.extend(["-ar", opts.sample_rate])
            args.extend(["-ac", "1" if opts.channels == "mono" else "2"])

        if include_audio_filters:
            af_filters: list[str] = []
            if abs(opts.speed - 1.0) > 0.01:
                spd = min(max(opts.speed, 0.5), 2.0)
                af_filters.append(f"atempo={spd:.2f}")
            if opts.fade_in > 0:
                af_filters.append(f"afade=t=in:st=0:d={opts.fade_in:.2f}")
            if opts.normalize_audio:
                af_filters.append("loudnorm=I=-16:TP=-1.5:LRA=11")
            if af_filters:
                args.extend(["-af", ",".join(af_filters)])

        # Custom metadata overrides
        if req.embed_metadata and opts.metadata_overrides:
            ov = opts.metadata_overrides
            if ov.artist:
                args.extend(["-metadata", f"artist={ov.artist.strip()}"])
            if ov.album:
                args.extend(["-metadata", f"album={ov.album.strip()}"])
            if ov.year:
                args.extend(["-metadata", f"date={ov.year.strip()}"])
            if ov.genre:
                args.extend(["-metadata", f"genre={ov.genre.strip()}"])

        return args

    def _apply_video_post_effects(self, input_path: Path, req: CreateJobRequest) -> Path:
        """Apply fade-out or video speed changes cleanly via ffmpeg when requested."""
        opts = req.options
        needs_fade_out = opts.fade_out > 0 and req.format in AUDIO_FORMATS
        needs_video_speed = req.format in VIDEO_FORMATS and abs(opts.speed - 1.0) > 0.01
        if not needs_fade_out and not needs_video_speed:
            return input_path

        out_path = input_path.with_name(f"{input_path.stem}.fx{input_path.suffix}")
        try:
            if needs_fade_out:
                probe = subprocess.run(
                    [
                        "ffprobe", "-v", "error", "-show_entries", "format=duration",
                        "-of", "default=noprint_wrappers=1:nokey=1", str(input_path),
                    ],
                    capture_output=True, text=True, timeout=15, check=False,
                )
                dur = float((probe.stdout or "0").strip() or 0)
                if dur > opts.fade_out + 0.5:
                    st = max(0.0, dur - opts.fade_out)
                    cmd = [
                        "ffmpeg", "-y", "-i", str(input_path),
                        "-af", f"afade=t=out:st={st:.2f}:d={opts.fade_out:.2f}",
                        str(out_path),
                    ]
                    res = subprocess.run(cmd, capture_output=True, timeout=120, check=False)
                    if res.returncode == 0 and out_path.exists() and out_path.stat().st_size > 1000:
                        out_path.replace(input_path)
                        return input_path

            if needs_video_speed:
                spd = min(max(opts.speed, 0.5), 2.0)
                pts = 1.0 / spd
                cmd = [
                    "ffmpeg", "-y", "-i", str(input_path),
                    "-filter_complex", f"[0:v]setpts={pts:.4f}*PTS[v];[0:a]atempo={spd:.2f}[a]",
                    "-map", "[v]", "-map", "[a]",
                    str(out_path),
                ]
                res = subprocess.run(cmd, capture_output=True, timeout=300, check=False)
                if res.returncode == 0 and out_path.exists() and out_path.stat().st_size > 1000:
                    out_path.replace(input_path)
                    return input_path
        except Exception as exc:
            logger.warning("Post-effect skipped for %s: %s", input_path.name, exc)
        finally:
            if out_path.exists():
                out_path.unlink(missing_ok=True)
        return input_path

    def _build_video_format_selector(self, req: CreateJobRequest) -> str:
        opts = req.options
        h_filter = "" if req.video_quality == "best" else f"[height<={req.video_quality}]"
        fps_filter = "[fps<=30]" if opts.fps_cap == "30" else ""

        if opts.video_codec == "h264":
            return (
                f"bestvideo{h_filter}{fps_filter}[vcodec^=avc]+bestaudio[ext=m4a]/"
                f"bestvideo{h_filter}{fps_filter}+bestaudio/"
                f"bestvideo{h_filter}+bestaudio/best"
            )
        if opts.video_codec == "vp9_av1":
            return (
                f"bestvideo{h_filter}{fps_filter}[vcodec~='^(vp9|av01)']+bestaudio/"
                f"bestvideo{h_filter}{fps_filter}+bestaudio/"
                f"bestvideo{h_filter}+bestaudio/best"
            )
        if req.format == "webm":
            return (
                f"bestvideo{h_filter}{fps_filter}[ext=webm]+bestaudio[ext=webm]/"
                f"bestvideo{h_filter}{fps_filter}+bestaudio/best"
            )
        return (
            f"bestvideo{h_filter}{fps_filter}[ext=mp4]+bestaudio[ext=m4a]/"
            f"bestvideo{h_filter}{fps_filter}+bestaudio/"
            f"best{h_filter}/best"
        )

    def _build_ydl_opts(
        self,
        req: CreateJobRequest,
        item_dir: Path,
        index: int,
        pad_width: int,
        hook: Any,
        pp_hook: Any,
        include_thumbnail: bool = True,
    ) -> dict[str, Any]:
        proc = req.options
        stem = _format_outtmpl_stem(proc.filename_template, index, pad_width)
        opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "no_color": True,
            "outtmpl": str(item_dir / f"{stem}.%(ext)s"),
            "restrictfilenames": False,
            "windowsfilenames": True,
            "progress_hooks": [hook],
            "postprocessor_hooks": [pp_hook],
            "retries": 3,
            "fragment_retries": 3,
            "socket_timeout": 30,
        }

        # Trim time range via yt-dlp native download_ranges
        trim_start, trim_end = self._validate_trim(proc)
        if trim_start is not None or trim_end is not None:
            from yt_dlp.utils import download_range_func
            opts["download_ranges"] = download_range_func(
                None, [(trim_start or 0.0, trim_end if trim_end is not None else float("inf"))]
            )
            opts["force_keyframes_at_cuts"] = True

        postprocessors: list[dict[str, Any]] = []

        # SponsorBlock segment removal
        if proc.sponsorblock_categories:
            postprocessors.append({
                "key": "SponsorBlock",
                "categories": list(proc.sponsorblock_categories),
                "when": "after_filter",
            })
            postprocessors.append({
                "key": "ModifyChapters",
                "remove_sponsor_segments": list(proc.sponsorblock_categories),
            })

        if req.format in AUDIO_FORMATS:
            opts["format"] = "bestaudio/best"
            pp_extract: dict[str, Any] = {
                "key": "FFmpegExtractAudio",
                "preferredcodec": req.format,
            }
            if req.format in ("mp3", "m4a", "opus"):
                pp_extract["preferredquality"] = req.audio_bitrate
            postprocessors.append(pp_extract)

            ff_args = self._build_ffmpeg_args(req, include_audio_filters=True)
            if ff_args:
                opts["postprocessor_args"] = {"ExtractAudio": ff_args, "ffmpeg": ff_args}

            if req.embed_metadata:
                postprocessors.append({"key": "FFmpegMetadata", "add_metadata": True})
            if req.embed_thumbnail and include_thumbnail and req.format in ("mp3", "m4a", "flac", "opus"):
                opts["writethumbnail"] = True
                postprocessors.append({"key": "EmbedThumbnail"})

            if proc.split_chapters:
                postprocessors.append({"key": "FFmpegSplitChapters", "force_keyframes": False})
        else:
            opts["format"] = self._build_video_format_selector(req)
            opts["merge_output_format"] = req.format

            if proc.subtitle_mode != "off":
                opts["writesubtitles"] = True
                opts["writeautomaticsub"] = True
                opts["subtitleslangs"] = [proc.subtitle_lang, f"{proc.subtitle_lang}.*"]
                if proc.subtitle_mode == "embed" and req.format in ("mp4", "mkv"):
                    postprocessors.append({"key": "FFmpegEmbedSubtitle"})
                elif proc.subtitle_mode in ("srt", "vtt"):
                    postprocessors.append({"key": "FFmpegSubtitlesConvertor", "format": proc.subtitle_mode})

            if req.embed_metadata:
                postprocessors.append({"key": "FFmpegMetadata", "add_metadata": True})
            if req.embed_thumbnail and include_thumbnail and req.format in ("mp4", "mkv"):
                opts["writethumbnail"] = True
                postprocessors.append({"key": "EmbedThumbnail"})

            # Custom metadata overrides & audio options for video
            ff_meta_args = self._build_ffmpeg_args(req, include_audio_filters=False)
            if ff_meta_args:
                opts["postprocessor_args"] = {"Metadata": ff_meta_args}

            if proc.split_chapters:
                postprocessors.append({"key": "FFmpegSplitChapters", "force_keyframes": False})

        if postprocessors:
            opts["postprocessors"] = postprocessors

        if COOKIES_FILE and Path(COOKIES_FILE).is_file():
            opts["cookiefile"] = COOKIES_FILE
        return opts

    def _find_output_artifacts(self, item_dir: Path, expected_ext: str, split_chapters: bool) -> list[Path]:
        ignored_ext = (".part", ".ytdl", ".webp", ".jpg", ".jpeg", ".png", ".json", ".description")
        candidates = [
            p for p in item_dir.iterdir()
            if p.is_file() and not p.name.endswith(ignored_ext)
        ]
        if not candidates:
            return []
        matching = [p for p in candidates if p.suffix.lower() == f".{expected_ext}"]
        if split_chapters and len(matching) > 1:
            matching.sort(key=lambda p: p.name)
            return matching
        pool = matching or candidates
        pool.sort(key=lambda p: p.stat().st_size, reverse=True)
        main_file = pool[0]
        # Include sidecar .srt / .vtt files when requested
        sidecars = [p for p in candidates if p.suffix.lower() in (".srt", ".vtt") and p != main_file]
        return [main_file, *sidecars]

    def _run_job(self, job_id: str) -> None:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec or rec.cancel_event.is_set():
                return
            rec.state.status = "running"
            rec.state.updated_at = time.time()
            req = rec.request
            total = len(rec.state.items)
            pad_width = max(len(str(total)), 2)

        downloaded_entries: list[tuple[int, Path]] = []

        for idx, item in enumerate(rec.state.items):
            if rec.cancel_event.is_set():
                break

            item_dir = rec.work_dir / f"item_{idx:03d}"
            item_dir.mkdir(parents=True, exist_ok=True)

            with self._lock:
                item.status = "downloading"
                item.progress = 0.0
                rec.state.updated_at = time.time()

            def progress_hook(d: dict[str, Any], _idx: int = idx) -> None:
                if rec.cancel_event.is_set():
                    raise DownloadCancelled("Download cancelled by user.")
                status = d.get("status")
                with self._lock:
                    cur = rec.state.items[_idx]
                    if status == "downloading":
                        total_bytes = d.get("total_bytes") or d.get("total_bytes_estimate")
                        downloaded = d.get("downloaded_bytes") or 0
                        if total_bytes and total_bytes > 0:
                            cur.progress = round(min((downloaded / total_bytes) * 90.0, 90.0), 1)
                        cur.speed = format_speed(d.get("speed"))
                        cur.eta = format_eta(d.get("eta"))
                        cur.status = "downloading"
                    elif status == "finished":
                        cur.progress = 92.0
                        cur.speed = None
                        cur.eta = None
                        cur.status = "converting"
                    self._recalc_progress(rec)

            def pp_hook(d: dict[str, Any], _idx: int = idx) -> None:
                if rec.cancel_event.is_set():
                    raise DownloadCancelled("Download cancelled by user.")
                if d.get("status") == "started":
                    with self._lock:
                        cur = rec.state.items[_idx]
                        cur.status = "converting"
                        cur.progress = max(cur.progress, 95.0)
                        self._recalc_progress(rec)

            try:
                opts = self._build_ydl_opts(req, item_dir, idx + 1, pad_width, progress_hook, pp_hook, include_thumbnail=True)
                try:
                    with yt_dlp.YoutubeDL(opts) as ydl:
                        ydl.download([item.url])
                except DownloadCancelled:
                    raise
                except yt_dlp.utils.DownloadError:
                    if req.embed_thumbnail and not self._find_output_artifacts(item_dir, req.format, req.options.split_chapters):
                        for old in item_dir.iterdir():
                            if old.is_file() and old.suffix.lower() in (".webp", ".jpg", ".jpeg", ".png"):
                                old.unlink(missing_ok=True)
                        retry_opts = self._build_ydl_opts(
                            req, item_dir, idx + 1, pad_width, progress_hook, pp_hook, include_thumbnail=False
                        )
                        with yt_dlp.YoutubeDL(retry_opts) as ydl:
                            ydl.download([item.url])
                    else:
                        raise

                artifacts = self._find_output_artifacts(item_dir, req.format, req.options.split_chapters)
                if not artifacts:
                    raise ExtractionError("Output file was not produced after conversion.")

                # Apply optional fade-out or video speed transform
                primary = self._apply_video_post_effects(artifacts[0], req)
                artifacts[0] = primary

                total_size = sum(a.stat().st_size for a in artifacts)
                with self._lock:
                    cur = rec.state.items[idx]
                    cur.status = "done"
                    cur.progress = 100.0
                    cur.speed = None
                    cur.eta = None
                    cur.file_name = primary.name
                    cur.file_size = total_size
                    rec.item_paths[idx] = primary
                    self._recalc_progress(rec)
                for art in artifacts:
                    downloaded_entries.append((idx, art))

            except DownloadCancelled:
                with self._lock:
                    for rem_idx in range(idx, len(rec.state.items)):
                        rem = rec.state.items[rem_idx]
                        if rem.status in ("queued", "downloading", "converting"):
                            rem.status = "cancelled"
                            rem.speed = None
                            rem.eta = None
                    rec.state.status = "cancelled"
                    self._recalc_progress(rec)
                shutil.rmtree(item_dir, ignore_errors=True)
                return

            except Exception as exc:
                logger.warning("Failed to download %s: %s", item.url, exc)
                with self._lock:
                    cur = rec.state.items[idx]
                    cur.status = "failed"
                    cur.speed = None
                    cur.eta = None
                    cur.error = _clean_yt_error(exc)
                    self._recalc_progress(rec)
                shutil.rmtree(item_dir, ignore_errors=True)

        if rec.cancel_event.is_set():
            with self._lock:
                rec.state.status = "cancelled"
                rec.state.updated_at = time.time()
            return

        if not downloaded_entries:
            with self._lock:
                rec.state.status = "failed"
                if total == 1 and rec.state.items[0].error:
                    rec.state.error = rec.state.items[0].error
                else:
                    rec.state.error = "All selected videos failed to download."
                rec.state.updated_at = time.time()
            return

        # Serve single artifact directly; otherwise bundle into ZIP
        if len(downloaded_entries) == 1 and total == 1:
            _, single_path = downloaded_entries[0]
            with self._lock:
                rec.output_path = single_path
                rec.state.output_file_name = single_path.name
                rec.state.output_file_size = single_path.stat().st_size
                rec.state.is_zip = False
                rec.state.status = "done"
                rec.state.overall_progress = 100.0
                rec.state.updated_at = time.time()
            return

        with self._lock:
            rec.state.status = "packaging"
            rec.state.updated_at = time.time()
            zip_stem = sanitize_filename(rec.state.bundle_name, fallback="downloadbox-bundle", max_len=80)

        zip_name = f"{zip_stem}.zip"
        zip_path = rec.work_dir / zip_name
        use_deflate = req.options.zip_compression == "deflate" or req.format == "wav"
        compression = zipfile.ZIP_DEFLATED if use_deflate else zipfile.ZIP_STORED

        try:
            used_names: set[str] = set()
            with zipfile.ZipFile(zip_path, mode="w", compression=compression, allowZip64=True) as zf:
                for _, fpath in downloaded_entries:
                    arcname = fpath.name
                    if arcname in used_names:
                        stem = fpath.stem
                        ext = fpath.suffix
                        counter = 2
                        while f"{stem} ({counter}){ext}" in used_names:
                            counter += 1
                        arcname = f"{stem} ({counter}){ext}"
                    used_names.add(arcname)
                    zf.write(fpath, arcname=arcname)
        except Exception as exc:
            with self._lock:
                rec.state.status = "failed"
                rec.state.error = f"Failed to package ZIP archive: {_clean_yt_error(exc)}"
                rec.state.updated_at = time.time()
            return

        with self._lock:
            rec.output_path = zip_path
            rec.state.output_file_name = zip_name
            rec.state.output_file_size = zip_path.stat().st_size
            rec.state.is_zip = True
            rec.state.status = "partial" if rec.state.failed_items > 0 else "done"
            rec.state.overall_progress = 100.0
            rec.state.updated_at = time.time()


manager = DownloadManager()
