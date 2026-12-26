# Downloadbox v3.0

A clean, privacy-focused, **100% free** web suite for **https://download.privacy360.online** — works both as a **zero-server Browser Mode app** on Cloudflare Pages Free (`ffmpeg.wasm` + `JSZip` + `yt-dlp` Power Builder) and with an optional self-hosted **FastAPI + `yt-dlp` + `ffmpeg`** backend.

## What's Inside (116+ Features Total)

### Browser Mode (100% Free, Zero Server — Cloudflare Pages)
Automatically activates when `/api/health` is unavailable (`Browser mode · Free`):
- **`yt-dlp` Builder & Power Flags (`#21–#30`):** Live YouTube `oEmbed` preview, 8 formats (`MP3`, `WAV`, `FLAC`, `M4A`, `OPUS`, `MP4`, `WEBM`, `MKV`), complete/selective ranges, multi-playlist folders, `--download-archive`, upload date / duration / regex title filters, `--cookies-from-browser`, rate-limit & sleep intervals, custom folder & proxy, dual-audio language picker, PowerShell / CMD `.bat` / Bash `.sh` script export, and `yt-dlp.conf` export.
- **Offline File Converter (`ffmpeg.wasm` + `JSZip`):** Drag & drop local audio/video files to convert offline inside the browser with zero uploads, live progress, FFmpeg logs, and auto-ZIP bundling.
- **Browser Audio Studio (`#1–#10`, [static/studio-media.js](static/studio-media.js)):** Interactive waveform trim editor, 30s Ringtone Maker (`.mp3` / `.m4r`), track merger, silence remover, EQ presets + 5-band custom EQ, independent pitch & tempo shifter, karaoke vocal reducer, Slowed+Reverb Lo-Fi mode, A/B before–after player, and square cover-art cropper/embedder.
- **Browser Video Studio (`#11–#20`, [static/studio-media.js](static/studio-media.js)):** Video→GIF maker, Canvas frame grabber (`PNG`/`JPG`/`WebP`), target-size compressor (`8/16/25/50 MB`), rotate/flip/mirror, aspect-ratio cropper (`9:16`, `1:1`, `4:5`, `16:9`), instant mute (`-an`), replace/mix audio track, burn-in subtitles, video clip merger, and text/logo watermark overlay.
- **File & Playlist Utilities (`#31–#40`, [static/power-tools.js](static/power-tools.js)):** `.srt`↔`.vtt`↔`.lrc`↔`.txt` subtitle converter & time-shift sync fixer, YouTube Chapter generator, messy text → clean URL extractor, playlist diff & deduplicator, QR code generator (SVG export), bulk ID3 tagger, local audio/video diagnostics inspector, and `2×2`/`3×3`/`4×4` thumbnail contact sheet generator.
- **Workflow, Privacy & Ecosystem (`#41–#60`, [static/ecosystem.js](static/ecosystem.js)):** Saved scripts library, preset JSON import/export, **English / Hinglish / हिंदी** UI language switch, Compact/Comfortable density, split-screen mode, drag-to-reorder queue, local usage stats, smart clipboard link prompt, offline `ffmpeg.wasm` cache manager, 4 accent palettes (Vermilion, Tape Green, Amber VU, Graphite), Chrome/Edge MV3 companion extension ([extension/](extension/) + downloadable ZIP), 1-click bookmarklet, Android PWA `share_target`, URL `#hash` config sharing, SHA-256/SHA-1/SHA-512 checksums, EXIF/metadata privacy stripper, batch WebP/JPG/PNG image converter, browser capability diagnostics, printable tracklist sheet, and optional custom `API_BASE` bridge.

### Optional Self-Hosted Backend (Docker / VPS)
Run `docker compose --profile caddy up -d --build` (or `./run.sh` locally) for direct server-side YouTube inspection, downloads, anonymous `HttpOnly` session isolation, rate limits, and auto-expiring storage.

## Companion Chrome / Edge Extension
Unzip the download from **Privacy & Settings** (or use [extension/](extension/)), open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked**.

## License
For personal use with content you have permission to download or convert. Respect YouTube's Terms of Service and applicable copyright laws.
