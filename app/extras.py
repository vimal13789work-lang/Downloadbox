"""Extra media utilities: size estimation, subtitle extraction, playlist/job exports, and thumbnail proxy."""

from __future__ import annotations

import csv
import io
import json
import re
import tempfile
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Optional

import yt_dlp

from app.models import (
    EstimateRequest,
    EstimateResponse,
    ExportFormat,
    JobState,
    PlaylistExportRequest,
)


def format_bytes(num_bytes: int | float) -> str:
    val = max(0.0, float(num_bytes))
    if val >= 1024 ** 3:
        return f"{val / (1024 ** 3):.2f} GB"
    if val >= 1024 ** 2:
        return f"{val / (1024 ** 2):.1f} MB"
    if val >= 1024:
        return f"{round(val / 1024)} KB"
    return f"{int(val)} B"


def parse_timestamp(raw: Optional[str]) -> Optional[float]:
    """Parse MM:SS, HH:MM:SS, or raw seconds into a float >= 0."""
    if not raw:
        return None
    text = raw.strip()
    if not text:
        return None
    if re.fullmatch(r"\d+(?:\.\d+)?", text):
        return float(text)
    parts = text.split(":")
    if len(parts) == 2 and all(re.fullmatch(r"\d+(?:\.\d+)?", p) for p in parts):
        return int(parts[0]) * 60 + float(parts[1])
    if len(parts) == 3 and all(re.fullmatch(r"\d+(?:\.\d+)?", p) for p in parts):
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
    raise ValueError(f"Invalid timestamp '{text}'. Use seconds, MM:SS, or HH:MM:SS.")


def estimate_output_size(req: EstimateRequest) -> EstimateResponse:
    """Estimate total output byte size based on format, bitrate/resolution, channels, and speed."""
    total_sec = sum(max(0, d) for d in req.durations)
    if req.speed > 0:
        total_sec = total_sec / req.speed

    # Approximate total kilobits per second (audio + video combined)
    if req.format in ("mp3", "m4a", "opus"):
        kbps = float(req.audio_bitrate)
        if req.channels == "mono":
            kbps *= 0.65
    elif req.format == "wav":
        ch = 1 if req.channels == "mono" else 2
        sr = float(req.sample_rate)
        kbps = (sr * 16.0 * ch) / 1000.0
    elif req.format == "flac":
        ch = 1 if req.channels == "mono" else 2
        sr = float(req.sample_rate)
        kbps = ((sr * 16.0 * ch) / 1000.0) * 0.58  # ~58% lossless compression ratio
    else:  # mp4, webm, mkv
        res_kbps = {
            "2160": 14500.0,
            "1440": 7200.0,
            "1080": 3900.0,
            "720": 1900.0,
            "480": 1050.0,
            "360": 620.0,
            "best": 4500.0,
        }
        kbps = res_kbps.get(req.video_quality, 1900.0) + 140.0
        if req.format == "webm":
            kbps *= 0.82

    bytes_per_sec = (kbps * 1000.0) / 8.0
    estimated = int(round(bytes_per_sec * total_sec))
    per_min = int(round(bytes_per_sec * 60.0))
    return EstimateResponse(
        estimated_bytes=estimated,
        estimated_text=f"~{format_bytes(estimated)}" if total_sec > 0 else "—",
        per_minute_text=f"~{format_bytes(per_min)}/min",
    )


def _vtt_to_plain_text(raw_text: str) -> str:
    """Strip WebVTT/SRT timing codes, tags, and duplicate consecutive lines into clean prose."""
    lines: list[str] = []
    seen_recent = ""
    for line in raw_text.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.upper().startswith(("WEBVTT", "KIND:", "LANGUAGE:", "NOTE")):
            continue
        if re.fullmatch(r"\d+", s):
            continue
        if "-->" in s:
            continue
        cleaned = re.sub(r"<[^>]+>", "", s)
        cleaned = re.sub(r"\{[^}]+\}", "", cleaned)
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        if not cleaned or cleaned == seen_recent:
            continue
        lines.append(cleaned)
        seen_recent = cleaned
    return "\n".join(lines)


