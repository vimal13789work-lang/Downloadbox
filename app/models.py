"""Pydantic schemas for the Downloadbox API."""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

OutputFormat = Literal["mp3", "wav", "flac", "m4a", "opus", "mp4", "webm", "mkv"]
AudioBitrate = Literal["320", "256", "192", "128", "96"]
SampleRate = Literal["48000", "44100", "22050"]
AudioChannels = Literal["stereo", "mono"]
VideoQuality = Literal["best", "2160", "1440", "1080", "720", "480", "360"]
VideoCodec = Literal["auto", "h264", "vp9_av1"]
SubtitleMode = Literal["off", "embed", "srt", "vtt"]
ZipCompression = Literal["store", "deflate"]
FilenameTemplate = Literal[
    "{index} - {title}",
    "{title} - {channel}",
    "{channel} - {title}",
    "{index}. {title} [{id}]",
    "{upload_date} - {title}",
]
InspectMode = Literal["auto", "video", "playlist"]
ItemStatus = Literal["queued", "downloading", "converting", "done", "failed", "cancelled"]
JobStatus = Literal["queued", "running", "packaging", "done", "partial", "failed", "cancelled"]
ExportFormat = Literal["csv", "json", "m3u8", "txt"]
SponsorBlockCategory = Literal[
    "sponsor", "intro", "outro", "selfpromo", "interaction", "preview", "filler"
]


class InspectRequest(BaseModel):
    url: str = Field(..., min_length=5, max_length=2048, description="YouTube video or playlist URL")
    mode: InspectMode = Field(
        default="auto",
        description="Whether to inspect a single video, the full playlist, or auto-detect",
    )


class BatchInspectRequest(BaseModel):
    urls: list[str] = Field(..., min_length=1, max_length=20, description="List of YouTube URLs")


class ChapterItem(BaseModel):
    title: str
    start_time: float
    end_time: float
    start_text: str
    end_text: str


class SubtitleInfo(BaseModel):
    code: str
    name: str
    is_auto: bool = False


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
    upload_date: Optional[str] = None
    view_count: Optional[int] = None
    like_count: Optional[int] = None
    description: Optional[str] = None
    tags: list[str] = Field(default_factory=list)
    categories: list[str] = Field(default_factory=list)
    is_live: bool = False
    chapters: list[ChapterItem] = Field(default_factory=list)
    available_heights: list[int] = Field(default_factory=list)
    subtitles: list[SubtitleInfo] = Field(default_factory=list)


class InspectResponse(BaseModel):
    source_type: Literal["video", "playlist", "batch"]
    title: str
    uploader: Optional[str] = None
    webpage_url: str
    has_playlist_context: bool = False
    playlist_id: Optional[str] = None
    video_id: Optional[str] = None
    item_count: int
    total_duration: int = 0
    total_duration_text: str = "—"
    errors: list[str] = Field(default_factory=list)
    items: list[VideoItem]


class MetadataOverrides(BaseModel):
    artist: Optional[str] = Field(default=None, max_length=120)
    album: Optional[str] = Field(default=None, max_length=120)
    year: Optional[str] = Field(default=None, max_length=10)
    genre: Optional[str] = Field(default=None, max_length=60)


class DownloadItemInput(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    title: str = Field(..., min_length=1, max_length=300)
    url: str = Field(..., min_length=5, max_length=2048)
    channel: Optional[str] = Field(default=None, max_length=160)
    upload_date: Optional[str] = Field(default=None, max_length=16)


class ProcessingOptions(BaseModel):
    sample_rate: SampleRate = "44100"
    channels: AudioChannels = "stereo"
    video_codec: VideoCodec = "auto"
    fps_cap: Literal["best", "30"] = "best"
    normalize_audio: bool = False
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    fade_in: float = Field(default=0.0, ge=0.0, le=30.0)
    fade_out: float = Field(default=0.0, ge=0.0, le=30.0)
    trim_start: Optional[str] = Field(default=None, max_length=16)
    trim_end: Optional[str] = Field(default=None, max_length=16)
    subtitle_mode: SubtitleMode = "off"
    subtitle_lang: str = Field(default="en", min_length=2, max_length=16)
    sponsorblock_categories: list[SponsorBlockCategory] = Field(default_factory=list)
    split_chapters: bool = False
    filename_template: FilenameTemplate = "{index} - {title}"
    zip_compression: ZipCompression = "store"
    metadata_overrides: Optional[MetadataOverrides] = None


class CreateJobRequest(BaseModel):
    items: list[DownloadItemInput] = Field(..., min_length=1, max_length=200)
    format: OutputFormat = "mp3"
    audio_bitrate: AudioBitrate = "192"
    video_quality: VideoQuality = "720"
    embed_metadata: bool = True
    embed_thumbnail: bool = True
    bundle_name: Optional[str] = Field(default=None, max_length=120)
    options: ProcessingOptions = Field(default_factory=ProcessingOptions)


class JobItemState(BaseModel):
    id: str
    title: str
    url: str
    channel: Optional[str] = None
    upload_date: Optional[str] = None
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
    options_summary: list[str] = Field(default_factory=list)
    error: Optional[str] = None
    items: list[JobItemState]


class EstimateRequest(BaseModel):
    durations: list[int] = Field(default_factory=list, max_length=200)
    format: OutputFormat = "mp3"
    audio_bitrate: AudioBitrate = "192"
    video_quality: VideoQuality = "720"
    channels: AudioChannels = "stereo"
    sample_rate: SampleRate = "44100"
    speed: float = Field(default=1.0, ge=0.5, le=2.0)


class EstimateResponse(BaseModel):
    estimated_bytes: int
    estimated_text: str
    per_minute_text: str


class SubtitleExtractRequest(BaseModel):
    url: str = Field(..., min_length=5, max_length=2048)
    lang: str = Field(default="en", min_length=2, max_length=16)
    format: Literal["srt", "vtt", "txt"] = "srt"
    auto_ok: bool = True


class PlaylistExportRequest(BaseModel):
    title: str = Field(default="downloadbox-playlist", max_length=120)
    format: ExportFormat = "csv"
    items: list[VideoItem] = Field(..., min_length=1, max_length=200)


class HealthResponse(BaseModel):
    status: str
    yt_dlp_version: str
    ffmpeg_available: bool
    ffmpeg_version: Optional[str] = None
    active_jobs: int


class StatsResponse(BaseModel):
    status: str
    yt_dlp_version: str
    ffmpeg_available: bool
    ffmpeg_version: Optional[str] = None
    active_jobs: int
    max_active_jobs: int
    session_jobs: int
    session_completed_items: int
    disk_free_bytes: int
    disk_total_bytes: int
    downloads_bytes: int
    job_ttl_minutes: int
