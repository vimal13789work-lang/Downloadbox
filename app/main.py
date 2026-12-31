"""FastAPI application serving the Downloadbox API, PWA assets, and web UI."""

from __future__ import annotations

import mimetypes
import os
import secrets
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Literal, Optional
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from app.downloader import (
    COOKIES_FILE,
    CapacityError,
    ExtractionError,
    ValidationError,
    inspect_batch_urls,
    inspect_youtube_url,
    manager,
    parse_youtube_url,
)
from app.extras import (
    estimate_output_size,
    export_job_data,
    export_playlist_data,
    extract_subtitle_content,
    fetch_youtube_thumbnail,
)
from app.models import (
    BatchInspectRequest,
    CreateJobRequest,
    EstimateRequest,
    EstimateResponse,
    HealthResponse,
    InspectRequest,
    InspectResponse,
    JobState,
    PlaylistExportRequest,
    StatsResponse,
    SubtitleExtractRequest,
)

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"

SESSION_COOKIE_NAME = "downloadbox_sid"
SESSION_COOKIE_MAX_AGE = 7 * 24 * 60 * 60  # 7 days
TRUST_PROXY_HEADERS = os.environ.get("TRUST_PROXY_HEADERS", "1").strip() == "1"
INSPECT_RATE_LIMIT = int(os.environ.get("INSPECT_RATE_LIMIT", "25"))
JOB_RATE_LIMIT = int(os.environ.get("JOB_RATE_LIMIT", "12"))
PUBLIC_URL = os.environ.get("PUBLIC_URL", "https://download.privacy360.online").rstrip("/")
CORS_ORIGINS = [
    o.strip().rstrip("/")
    for o in os.environ.get("CORS_ORIGINS", PUBLIC_URL).split(",")
    if o.strip()
]
COOKIE_SAMESITE = os.environ.get("COOKIE_SAMESITE", "lax").strip().lower()
if COOKIE_SAMESITE not in ("lax", "strict", "none"):
    COOKIE_SAMESITE = "lax"
DOCS_ENABLED = os.environ.get("ENABLE_API_DOCS", "0").strip() == "1"


