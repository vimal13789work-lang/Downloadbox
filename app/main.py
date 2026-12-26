"""FastAPI application serving the Downloadbox API and web UI."""

from __future__ import annotations

import mimetypes
from pathlib import Path
from urllib.parse import quote

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.downloader import ExtractionError, ValidationError, inspect_youtube_url, manager
from app.models import (
    CreateJobRequest,
    HealthResponse,
    InspectRequest,
    InspectResponse,
    JobState,
)

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"

app = FastAPI(
    title="Downloadbox",
    description="Download YouTube videos or playlists (complete or selective) in MP3, WAV, or MP4.",
    version="1.0.0",
)

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


def _content_disposition(filename: str) -> dict[str, str]:
    ascii_fallback = filename.encode("ascii", "ignore").decode("ascii").strip() or "download"
    ascii_fallback = ascii_fallback.replace('"', "").replace("\\", "")
    encoded = quote(filename, safe="")
    return {
        "Content-Disposition": f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}",
        "X-Content-Type-Options": "nosniff",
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
def read_index() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/api/health", response_model=HealthResponse)
def get_health() -> HealthResponse:
    return manager.health()


@app.post("/api/inspect", response_model=InspectResponse)
def inspect_url(payload: InspectRequest) -> InspectResponse:
    try:
        return inspect_youtube_url(payload.url, mode=payload.mode)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ExtractionError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/jobs", response_model=JobState, status_code=201)
def create_job(payload: CreateJobRequest) -> JobState:
    try:
        return manager.create_job(payload)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/jobs", response_model=list[JobState])
def list_jobs() -> list[JobState]:
    return manager.list_jobs()


@app.get("/api/jobs/{job_id}", response_model=JobState)
def get_job(job_id: str) -> JobState:
    state = manager.get_job(job_id)
    if not state:
        raise HTTPException(status_code=404, detail="Download job not found.")
    return state


@app.post("/api/jobs/{job_id}/cancel", response_model=JobState)
def cancel_job(job_id: str) -> JobState:
    state = manager.cancel_job(job_id)
    if not state:
        raise HTTPException(status_code=404, detail="Download job not found.")
    return state


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str) -> dict[str, bool]:
    deleted = manager.delete_job(job_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Download job not found.")
    return {"deleted": True}


@app.get("/api/jobs/{job_id}/download")
def download_job_output(job_id: str) -> FileResponse:
    result = manager.get_output_file(job_id)
    if not result:
        raise HTTPException(status_code=404, detail="Download file is not ready or has expired.")
    file_path, file_name = result
    return FileResponse(
        path=str(file_path),
        media_type=_media_type(file_path),
        headers=_content_disposition(file_name),
    )


@app.get("/api/jobs/{job_id}/items/{item_index}/download")
def download_job_item(job_id: str, item_index: int) -> FileResponse:
    result = manager.get_item_file(job_id, item_index)
    if not result:
        raise HTTPException(status_code=404, detail="Item file is not ready or has expired.")
    file_path, file_name = result
    return FileResponse(
        path=str(file_path),
        media_type=_media_type(file_path),
        headers=_content_disposition(file_name),
    )
