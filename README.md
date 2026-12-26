# Downloadbox

A clean, privacy-focused web app to download **complete YouTube playlists**, **selective videos**, or **single links** in **MP3**, **WAV**, or **MP4**.

Configured for hosting at **https://download.privacy360.online** and powered by **FastAPI**, **yt-dlp**, **ffmpeg**, and a zero-build vanilla HTML/CSS/JS interface.

## Features

- **Single Video or Full Playlist Inspection** — Paste any `youtube.com`, `music.youtube.com`, Shorts, or `youtu.be` URL. Links containing both a video and a playlist offer a one-click **Full playlist / Single video** toggle.
- **Complete or Selective Downloads** — Pick exact videos with checkboxes, search/filter by title or channel, select all/none, or enter ranges like `1-5, 8`. Unavailable/private playlist entries are automatically marked and skipped.
- **Format & Quality Selector**
  - **MP3** — Audio extraction with selectable bitrate (`320`, `192`, `128` kbps) and optional embedded metadata + cover art.
  - **WAV** — Uncompressed PCM audio (`44.1 kHz`, 16-bit stereo).
  - **MP4** — Merged video + audio with selectable quality (`Best available`, `1080p`, `720p`, `480p`, `360p`).
- **Smart Packaging** — Single videos download directly; multi-video selections automatically bundle into a clean `.zip` archive while also allowing per-track downloads.
- **Built for Public Hosting** — Anonymous `HttpOnly` session cookies isolate each visitor's download queue and files with zero login required, sliding-window per-IP rate limits prevent abuse, security headers (`HSTS`, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`) are enabled, and temporary files auto-expire after 1 hour.

## Hosting on `download.privacy360.online`

### Option A: Docker Compose + Caddy (automatic HTTPS)

1. Point your DNS **A** (and optional **AAAA**) record for `download.privacy360.online` to your server's IP.
2. Start Downloadbox with Caddy for automatic Let's Encrypt TLS:

```bash
docker compose --profile caddy up -d --build
```

### Option B: Docker Compose + Nginx / Cloudflare Tunnel

```bash
docker compose up -d --build
```

The container binds to `127.0.0.1:8000` by default:
- **Nginx:** Copy [deploy/nginx.conf](deploy/nginx.conf) to `/etc/nginx/sites-available/download.privacy360.online`, symlink to `sites-enabled`, reload Nginx, and issue TLS with `sudo certbot --nginx -d download.privacy360.online`.
- **Cloudflare Tunnel:** Route `download.privacy360.online` → `http://127.0.0.1:8000`.

### Important note about YouTube on VPS / cloud IPs

YouTube frequently rate-limits or triggers bot checks (`HTTP 403` / *"Sign in to confirm you're not a bot"*) on datacenter IPs. If that happens on your server:
1. Export a Netscape-format `cookies.txt` file from a browser session (ideally a dedicated account).
2. Mount it into the container (see the commented lines in [docker-compose.yml](docker-compose.yml)) and set `YTDLP_COOKIES_FILE=/app/cookies/cookies.txt`.
3. Rebuild periodically (`docker compose build --no-cache`) to keep `yt-dlp` up to date with YouTube changes.

## Local Development

```bash
chmod +x run.sh
./run.sh
```

Or manually:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Open **http://localhost:8000**. Requires **Python 3.10+** and **ffmpeg**.

## Environment Variables

See [.env.example](.env.example) for all options:

| Variable | Default | Description |
| --- | --- | --- |
| `PUBLIC_URL` | `https://download.privacy360.online` | Public canonical URL |
| `PORT` | `8000` | Server port |
| `DOWNLOAD_DIR` | `./downloads` | Temporary download directory (auto-cleaned on startup & expiry) |
| `TRUST_PROXY_HEADERS` | `1` | Trust `CF-Connecting-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto` from reverse proxy |
| `JOB_TTL_SECONDS` | `3600` | Seconds before finished jobs and files are deleted |
| `MAX_ACTIVE_JOBS` | `12` | Concurrent queued/running job limit |
| `MAX_WORKERS` | `3` | Background download worker threads |
| `MAX_PLAYLIST_ITEMS` | `200` | Maximum playlist entries inspected per request |
| `INSPECT_RATE_LIMIT` | `25` | Per-IP `/api/inspect` requests per minute (`0` disables) |
| `JOB_RATE_LIMIT` | `12` | Per-IP `POST /api/jobs` requests per minute (`0` disables) |
| `ENABLE_API_DOCS` | `0` | Set to `1` to expose `/docs` and `/redoc` |
| `YTDLP_COOKIES_FILE` | *(unset)* | Optional path to a Netscape `cookies.txt` file |

## API Endpoints

All `/api/jobs*` endpoints are scoped to the caller's anonymous `HttpOnly` `downloadbox_sid` session cookie.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Check `yt-dlp` and `ffmpeg` availability |
| `POST` | `/api/inspect` | Fetch metadata for a YouTube video or playlist URL |
| `POST` | `/api/jobs` | Create a background download job |
| `GET` | `/api/jobs` | List the current session's active and recent jobs |
| `GET` | `/api/jobs/{job_id}` | Poll live status and per-item progress |
| `POST` | `/api/jobs/{job_id}/cancel` | Cancel an active job |
| `DELETE` | `/api/jobs/{job_id}` | Delete a job and clean up its temporary files |
| `GET` | `/api/jobs/{job_id}/download` | Download the final media file or ZIP archive |
| `GET` | `/api/jobs/{job_id}/items/{index}/download` | Download an individual completed item |

## License

For personal use with content you have permission to download. Respect YouTube's Terms of Service and applicable copyright laws.
