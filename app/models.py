"""Pydantic schemas for the Downloadbox API."""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

OutputFormat = Literal["mp3", "wav", "mp4"]
AudioBitrate = Literal["320", "192", "128"]
VideoQuality = Literal["best", "1080", "720", "480", "360"]
InspectMode = Literal["auto", "video", "playlist"]
ItemStatus = Literal["queued", "downloading", "converting", "done", "failed", "cancelled"]
JobStatus = Literal["queued", "running", "packaging", "done", "partial", "failed", "cancelled"]


class InspectRequest(BaseModel):
    url: str = Field(..., min_length=5, max_length=2048, description="YouTube video or playlist URL")
    mode: InspectMode = Field(
        default="auto",
        description="Whether to inspect a single video, the full playlist, or auto-detect",
    )


class VideoItem(BaseModel):
    id: str
    index: int
    title: str
    url: str
    duration: Optional[int] = None
    duration_text: str = "—"
    channel: Optional[str] = None
    thumbnail: Optional[str] = None
    availability: Optional[str] = None
    is_available: bool = True


class InspectResponse(BaseModel):
    source_type: Literal["video", "playlist"]
    title: str
    uploader: Optional[str] = None
    webpage_url: str
    has_playlist_context: bool = False
    playlist_id: Optional[str] = None
    video_id: Optional[str] = None
    item_count: int
    total_duration: int = 0
    total_duration_text: str = "—"
    items: list[VideoItem]


class DownloadItemInput(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    title: str = Field(..., min_length=1, max_length=300)
    url: str = Field(..., min_length=5, max_length=2048)


class CreateJobRequest(BaseModel):
    items: list[DownloadItemInput] = Field(..., min_length=1, max_length=200)
    format: OutputFormat = "mp3"
    audio_bitrate: AudioBitrate = "192"
    video_quality: VideoQuality = "720"
    embed_metadata: bool = True
    bundle_name: Optional[str] = Field(default=None, max_length=120)


class JobItemState(BaseModel):
    id: str
    title: str
    url: str
    status: ItemStatus = "queued"
    progress: float = 0.0
    speed: Optional[str] = None
    eta: Optional[str] = None
    file_name: Optional[str] = None
    file_size: Optional[int] = None
    error: Optional[str] = None


class JobState(BaseModel):
    job_id: str
    status: JobStatus = "queued"
    format: OutputFormat
    quality_label: str
    bundle_name: str
    total_items: int
    completed_items: int = 0
    failed_items: int = 0
    overall_progress: float = 0.0
    created_at: float
    updated_at: float
    output_file_name: Optional[str] = None
    output_file_size: Optional[int] = None
    is_zip: bool = False
    error: Optional[str] = None
    items: list[JobItemState]


class HealthResponse(BaseModel):
    status: str
    yt_dlp_version: str
    ffmpeg_available: bool
    ffmpeg_version: Optional[str] = None
    active_jobs: int
