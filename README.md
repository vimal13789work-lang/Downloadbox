# Downloadbox

A clean, privacy-focused web app to download **complete YouTube playlists**, **batch URLs**, or **selective videos** in **8 audio & video formats** — configured for hosting at **https://download.privacy360.online**.

Powered by **FastAPI**, **yt-dlp**, **ffmpeg**, and a zero-build vanilla HTML/CSS/JS PWA interface.

## Highlights (56 Features)

- **8 Output Formats & Quality Controls:** `MP3`, `WAV`, `FLAC`, `M4A`, `OPUS`, `MP4`, `WEBM`, `MKV` · bitrates (`320`–`96` kbps) · sample rate (`48` / `44.1` / `22.05` kHz) · Stereo/Mono · resolutions up to `4K 2160p` · codec preference (`H.264` / `VP9-AV1`) · `≤30fps` cap · EBU R128 loudness normalization · playback speed (`0.75×`–`2×`) · fade in/out · start/end trimming · live output size estimator.
- **Smart Input & Inspection:** Single/playlist URL mode · Batch multi-URL mode (up to 20 URLs) · automatic tracking parameter removal (`si=`, `feature=`) · optional auto-fetch on paste · drag-and-drop URLs · shareable `?url=` deep links · local lookup history · **Full playlist / Single video** toggle · rich Video Details & clickable Chapters modal (sets Trim range automatically).
- **Playlist Selection & Organization:** Master select-all (indeterminate) · Invert selection · Range picker (`1-5, 8`) · Duration filter (`<4m`, `4–20m`, `>20m`) · Sort (`Original`, `Title A–Z/Z–A`, `Shortest/Longest`, `Channel`) · Search filter (`/`) · `Shift+Click` range select · automatic duplicate removal · 5 filename templates with live preview · custom ZIP name & compression (`Store` / `Deflate`).
- **Subtitles, Metadata & Extras:** Embed metadata & cover art · custom `Artist / Album / Year / Genre` overrides · embedded or sidecar `.srt`/`.vtt` subtitles · standalone transcript extractor (`.srt`, `.vtt`, clean `.txt`) · SponsorBlock segment removal (7 categories) · Split by Chapters · direct thumbnail downloader (`Max / HQ / MQ`) · playlist export (`CSV`, `JSON`, `M3U8`, `TXT`).
- **Queue, Presets & Experience:** 5 built-in presets + save/delete custom presets · queue filter tabs (`All / Active / Ready / Failed`) · Retry failed items · per-track downloads during batches · export job reports (`JSON / CSV / M3U8`) · Warm Espresso Dark / Light theme (`D`) · auto-download when ready · optional browser notification & Web Audio completion chime · keyboard shortcuts modal (`?`) · live Server Status & disk health modal · installable PWA (`manifest.webmanifest` + `sw.js`) · SEO `robots.txt` & `sitemap.xml`.

## Hosting on `download.privacy360.online`

### Option A: Docker Compose + Caddy (automatic HTTPS)

```bash
docker compose --profile caddy up -d --build
```

### Option B: Docker Compose + Nginx / Cloudflare Tunnel

```bash
docker compose up -d --build
```

- **Nginx:** copy [deploy/nginx.conf](deploy/nginx.conf) and run `sudo certbot --nginx -d download.privacy360.online`.
- **Cloudflare Tunnel:** route `download.privacy360.online` → `http://127.0.0.1:8000`.

### YouTube cookies on VPS / datacenter IPs

If YouTube flags your server IP (`HTTP 403` / bot check), mount a Netscape-format `cookies.txt` file (see [docker-compose.yml](docker-compose.yml)) and set `YTDLP_COOKIES_FILE=/app/cookies/cookies.txt`. Rebuild periodically (`docker compose build --no-cache`) to keep `yt-dlp` updated.

## Local Development

```bash
chmod +x run.sh
./run.sh
```

Open **http://localhost:8000** (requires **Python 3.10+** and **ffmpeg**).

## API Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Check `yt-dlp` and `ffmpeg` availability |
| `GET` | `/api/stats` | Session count, queue capacity, disk free/used, TTL |
| `POST` | `/api/inspect` | Inspect a YouTube video or playlist URL |
| `POST` | `/api/inspect/batch` | Inspect up to 20 URLs concurrently |
| `POST` | `/api/estimate` | Estimate output size for selected items & format |
| `POST` | `/api/export/playlist` | Export inspected playlist as CSV, JSON, M3U8, or TXT |
| `GET` | `/api/thumbnail` | Download YouTube thumbnail (`max`, `hq`, `mq`) |
| `POST` | `/api/subtitles` | Extract standalone subtitles/transcript (`.srt`, `.vtt`, `.txt`) |
| `POST` | `/api/jobs` | Queue a download job with full processing options |
| `GET` | `/api/jobs` | List current session's jobs |
| `GET` | `/api/jobs/{job_id}` | Poll live status and per-item progress |
| `POST` | `/api/jobs/{job_id}/retry` | Retry only failed/cancelled items |
| `GET` | `/api/jobs/{job_id}/export` | Export job report as JSON, CSV, or M3U8 |
| `POST` | `/api/jobs/{job_id}/cancel` | Cancel an active job |
| `DELETE` | `/api/jobs/{job_id}` | Delete a job and remove its temporary files |
| `GET` | `/api/jobs/{job_id}/download` | Download final media file or ZIP archive |
| `GET` | `/api/jobs/{job_id}/items/{index}/download` | Download an individual completed item |

## License

For personal use with content you have permission to download. Respect YouTube's Terms of Service and applicable copyright laws.
