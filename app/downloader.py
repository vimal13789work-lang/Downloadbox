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

from app.models import (
    CreateJobRequest,
    HealthResponse,
    InspectMode,
    InspectResponse,
    JobItemState,
    JobState,
    OutputFormat,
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
    """Validate a YouTube URL and return (normalized_url, video_id, playlist_id)."""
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
    elif parsed.path.startswith("/shorts/") or parsed.path.startswith("/embed/") or parsed.path.startswith("/live/"):
        parts = [p for p in parsed.path.split("/") if p]
        if len(parts) >= 2:
            video_id = parts[1]
    elif "v" in query:
        video_id = query["v"][0] or None

    if not video_id and not playlist_id and not parsed.path.startswith("/playlist"):
        raise ValidationError("Please paste a specific YouTube video or playlist URL.")

    return url, video_id, playlist_id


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
        out = subprocess.run(
            [path, "-version"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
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


def _quality_label(fmt: OutputFormat, audio_bitrate: str, video_quality: str) -> str:
    if fmt == "mp3":
        return f"MP3 · {audio_bitrate} kbps"
    if fmt == "wav":
        return "WAV · PCM Lossless"
    if video_quality == "best":
        return "MP4 · Best available"
    return f"MP4 · {video_quality}p"


def inspect_youtube_url(raw_url: str, mode: InspectMode = "auto") -> InspectResponse:
    """Fetch metadata for a single video or playlist without downloading media."""
    url, video_id, playlist_id = parse_youtube_url(raw_url)
    has_playlist_context = bool(playlist_id)

    # Determine whether to inspect as a playlist or single video.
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
        total_duration = 0
        for idx, entry in enumerate(raw_entries, start=1):
            if not isinstance(entry, dict):
                continue
            eid = str(entry.get("id") or f"item-{idx}")
            entry_url = entry.get("url") or ""
            if not entry_url.startswith("http"):
                if re.fullmatch(r"[A-Za-z0-9_-]{11}", eid):
                    entry_url = f"https://www.youtube.com/watch?v={eid}"
                else:
                    entry_url = ""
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
                )
            )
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
        """Remove leftover job directories from prior server runs."""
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

    def create_job(self, req: CreateJobRequest, owner_id: str) -> JobState:
        self._cleanup_expired_jobs()

        # Deduplicate while preserving selection order & validate every URL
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
                quality_label=_quality_label(req.format, req.audio_bitrate, req.video_quality),
                bundle_name=default_bundle,
                total_items=len(validated_items),
                created_at=now,
                updated_at=now,
                items=validated_items,
            )
            record = _JobRecord(state=state, request=req, owner_id=owner_id, work_dir=work_dir)
            self._jobs[job_id] = record

        self._executor.submit(self._run_job, job_id)
        return state.model_copy(deep=True)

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
        return jobs[:25]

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

    def _build_ydl_opts(
        self,
        req: CreateJobRequest,
        item_dir: Path,
        prefix: str,
        hook: Any,
        pp_hook: Any,
        include_thumbnail: bool = True,
    ) -> dict[str, Any]:
        safe_prefix = f"{prefix} - " if prefix else ""
        opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "no_color": True,
            "outtmpl": str(item_dir / f"{safe_prefix}%(title).90s.%(ext)s"),
            "restrictfilenames": False,
            "windowsfilenames": True,
            "progress_hooks": [hook],
            "postprocessor_hooks": [pp_hook],
            "retries": 3,
            "fragment_retries": 3,
            "socket_timeout": 30,
        }

        postprocessors: list[dict[str, Any]] = []
        if req.format == "mp3":
            opts["format"] = "bestaudio/best"
            postprocessors.append(
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": req.audio_bitrate,
                }
            )
            if req.embed_metadata:
                postprocessors.append({"key": "FFmpegMetadata", "add_metadata": True})
                if include_thumbnail:
                    opts["writethumbnail"] = True
                    postprocessors.append({"key": "EmbedThumbnail"})
        elif req.format == "wav":
            opts["format"] = "bestaudio/best"
            postprocessors.append(
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "wav",
                }
            )
            opts["postprocessor_args"] = {"ffmpeg": ["-ar", "44100", "-ac", "2"]}
            if req.embed_metadata:
                postprocessors.append({"key": "FFmpegMetadata", "add_metadata": True})
        else:  # mp4
            if req.video_quality == "best":
                opts["format"] = "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best"
            else:
                h = req.video_quality
                opts["format"] = (
                    f"bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/"
                    f"bestvideo[height<={h}]+bestaudio/best[height<={h}]/best"
                )
            opts["merge_output_format"] = "mp4"
            if req.embed_metadata:
                postprocessors.append({"key": "FFmpegMetadata", "add_metadata": True})

        if postprocessors:
            opts["postprocessors"] = postprocessors
        if COOKIES_FILE and Path(COOKIES_FILE).is_file():
            opts["cookiefile"] = COOKIES_FILE
        return opts

    def _find_output_artifact(self, item_dir: Path, expected_ext: str) -> Optional[Path]:
        candidates = [
            p
            for p in item_dir.iterdir()
            if p.is_file() and not p.name.endswith((".part", ".ytdl", ".webp", ".jpg", ".jpeg", ".png"))
        ]
        if not candidates:
            return None
        matching = [p for p in candidates if p.suffix.lower() == f".{expected_ext}"]
        pool = matching or candidates
        pool.sort(key=lambda p: p.stat().st_size, reverse=True)
        return pool[0]

    def _run_job(self, job_id: str) -> None:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec or rec.cancel_event.is_set():
                return
            rec.state.status = "running"
            rec.state.updated_at = time.time()
            req = rec.request
            total = len(rec.state.items)
            pad_width = len(str(total))

        downloaded_files: list[tuple[int, Path]] = []

        for idx, item in enumerate(rec.state.items):
            if rec.cancel_event.is_set():
                break

            item_dir = rec.work_dir / f"item_{idx:03d}"
            item_dir.mkdir(parents=True, exist_ok=True)
            prefix = f"{idx + 1:0{pad_width}d}" if total > 1 else ""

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
                opts = self._build_ydl_opts(req, item_dir, prefix, progress_hook, pp_hook, include_thumbnail=True)
                try:
                    with yt_dlp.YoutubeDL(opts) as ydl:
                        ydl.download([item.url])
                except DownloadCancelled:
                    raise
                except yt_dlp.utils.DownloadError:
                    # Retry MP3 without thumbnail embedding if cover art conversion failed
                    if req.format == "mp3" and req.embed_metadata:
                        artifact_check = self._find_output_artifact(item_dir, "mp3")
                        if artifact_check is None:
                            for old in item_dir.iterdir():
                                if old.is_file() and old.suffix.lower() in (".webp", ".jpg", ".jpeg", ".png"):
                                    old.unlink(missing_ok=True)
                            retry_opts = self._build_ydl_opts(
                                req, item_dir, prefix, progress_hook, pp_hook, include_thumbnail=False
                            )
                            with yt_dlp.YoutubeDL(retry_opts) as ydl:
                                ydl.download([item.url])
                        else:
                            logger.warning("Thumbnail embed failed for %s; using converted MP3.", item.id)
                    else:
                        raise

                artifact = self._find_output_artifact(item_dir, req.format)
                if not artifact:
                    raise ExtractionError("Output file was not produced after conversion.")

                size = artifact.stat().st_size
                with self._lock:
                    cur = rec.state.items[idx]
                    cur.status = "done"
                    cur.progress = 100.0
                    cur.speed = None
                    cur.eta = None
                    cur.file_name = artifact.name
                    cur.file_size = size
                    rec.item_paths[idx] = artifact
                    self._recalc_progress(rec)
                downloaded_files.append((idx, artifact))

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

        if not downloaded_files:
            with self._lock:
                rec.state.status = "failed"
                if total == 1 and rec.state.items[0].error:
                    rec.state.error = rec.state.items[0].error
                else:
                    rec.state.error = "All selected videos failed to download."
                rec.state.updated_at = time.time()
            return

        # Package output: single file directly, or ZIP for 2+ files
        if len(downloaded_files) == 1 and total == 1:
            _, single_path = downloaded_files[0]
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
        compression = zipfile.ZIP_DEFLATED if req.format == "wav" else zipfile.ZIP_STORED

        try:
            used_names: set[str] = set()
            with zipfile.ZipFile(zip_path, mode="w", compression=compression, allowZip64=True) as zf:
                for _, fpath in downloaded_files:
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