class _RateLimiter:
    """Simple thread-safe sliding-window per-IP rate limiter."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: dict[tuple[str, str], deque[float]] = defaultdict(deque)

    def check(self, bucket: str, client_ip: str, limit: int, window_seconds: int = 60) -> bool:
        if limit <= 0:
            return True
        now = time.monotonic()
        cutoff = now - window_seconds
        key = (bucket, client_ip)
        with self._lock:
            dq = self._hits[key]
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= limit:
                return False
            dq.append(now)
            if len(self._hits) > 5000:
                stale = [k for k, v in self._hits.items() if not v or v[-1] <= cutoff]
                for k in stale:
                    del self._hits[k]
            return True


rate_limiter = _RateLimiter()

app = FastAPI(
    title="Downloadbox",
    description="Download YouTube videos or playlists (complete or selective) in MP3, WAV, FLAC, M4A, OPUS, MP4, WEBM, or MKV.",
    version="2.0.0",
    docs_url="/docs" if DOCS_ENABLED else None,
    redoc_url="/redoc" if DOCS_ENABLED else None,
    openapi_url="/openapi.json" if DOCS_ENABLED else None,
)

if CORS_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type"],
        expose_headers=["Content-Disposition"],
    )

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


def _is_https(request: Request) -> bool:
    if request.url.scheme == "https":
        return True
    if TRUST_PROXY_HEADERS:
        proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
        if proto == "https":
            return True
    return False


def _client_ip(request: Request) -> str:
    if TRUST_PROXY_HEADERS:
        cf_ip = request.headers.get("cf-connecting-ip", "").strip()
        if cf_ip:
            return cf_ip
        forwarded = request.headers.get("x-forwarded-for", "").strip()
        if forwarded:
            return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _get_or_create_session_id(request: Request, response: Response) -> str:
    existing = request.cookies.get(SESSION_COOKIE_NAME, "").strip()
    if existing and 24 <= len(existing) <= 128:
        return existing
    sid = secrets.token_urlsafe(24)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=sid,
        max_age=SESSION_COOKIE_MAX_AGE,
        httponly=True,
        samesite=COOKIE_SAMESITE,
        secure=True if COOKIE_SAMESITE == "none" else _is_https(request),
        path="/",
    )
    return sid


def _require_session_id(request: Request) -> Optional[str]:
    existing = request.cookies.get(SESSION_COOKIE_NAME, "").strip()
    if existing and 24 <= len(existing) <= 128:
        return existing
    return None


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    if _is_https(request):
        response.headers.setdefault(
            "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
        )
    return response


def _content_disposition(filename: str) -> dict[str, str]:
    ascii_fallback = filename.encode("ascii", "ignore").decode("ascii").strip() or "download"
    ascii_fallback = ascii_fallback.replace('"', "").replace("\\", "")
    encoded = quote(filename, safe="")
    return {
        "Content-Disposition": f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
    }


def _media_type(path: Path) -> str:
    ext = path.suffix.lower()
    mapping = {
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".flac": "audio/flac",
        ".m4a": "audio/mp4",
        ".opus": "audio/opus",
        ".mp4": "video/mp4",
        ".webm": "video/webm",
        ".mkv": "video/x-matroska",
        ".zip": "application/zip",
        ".srt": "application/x-subrip; charset=utf-8",
        ".vtt": "text/vtt; charset=utf-8",
    }
    if ext in mapping:
        return mapping[ext]
    guessed, _ = mimetypes.guess_type(path.name)
    return guessed or "application/octet-stream"


@app.get("/", include_in_schema=False)
def read_index(request: Request) -> FileResponse:
    resp = FileResponse(str(STATIC_DIR / "index.html"))
    _get_or_create_session_id(request, resp)
    return resp


@app.get("/styles.css", include_in_schema=False)
def root_styles() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "styles.css"), media_type="text/css")


@app.get("/app.js", include_in_schema=False)
def root_script() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "app.js"), media_type="application/javascript")


@app.get("/offline.js", include_in_schema=False)
def root_offline_script() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "offline.js"), media_type="application/javascript")


@app.get("/studio-media.js", include_in_schema=False)
def root_studio_media() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "studio-media.js"), media_type="application/javascript")


@app.get("/power-tools.js", include_in_schema=False)
def root_power_tools() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "power-tools.js"), media_type="application/javascript")


@app.get("/ecosystem.js", include_in_schema=False)
def root_ecosystem() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "ecosystem.js"), media_type="application/javascript")


@app.get("/simple.js", include_in_schema=False)
def root_simple_script() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "simple.js"), media_type="application/javascript")


@app.get("/manifest.webmanifest", include_in_schema=False)
def manifest() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "manifest.webmanifest"), media_type="application/manifest+json")


@app.get("/sw.js", include_in_schema=False)
def service_worker() -> FileResponse:
    return FileResponse(
        str(STATIC_DIR / "sw.js"),
        media_type="application/javascript",
        headers={"Service-Worker-Allowed": "/", "Cache-Control": "no-cache"},
    )


@app.get("/robots.txt", include_in_schema=False)
def robots_txt() -> PlainTextResponse:
    return PlainTextResponse(
        f"User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: {PUBLIC_URL}/sitemap.xml\n"
    )


@app.get("/ads.txt", include_in_schema=False)
def ads_txt() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "ads.txt"), media_type="text/plain")


@app.get("/sitemap.xml", include_in_schema=False)
def sitemap_xml() -> Response:
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"  <url><loc>{PUBLIC_URL}/</loc><changefreq>weekly</changefreq><priority>1.0</priority></url>\n"
        "</urlset>\n"
    )
    return Response(content=xml, media_type="application/xml")


@app.get("/api/health", response_model=HealthResponse)
def get_health() -> HealthResponse:
    return manager.health()


@app.get("/api/stats", response_model=StatsResponse)
def get_stats(request: Request) -> StatsResponse:
    sid = _require_session_id(request)
    return manager.stats(owner_id=sid)


@app.post("/api/inspect", response_model=InspectResponse)
def inspect_url(payload: InspectRequest, request: Request, response: Response) -> InspectResponse:
    _get_or_create_session_id(request, response)
    ip = _client_ip(request)
    if not rate_limiter.check("inspect", ip, INSPECT_RATE_LIMIT):
        raise HTTPException(
            status_code=429,
            detail="Too many lookup requests. Please wait a minute and try again.",
        )
    try:
        return inspect_youtube_url(payload.url, mode=payload.mode)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ExtractionError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/inspect/batch", response_model=InspectResponse)
def inspect_batch(payload: BatchInspectRequest, request: Request, response: Response) -> InspectResponse:
    _get_or_create_session_id(request, response)
    ip = _client_ip(request)
    if not rate_limiter.check("inspect", ip, INSPECT_RATE_LIMIT):
        raise HTTPException(
            status_code=429,
            detail="Too many lookup requests. Please wait a minute and try again.",
        )
    try:
        return inspect_batch_urls(payload.urls)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ExtractionError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/estimate", response_model=EstimateResponse)
def estimate_size(payload: EstimateRequest) -> EstimateResponse:
    return estimate_output_size(payload)


@app.post("/api/export/playlist")
def export_playlist(payload: PlaylistExportRequest) -> Response:
    data, filename, media_type = export_playlist_data(payload)
    return Response(content=data, media_type=media_type, headers=_content_disposition(filename))


@app.get("/api/thumbnail")
def download_thumbnail(
    video_id: str = Query(..., min_length=11, max_length=11),
    quality: Literal["max", "hq", "mq"] = Query("max"),
) -> Response:
    try:
        data, filename = fetch_youtube_thumbnail(video_id, quality=quality)
        return Response(content=data, media_type="image/jpeg", headers=_content_disposition(filename))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/subtitles")
def extract_subtitles(payload: SubtitleExtractRequest, request: Request, response: Response) -> Response:
    _get_or_create_session_id(request, response)
    ip = _client_ip(request)
    if not rate_limiter.check("inspect", ip, INSPECT_RATE_LIMIT):
        raise HTTPException(status_code=429, detail="Too many requests. Please wait a minute and try again.")
    try:
        clean_url, _, _ = parse_youtube_url(payload.url)
        data, filename, media_type = extract_subtitle_content(
            clean_url,
            lang=payload.lang,
            fmt=payload.format,
            auto_ok=payload.auto_ok,
            cookies_file=COOKIES_FILE,
        )
        return Response(content=data, media_type=media_type, headers=_content_disposition(filename))
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/jobs", response_model=JobState, status_code=201)
def create_job(payload: CreateJobRequest, request: Request, response: Response) -> JobState:
    sid = _get_or_create_session_id(request, response)
    ip = _client_ip(request)
    if not rate_limiter.check("jobs", ip, JOB_RATE_LIMIT):
        raise HTTPException(
            status_code=429,
            detail="Too many download requests. Please wait a minute and try again.",
        )
    try:
        return manager.create_job(payload, owner_id=sid)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except CapacityError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc


@app.get("/api/jobs", response_model=list[JobState])
def list_jobs(request: Request, response: Response) -> list[JobState]:
    sid = _get_or_create_session_id(request, response)
    response.headers["Cache-Control"] = "private, no-store"
    return manager.list_jobs(owner_id=sid)


@app.get("/api/jobs/{job_id}", response_model=JobState)
def get_job(job_id: str, request: Request, response: Response) -> JobState:
    sid = _require_session_id(request)
    if not sid:
        raise HTTPException(status_code=404, detail="Download job not found.")
    response.headers["Cache-Control"] = "private, no-store"
    state = manager.get_job(job_id, owner_id=sid)
    if not state:
        raise HTTPException(status_code=404, detail="Download job not found.")
    return state


@app.post("/api/jobs/{job_id}/retry", response_model=JobState, status_code=201)
def retry_job(job_id: str, request: Request) -> JobState:
    sid = _require_session_id(request)
    if not sid:
        raise HTTPException(status_code=404, detail="Download job not found.")
    try:
        state = manager.retry_failed(job_id, owner_id=sid)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except CapacityError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    if not state:
        raise HTTPException(status_code=404, detail="Download job not found.")
    return state


@app.get("/api/jobs/{job_id}/export")
def export_job(
    job_id: str,
    request: Request,
    format: Literal["json", "csv", "m3u8"] = Query("json"),
) -> Response:
    sid = _require_session_id(request)
    if not sid:
        raise HTTPException(status_code=404, detail="Download job not found.")
    state = manager.get_job(job_id, owner_id=sid)
    if not state:
        raise HTTPException(status_code=404, detail="Download job not found.")
    data, filename, media_type = export_job_data(state, fmt=format)
    return Response(content=data, media_type=media_type, headers=_content_disposition(filename))


@app.post("/api/jobs/{job_id}/cancel", response_model=JobState)
def cancel_job(job_id: str, request: Request) -> JobState:
    sid = _require_session_id(request)
    if not sid:
        raise HTTPException(status_code=404, detail="Download job not found.")
    state = manager.cancel_job(job_id, owner_id=sid)
    if not state:
        raise HTTPException(status_code=404, detail="Download job not found.")
    return state


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str, request: Request) -> dict[str, bool]:
    sid = _require_session_id(request)
    if not sid:
        raise HTTPException(status_code=404, detail="Download job not found.")
    deleted = manager.delete_job(job_id, owner_id=sid)
    if not deleted:
        raise HTTPException(status_code=404, detail="Download job not found.")
    return {"deleted": True}


@app.get("/api/jobs/{job_id}/download")
def download_job_output(job_id: str, request: Request) -> FileResponse:
    sid = _require_session_id(request)
    if not sid:
        raise HTTPException(status_code=404, detail="Download file is not ready or has expired.")
    result = manager.get_output_file(job_id, owner_id=sid)
    if not result:
        raise HTTPException(status_code=404, detail="Download file is not ready or has expired.")
    file_path, file_name = result
    return FileResponse(
        path=str(file_path),
        media_type=_media_type(file_path),
        headers=_content_disposition(file_name),
    )


@app.get("/api/jobs/{job_id}/items/{item_index}/download")
def download_job_item(job_id: str, item_index: int, request: Request) -> FileResponse:
    sid = _require_session_id(request)
    if not sid:
        raise HTTPException(status_code=404, detail="Item file is not ready or has expired.")
    result = manager.get_item_file(job_id, item_index, owner_id=sid)
    if not result:
        raise HTTPException(status_code=404, detail="Item file is not ready or has expired.")
    file_path, file_name = result
    return FileResponse(
        path=str(file_path),
        media_type=_media_type(file_path),
        headers=_content_disposition(file_name),
    )
