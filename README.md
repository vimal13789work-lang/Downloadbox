# Downloadbox

A clean, local web app to download **complete YouTube playlists**, **selective videos**, or **single links** in **MP3**, **WAV**, or **MP4**.

Powered by **FastAPI**, **yt-dlp**, **ffmpeg**, and a zero-build vanilla HTML/CSS/JS interface.

## Features

- **Single Video or Full Playlist Inspection** — Paste any `youtube.com`, `music.youtube.com`, Shorts, or `youtu.be` URL. Links containing both a video and a playlist offer a one-click **Full playlist / Single video** toggle.
- **Complete or Selective Downloads** — Pick exact videos with checkboxes, search/filter by title or channel, select all/none, or enter ranges like `1-5, 8`. Unavailable/private playlist entries are automatically marked and skipped.
- **Format & Quality Selector**
  - **MP3** — Audio extraction with selectable bitrate (`320`, `192`, `128` kbps) and optional embedded metadata + cover art.
  - **WAV** — Uncompressed PCM audio (`44.1 kHz`, 16-bit stereo).
  - **MP4** — Merged video + audio with selectable quality (`Best available`, `1080p`, `720p`, `480p`, `360p`).
- **Smart Packaging** — Single videos download directly; multi-video selections automatically bundle into a clean `.zip` archive while also allowing per-track downloads.
- **Live Queue & Progress** — Track overall and per-video download progress, speed, and ETA in real time, with job cancellation and cleanup.

## Requirements

- **Python 3.10+**
- **ffmpeg** (required for MP3/WAV conversion and MP4 video+audio merging)

## Quick Start

```bash
chmod +x run.sh
./run.sh
```

Then open **http://localhost:8000** in your browser.

### Manual Setup

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### Docker

```bash
docker build -t downloadbox .
docker run --rm -p 8000:8000 downloadbox
```

### Optional Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8000` | Server port when using `./run.sh` |
| `YTDLP_COOKIES_FILE` | *(unset)* | Path to a Netscape-format `cookies.txt` file if you need authenticated downloads or hit YouTube rate limits / bot checks |

## API Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Check `yt-dlp` and `ffmpeg` availability |
| `POST` | `/api/inspect` | Fetch metadata for a YouTube video or playlist URL |
| `POST` | `/api/jobs` | Create a background download job |
| `GET` | `/api/jobs` | List recent and active download jobs |
| `GET` | `/api/jobs/{job_id}` | Poll live status and per-item progress |
| `POST` | `/api/jobs/{job_id}/cancel` | Cancel an active job |
| `DELETE` | `/api/jobs/{job_id}` | Delete a job and clean up its temporary files |
| `GET` | `/api/jobs/{job_id}/download` | Download the final media file or ZIP archive |
| `GET` | `/api/jobs/{job_id}/items/{index}/download` | Download an individual completed item |

## License

For personal use with content you have permission to download. Respect YouTube's Terms of Service and applicable copyright laws.
