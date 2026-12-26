"""FastAPI application serving the Downloadbox API and web UI."""

from __future__ import annotations

import mimetypes
import os
import secrets
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Optional
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.downloader import (
    CapacityError,
    ExtractionError,
    ValidationError,
    inspect_youtube_url,
    manager,
)
from app.models import (
    CreateJobRequest,
    HealthResponse,
    InspectRequest,
    InspectResponse,
    JobState,
)

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"

SESSION_COOKIE_NAME = "downloadbox_sid"
SESSION_COOKIE_MAX_AGE = 7 * 24 * 60 * 60  # 7 days
TRUST_PROXY_HEADERS = os.environ.get("TRUST_PROXY_HEADERS", "1").strip() == "1"
INSPECT_RATE_LIMIT = int(os.environ.get("INSPECT_RATE_LIMIT", "25"))  # per minute per IP
JOB_RATE_LIMIT = int(os.environ.get("JOB_RATE_LIMIT", "12"))  # per minute per IP
PUBLIC_URL = os.environ.get("PUBLIC_URL", "https://download.privacy360.online").rstrip("/")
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
            # Periodically prune stale keys
            if len(self._hits) > 5000:
                stale = [k for k, v in self._hits.items() if not v or v[-1] <= cutoff]
                for k in stale:
                    del self._hits[k]
            return True


rate_limiter = _RateLimiter()

app = FastAPI(
    title="Downloadbox",
    description="Download YouTube videos or playlists (complete or selective) in MP3, WAV, or MP4.",
    version="1.1.0",
    docs_url="/docs" if DOCS_ENABLED else None,
    redoc_url="/redoc" if DOCS_ENABLED else None,
    openapi_url="/openapi.json" if DOCS_ENABLED else None,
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
    if existing and len(existing) >= 24 and len(existing) <= 128:
        return existing
    sid = secrets.token_urlsafe(24)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=sid,
        max_age=SESSION_COOKIE_MAX_AGE,
        httponly=True,
        samesite="lax",
        secure=_is_https(request),
        path="/",
    )
    return sid


def _require_session_id(request: Request) -> Optional[str]:
    existing = request.cookies.get(SESSION_COOKIE_NAME, "").strip()
    if existing and len(existing) >= 24 and len(existing) <= 128:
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
    if ext == ".mp3":
        return "audio/mpeg"
    if ext == ".wav":
        return "audio/wav"
    if ext == ".mp4":
        return "video/mp4"
    if ext == ".zip":
        return "application/zip"
    guessed, _ = mimetypes.guess_type(path.name)
    return guessed or "application/octet-stream"


@app.get("/", include_in_schema=False)
def read_index(request: Request) -> FileResponse:
    resp = FileResponse(str(STATIC_DIR / "index.html"))
    _get_or_create_session_id(request, resp)
    return resp


@app.get("/api/health", response_model=HealthResponse)
def get_health() -> HealthResponse:
    return manager.health()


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