def extract_subtitle_content(
    url: str,
    lang: str = "en",
    fmt: str = "srt",
    auto_ok: bool = True,
    cookies_file: Optional[str] = None,
) -> tuple[bytes, str, str]:
    """Download a single video's subtitles via yt-dlp and return (content_bytes, filename, media_type)."""
    safe_lang = re.sub(r"[^A-Za-z0-9_-]", "", lang) or "en"
    target_dl_fmt = "vtt" if fmt in ("vtt", "txt") else "srt"

    with tempfile.TemporaryDirectory(prefix="dbx_sub_") as tmp:
        opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "noplaylist": True,
            "writesubtitles": True,
            "writeautomaticsub": auto_ok,
            "subtitleslangs": [safe_lang, f"{safe_lang}.*"],
            "subtitlesformat": f"{target_dl_fmt}/vtt/srt/best",
            "outtmpl": str(Path(tmp) / "%(title).80s.%(ext)s"),
            "socket_timeout": 20,
            "no_color": True,
        }
        if fmt == "srt":
            opts["postprocessors"] = [{"key": "FFmpegSubtitlesConvertor", "format": "srt"}]
        if cookies_file and Path(cookies_file).is_file():
            opts["cookiefile"] = cookies_file

        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=True)
            title = str((info or {}).get("title") or "transcript")

        sub_files = [
            p for p in Path(tmp).iterdir()
            if p.is_file() and p.suffix.lower() in (".srt", ".vtt", ".ass", ".ttml")
        ]
        if not sub_files:
            raise RuntimeError(f"No '{safe_lang}' subtitles or captions were found for this video.")

        chosen = sorted(sub_files, key=lambda p: (0 if p.suffix.lower() == f".{target_dl_fmt}" else 1, -p.stat().st_size))[0]
        raw_content = chosen.read_text(encoding="utf-8", errors="replace")

        safe_title = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", title).strip(" .")[:80] or "transcript"
        if fmt == "txt":
            text = _vtt_to_plain_text(raw_content)
            return text.encode("utf-8"), f"{safe_title} ({safe_lang}).txt", "text/plain; charset=utf-8"
        if fmt == "vtt":
            return raw_content.encode("utf-8"), f"{safe_title} ({safe_lang}).vtt", "text/vtt; charset=utf-8"
        return raw_content.encode("utf-8"), f"{safe_title} ({safe_lang}).srt", "application/x-subrip; charset=utf-8"


def export_playlist_data(req: PlaylistExportRequest) -> tuple[bytes, str, str]:
    """Export an inspected playlist to CSV, JSON, M3U8, or plain URL list TXT."""
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", req.title).strip(" .")[:80] or "downloadbox-playlist"
    fmt: ExportFormat = req.format

    if fmt == "json":
        payload = {
            "title": req.title,
            "count": len(req.items),
            "items": [item.model_dump() for item in req.items],
        }
        return json.dumps(payload, indent=2, ensure_ascii=False).encode("utf-8"), f"{stem}.json", "application/json"

    if fmt == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["index", "id", "title", "channel", "duration_text", "duration_seconds", "url", "available"])
        for item in req.items:
            writer.writerow([
                item.index, item.id, item.title, item.channel or "",
                item.duration_text, item.duration or "", item.url, item.is_available,
            ])
        return buf.getvalue().encode("utf-8-sig"), f"{stem}.csv", "text/csv; charset=utf-8"

    if fmt == "m3u8":
        lines = ["#EXTM3U", f"#PLAYLIST:{req.title}"]
        for item in req.items:
            if not item.is_available:
                continue
            dur = item.duration if item.duration is not None else -1
            lines.append(f"#EXTINF:{dur},{item.channel + ' - ' if item.channel else ''}{item.title}")
            lines.append(item.url)
        return ("\n".join(lines) + "\n").encode("utf-8"), f"{stem}.m3u8", "audio/x-mpegurl; charset=utf-8"

    # Plain URL list
    urls = [item.url for item in req.items if item.is_available]
    return ("\n".join(urls) + "\n").encode("utf-8"), f"{stem}-urls.txt", "text/plain; charset=utf-8"


def export_job_data(job: JobState, fmt: str = "json") -> tuple[bytes, str, str]:
    """Export a download job summary to JSON, CSV, or M3U8."""
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", job.bundle_name).strip(" .")[:80] or f"job-{job.job_id}"
    if fmt == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["index", "id", "title", "status", "file_name", "file_size_bytes", "url", "error"])
        for idx, item in enumerate(job.items, start=1):
            writer.writerow([
                idx, item.id, item.title, item.status,
                item.file_name or "", item.file_size or "", item.url, item.error or "",
            ])
        return buf.getvalue().encode("utf-8-sig"), f"{stem}-report.csv", "text/csv; charset=utf-8"

    if fmt == "m3u8":
        lines = ["#EXTM3U", f"#PLAYLIST:{job.bundle_name}"]
        for item in job.items:
            lines.append(f"#EXTINF:-1,{item.title}")
            lines.append(item.url)
        return ("\n".join(lines) + "\n").encode("utf-8"), f"{stem}.m3u8", "audio/x-mpegurl; charset=utf-8"

    return (
        json.dumps(job.model_dump(), indent=2, ensure_ascii=False).encode("utf-8"),
        f"{stem}-report.json",
        "application/json",
    )


def fetch_youtube_thumbnail(video_id: str, quality: str = "max") -> tuple[bytes, str]:
    """Safely fetch a YouTube thumbnail from i.ytimg.com for a validated 11-char video ID."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        raise ValueError("Invalid YouTube video ID.")
    order = {
        "max": ["maxresdefault.jpg", "sddefault.jpg", "hqdefault.jpg", "mqdefault.jpg"],
        "hq": ["hqdefault.jpg", "sddefault.jpg", "mqdefault.jpg"],
        "mq": ["mqdefault.jpg", "hqdefault.jpg"],
    }.get(quality, ["maxresdefault.jpg", "hqdefault.jpg", "mqdefault.jpg"])

    for filename in order:
        url = f"https://i.ytimg.com/vi/{video_id}/{filename}"
        req = urllib.request.Request(url, headers={"User-Agent": "Downloadbox/2.0"})
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = resp.read()
                if len(data) > 2500:  # Skip tiny grey 404 placeholder images
                    return data, f"{video_id}-{quality}.jpg"
        except urllib.error.HTTPError:
            continue
    raise RuntimeError("Could not retrieve thumbnail for this video.")
