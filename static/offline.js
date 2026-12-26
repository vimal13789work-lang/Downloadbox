/* ==========================================================================
   Downloadbox Serverless Tools — 100% Free, Zero-Server, Client-Side
   1. Offline File Converter powered by @ffmpeg/ffmpeg (Wasm) + JSZip
   2. Smart yt-dlp Command & Script Builder with YouTube oEmbed Preview
   ========================================================================== */
(() => {
  "use strict";

  const FFMPEG_JS_URL = "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/umd/ffmpeg.js";
  const FFMPEG_UTIL_URL = "https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.1/dist/umd/index.js";
  const FFMPEG_WORKER_URL = "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/umd/814.ffmpeg.js";
  const FFMPEG_CORE_JS = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.js";
  const FFMPEG_CORE_WASM = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.wasm";
  const JSZIP_URL = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";

  const AUDIO_FMTS = new Set(["mp3", "wav", "flac", "m4a", "opus"]);
  const BITRATE_FMTS = new Set(["mp3", "m4a", "opus"]);

  const offlineState = {
    ffmpeg: null,
    ffmpegLoading: false,
    files: [], // { id, file, status, progress, outputBlob, outputName, outputSize, error }
    converting: false,
    previewAbort: null,
    shell: "powershell", // powershell | bash | cmd
    playlistMode: "auto", // auto | playlist | single | range
    format: "mp3",
    bitrate: "192",
    videoQuality: "720",
    sampleRate: "44100",
    channels: "stereo",
    speed: 1,
    normalize: false,
    fadeIn: 0,
    fadeOut: 0,
    trimStart: "",
    trimEnd: "",
    codec: "auto",
    fpsCap: "best",
    subMode: "off",
    subLang: "en",
    splitChapters: false,
    embedMeta: true,
    embedThumb: true,
    sponsorblock: new Set(),
    filenameTemplate: "{index} - {title}",
    metaArtist: "",
    metaAlbum: "",
    metaYear: "",
    metaGenre: "",
    playlistRange: "1-5, 8",
    oembedPreview: null,
    lastProgressFileId: null,
  };

  const scriptCache = new Map();
  function loadScriptOnce(src) {
    if (scriptCache.has(src)) return scriptCache.get(src);
    const p = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.crossOrigin = "anonymous";
      s.onload = () => resolve();
      s.onerror = () => {
        scriptCache.delete(src);
        reject(new Error(`Failed to load library from ${src}`));
      };
      document.head.appendChild(s);
    });
    scriptCache.set(src, p);
    return p;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "0 B";
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
  }

  function escapeHtml(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function cleanYouTubeUrl(raw) {
    const trimmed = (raw || "").trim();
    if (!trimmed) return "";
    try {
      const u = new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`);
      if (!/(^|\.)(youtube\.com|youtu\.be)$/i.test(u.hostname)) return trimmed;
      const list = u.searchParams.get("list");
      let vid = u.searchParams.get("v");
      if (/youtu\.be$/i.test(u.hostname)) vid = u.pathname.replace(/^\/+/, "").split("/")[0] || null;
      else if (/^\/(shorts|embed|live)\//i.test(u.pathname)) vid = u.pathname.split("/")[2] || null;
      if (list && !vid) return `https://www.youtube.com/playlist?list=${list}`;
      if (vid && list) return `https://www.youtube.com/watch?v=${vid}&list=${list}`;
      if (vid) return `https://www.youtube.com/watch?v=${vid}`;
      return trimmed;
    } catch {
      return trimmed;
    }
  }

  function quoteArg(val, shell) {
    const str = String(val);
    if (shell === "powershell") return `'${str.replace(/'/g, "''")}'`;
    if (shell === "cmd") return `"${str.replace(/"/g, '""')}"`;
    return `'${str.replace(/'/g, `'\\''`)}'`;
  }

  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function sanitizeStem(name) {
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    return base.replace(/[<>:"/\\|?*\x00-\x1f]/g, "").trim() || "converted";
  }

  function notify(msg) {
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = msg;
    toast.hidden = false;
    clearTimeout(notify._t);
    notify._t = setTimeout(() => { toast.hidden = true; }, 2600);
  }

  // =========================================================================
  // 1. yt-dlp Command Builder
  // =========================================================================
  function getTemplateForYtDlp(tpl) {
    switch (tpl) {
      case "{title} - {channel}": return "%(title)s - %(uploader)s.%(ext)s";
      case "{channel} - {title}": return "%(uploader)s - %(title)s.%(ext)s";
      case "{index}. {title} [{id}]": return "%(playlist_index|01)s. %(title)s [%(id)s].%(ext)s";
      case "{upload_date} - {title}": return "%(upload_date)s - %(title)s.%(ext)s";
      default: return "%(playlist_index|01)s - %(title)s.%(ext)s";
    }
  }

  function buildYtDlpCommand(rawUrls) {
    const s = offlineState;
    const shell = s.shell;
    const q = (v) => quoteArg(v, shell);
    const urls = rawUrls
      .map(cleanYouTubeUrl)
      .filter(Boolean);

    const args = ["yt-dlp"];

    // Playlist mode
    if (s.playlistMode === "single") args.push("--no-playlist");
    else if (s.playlistMode === "playlist") args.push("--yes-playlist");
    else if (s.playlistMode === "range" && s.playlistRange.trim()) {
      args.push("--yes-playlist", "--playlist-items", q(s.playlistRange.trim().replace(/\s+/g, "")));
    }

    // Output format & quality
    if (AUDIO_FMTS.has(s.format)) {
      args.push("-f", q("bestaudio/best"), "-x", "--audio-format", s.format);
      if (BITRATE_FMTS.has(s.format)) args.push("--audio-quality", `${s.bitrate}K`);
      const ffArgs = [];
      if (s.sampleRate !== "44100" || s.format === "wav" || s.format === "flac") ffArgs.push(`-ar ${s.sampleRate}`);
      if (s.channels === "mono") ffArgs.push("-ac 1");
      const af = [];
      if (Math.abs(s.speed - 1) > 0.01) af.push(`atempo=${s.speed.toFixed(2)}`);
      if (s.fadeIn > 0) af.push(`afade=t=in:st=0:d=${s.fadeIn}`);
      if (s.normalize) af.push("loudnorm=I=-16:TP=-1.5:LRA=11");
      if (af.length) ffArgs.push(`-af ${af.join(",")}`);
      if (s.metaArtist) ffArgs.push(`-metadata artist=${s.metaArtist}`);
      if (s.metaAlbum) ffArgs.push(`-metadata album=${s.metaAlbum}`);
      if (s.metaYear) ffArgs.push(`-metadata date=${s.metaYear}`);
      if (s.metaGenre) ffArgs.push(`-metadata genre=${s.metaGenre}`);
      if (ffArgs.length) args.push("--postprocessor-args", q(`ExtractAudio:${ffArgs.join(" ")}`));
    } else {
      const h = s.videoQuality === "best" ? "" : `[height<=${s.videoQuality}]`;
      const fps = s.fpsCap === "30" ? "[fps<=30]" : "";
      let fSel = "";
      if (s.codec === "h264") fSel = `bestvideo${h}${fps}[vcodec^=avc]+bestaudio[ext=m4a]/bestvideo${h}+bestaudio/best`;
      else if (s.codec === "vp9_av1") fSel = `bestvideo${h}${fps}[vcodec~='^(vp9|av01)']+bestaudio/bestvideo${h}+bestaudio/best`;
      else if (s.format === "webm") fSel = `bestvideo${h}${fps}[ext=webm]+bestaudio[ext=webm]/bestvideo${h}+bestaudio/best`;
      else fSel = `bestvideo${h}${fps}[ext=mp4]+bestaudio[ext=m4a]/bestvideo${h}+bestaudio/best${h}/best`;
      args.push("-f", q(fSel), "--merge-output-format", s.format);
    }

    // Trim range
    if (s.trimStart.trim() || s.trimEnd.trim()) {
      const st = s.trimStart.trim() || "0:00";
      const en = s.trimEnd.trim() || "inf";
      args.push("--download-sections", q(`*${st}-${en}`), "--force-keyframes-at-cuts");
    }

    // Subtitles
    if (s.subMode !== "off") {
      args.push("--write-subs", "--write-auto-subs", "--sub-langs", q(`${s.subLang}.*`));
      if (s.subMode === "embed" && !AUDIO_FMTS.has(s.format)) args.push("--embed-subs");
      else if (s.subMode === "srt" || s.subMode === "vtt") args.push("--convert-subs", s.subMode);
    }

    // SponsorBlock
    if (s.sponsorblock.size > 0) {
      args.push("--sponsorblock-remove", q([...s.sponsorblock].join(",")));
    }

    // Split chapters
    if (s.splitChapters) args.push("--split-chapters");

    // Metadata & cover art
    if (s.embedMeta) args.push("--embed-metadata");
    if (s.embedThumb && (s.format === "mp3" || s.format === "m4a" || s.format === "flac" || s.format === "mp4" || s.format === "mkv")) {
      args.push("--embed-thumbnail");
    }

    // Output filename template
    args.push("-o", q(getTemplateForYtDlp(s.filenameTemplate)));

    if (urls.length === 0) {
      args.push(q("https://www.youtube.com/playlist?list=YOUR_PLAYLIST_ID"));
    } else {
      urls.forEach((u) => args.push(q(u)));
    }

    return args.join(" ");
  }

  function renderCommandOutput() {
    const out = document.getElementById("cmd-output");
    const input = document.getElementById("cmd-urls-input");
    if (!out || !input) return;
    const rawLines = input.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const base = buildYtDlpCommand(rawLines);
    out.dataset.baseCmd = base;
    const extra = window.DownloadboxPowerFlags ? window.DownloadboxPowerFlags.getFlags() : [];
    out.textContent = extra.length ? `${base} ${extra.join(" ")}` : base;
  }

  async function fetchOembedPreview(rawUrl) {
    const previewEl = document.getElementById("cmd-oembed-preview");
    if (!previewEl) return;
    const clean = cleanYouTubeUrl(rawUrl);
    if (!clean || !/youtube\.com|youtu\.be/i.test(clean)) {
      previewEl.hidden = true;
      previewEl.innerHTML = "";
      return;
    }
    if (offlineState.previewAbort) offlineState.previewAbort.abort();
    const ctrl = new AbortController();
    offlineState.previewAbort = ctrl;
    try {
      const res = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(clean)}&format=json`,
        { signal: ctrl.signal }
      );
      if (!res.ok) throw new Error("not found");
      const info = await res.json();
      offlineState.oembedPreview = info;
      previewEl.hidden = false;
      previewEl.innerHTML = `
        <img src="${escapeHtml(info.thumbnail_url || "")}" alt="" loading="lazy" />
        <div class="oembed-meta">
          <div class="oembed-title">${escapeHtml(info.title || "YouTube Video")}</div>
          <div class="oembed-author">${escapeHtml(info.author_name || "")} · Live preview via YouTube oEmbed</div>
        </div>
        ${info.thumbnail_url ? `<a class="btn btn-secondary btn-xs" href="${escapeHtml(info.thumbnail_url)}" target="_blank" rel="noopener">Thumbnail</a>` : ""}
      `;
    } catch {
      previewEl.hidden = true;
      previewEl.innerHTML = "";
    }
  }

  // =========================================================================
  // 2. Offline ffmpeg.wasm Converter
  // =========================================================================
  async function ensureFFmpegLoaded(statusCb) {
    if (offlineState.ffmpeg) return offlineState.ffmpeg;
    if (offlineState.ffmpegLoading) throw new Error("FFmpeg is already loading.");
    offlineState.ffmpegLoading = true;
    try {
      statusCb("Loading FFmpeg libraries (first time only, ~30 MB cached in browser)…", 10);
      await Promise.all([loadScriptOnce(FFMPEG_JS_URL), loadScriptOnce(FFMPEG_UTIL_URL)]);
      const FFmpegMod = window.FFmpegWASM;
      const UtilMod = window.FFmpegUtil;
      if (!FFmpegMod || !FFmpegMod.FFmpeg || !UtilMod || !UtilMod.toBlobURL) {
        throw new Error("FFmpeg WebAssembly globals failed to initialize.");
      }

      statusCb("Downloading FFmpeg WebAssembly core (~28 MB)…", 35);
      const [classWorkerURL, coreURL, wasmURL] = await Promise.all([
        UtilMod.toBlobURL(FFMPEG_WORKER_URL, "text/javascript"),
        UtilMod.toBlobURL(FFMPEG_CORE_JS, "text/javascript"),
        UtilMod.toBlobURL(FFMPEG_CORE_WASM, "application/wasm"),
      ]);

      statusCb("Starting FFmpeg engine inside your browser…", 80);
      const ffmpeg = new FFmpegMod.FFmpeg();
      ffmpeg.on("progress", ({ progress }) => {
        const fid = offlineState.lastProgressFileId;
        const item = offlineState.files.find((f) => f.id === fid);
        if (item && Number.isFinite(progress)) {
          item.progress = Math.max(5, Math.min(99, Math.round(progress * 100)));
          renderConverterFiles();
        }
      });
      ffmpeg.on("log", ({ message }) => {
        const logEl = document.getElementById("conv-log-box");
        if (logEl && message) {
          logEl.textContent += message + "\n";
          if (logEl.textContent.length > 8000) {
            logEl.textContent = logEl.textContent.slice(-6000);
          }
          logEl.scrollTop = logEl.scrollHeight;
        }
      });
      await ffmpeg.load({ classWorkerURL, coreURL, wasmURL });
      offlineState.ffmpeg = ffmpeg;
      statusCb("FFmpeg engine ready (offline cached)!", 100);
      return ffmpeg;
    } finally {
      offlineState.ffmpegLoading = false;
    }
  }

  function buildWasmArgs(inName, outName) {
    const s = offlineState;
    const args = [];
    if (s.trimStart.trim()) args.push("-ss", s.trimStart.trim());
    if (s.trimEnd.trim()) args.push("-to", s.trimEnd.trim());
    args.push("-i", inName);

    if (AUDIO_FMTS.has(s.format)) {
      args.push("-vn");
      if (s.format === "mp3") args.push("-c:a", "libmp3lame", "-b:a", `${s.bitrate}k`);
      else if (s.format === "wav") args.push("-c:a", "pcm_s16le");
      else if (s.format === "flac") args.push("-c:a", "flac");
      else if (s.format === "m4a") args.push("-c:a", "aac", "-b:a", `${s.bitrate}k`);
      else if (s.format === "opus") args.push("-c:a", "libopus", "-b:a", `${s.bitrate}k`);

      args.push("-ar", s.sampleRate, "-ac", s.channels === "mono" ? "1" : "2");

      const af = [];
      if (Math.abs(s.speed - 1) > 0.01) af.push(`atempo=${s.speed.toFixed(2)}`);
      if (s.fadeIn > 0) af.push(`afade=t=in:st=0:d=${s.fadeIn}`);
      if (s.normalize) af.push("loudnorm=I=-16:TP=-1.5:LRA=11");
      if (af.length) args.push("-af", af.join(","));
    } else {
      // Video conversion
      if (s.videoQuality !== "best") args.push("-vf", `scale=-2:${s.videoQuality}`);
      if (s.fpsCap === "30") args.push("-r", "30");

      if (s.format === "webm") {
        args.push("-c:v", "libvpx", "-crf", "30", "-b:v", "1M", "-c:a", "libopus", "-b:a", "128k");
      } else {
        args.push("-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-c:a", "aac", "-b:a", "160k");
        if (s.format === "mp4") args.push("-movflags", "+faststart");
      }
      if (s.channels === "mono") args.push("-ac", "1");
    }

    if (s.embedMeta) {
      if (s.metaArtist) args.push("-metadata", `artist=${s.metaArtist}`);
      if (s.metaAlbum) args.push("-metadata", `album=${s.metaAlbum}`);
      if (s.metaYear) args.push("-metadata", `date=${s.metaYear}`);
      if (s.metaGenre) args.push("-metadata", `genre=${s.metaGenre}`);
    }

    args.push("-y", outName);
    return args;
  }

  function renderConverterFiles() {
    const listEl = document.getElementById("conv-file-list");
    const actionsEl = document.getElementById("conv-actions-bar");
    const zipBtn = document.getElementById("conv-zip-btn");
    const startBtn = document.getElementById("conv-start-btn");
    if (!listEl || !actionsEl) return;

    const files = offlineState.files;
    actionsEl.hidden = files.length === 0;
    const doneFiles = files.filter((f) => f.status === "done" && f.outputBlob);
    if (zipBtn) zipBtn.hidden = doneFiles.length < 2;
    if (startBtn) startBtn.disabled = offlineState.converting || files.length === 0;

    listEl.innerHTML = files
      .map((f) => {
        const pct = f.status === "done" ? 100 : f.progress || 0;
        const sizeInfo =
          f.status === "done" && f.outputSize
            ? `${formatBytes(f.file.size)} → <strong>${formatBytes(f.outputSize)}</strong>`
            : formatBytes(f.file.size);
        const bigWarn = f.file.size > 250 * 1024 * 1024
          ? `<span class="track-unavail-tag">Large file (may be slow)</span>`
          : "";
        return `
          <div class="conv-file-row" draggable="true" data-fid="${escapeHtml(f.id)}">
            <div class="conv-file-top">
              <div class="conv-file-info">
                <div class="conv-file-name">${escapeHtml(f.file.name)}</div>
                <div class="conv-file-meta mono">${sizeInfo} ${bigWarn}</div>
              </div>
              <div class="conv-file-btns">
                ${f.status === "done" && f.outputBlob ? `<button type="button" class="btn btn-dark btn-xs" data-conv-save="${escapeHtml(f.id)}">Save ${escapeHtml(offlineState.format.toUpperCase())}</button>` : ""}
                <span class="job-badge ${f.status === "done" ? "is-done" : f.status === "failed" ? "is-failed" : f.status === "converting" ? "is-running" : ""}">${escapeHtml(f.status === "converting" ? `${pct}%` : f.status)}</span>
                ${!offlineState.converting ? `<button type="button" class="btn btn-ghost btn-xs" data-conv-remove="${escapeHtml(f.id)}">&times;</button>` : ""}
              </div>
            </div>
            ${f.status === "converting" || f.status === "done" ? `<div class="progress-track"><div class="progress-fill ${f.status === "done" ? "is-done" : ""}" style="width:${pct}%"></div></div>` : ""}
            ${f.error ? `<div class="job-error-msg">${escapeHtml(f.error)}</div>` : ""}
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll("[data-conv-save]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const f = offlineState.files.find((x) => x.id === btn.dataset.convSave);
        if (f && f.outputBlob) triggerBlobDownload(f.outputBlob, f.outputName);
      });
    });
    listEl.querySelectorAll("[data-conv-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        offlineState.files = offlineState.files.filter((x) => x.id !== btn.dataset.convRemove);
        renderConverterFiles();
      });
    });
  }

  function addConverterFiles(fileList) {
    for (const file of fileList) {
      offlineState.files.push({
        id: `f_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        status: "ready",
        progress: 0,
        outputBlob: null,
        outputName: "",
        outputSize: 0,
        error: null,
      });
    }
    renderConverterFiles();
  }

  async function runOfflineConversion() {
    if (offlineState.converting || offlineState.files.length === 0) return;
    offlineState.converting = true;
    const statusBox = document.getElementById("conv-engine-status");
    const statusText = document.getElementById("conv-engine-text");
    const statusFill = document.getElementById("conv-engine-fill");
    const logEl = document.getElementById("conv-log-box");
    if (logEl) logEl.textContent = "";

    const setEngineStatus = (msg, pct) => {
      if (statusBox) statusBox.hidden = false;
      if (statusText) statusText.textContent = msg;
      if (statusFill) statusFill.style.width = `${pct}%`;
    };

    try {
      const ffmpeg = await ensureFFmpegLoaded(setEngineStatus);
      const { fetchFile } = window.FFmpegUtil;

      for (const item of offlineState.files) {
        if (item.status === "done") continue;
        item.status = "converting";
        item.progress = 2;
        item.error = null;
        offlineState.lastProgressFileId = item.id;
        renderConverterFiles();

        const extMatch = item.file.name.match(/\.[A-Za-z0-9]+$/);
        const inExt = extMatch ? extMatch[0].toLowerCase() : ".mp4";
        const inName = `in_${item.id}${inExt}`;
        const outName = `out_${item.id}.${offlineState.format}`;
        const niceName = `${sanitizeStem(item.file.name)}.${offlineState.format}`;

        try {
          const data = await fetchFile(item.file);
          await ffmpeg.writeFile(inName, data);
          const args = buildWasmArgs(inName, outName);
          const exitCode = await ffmpeg.exec(args);
          if (exitCode !== 0) throw new Error(`FFmpeg exited with code ${exitCode}. Try MP3/WAV/MP4 or check the log.`);
          const outBytes = await ffmpeg.readFile(outName);
          const mime = AUDIO_FMTS.has(offlineState.format)
            ? (offlineState.format === "mp3" ? "audio/mpeg" : `audio/${offlineState.format}`)
            : `video/${offlineState.format === "mkv" ? "x-matroska" : offlineState.format}`;
          item.outputBlob = new Blob([outBytes.buffer], { type: mime });
          item.outputName = niceName;
          item.outputSize = item.outputBlob.size;
          item.status = "done";
          item.progress = 100;
        } catch (err) {
          item.status = "failed";
          item.error = err.message || "Conversion failed.";
        } finally {
          try { await ffmpeg.deleteFile(inName); } catch {}
          try { await ffmpeg.deleteFile(outName); } catch {}
          renderConverterFiles();
        }
      }
      if (statusBox) statusText.textContent = "All conversions finished inside your browser (zero server upload).";
      notify("Offline conversion finished!");
    } catch (err) {
      setEngineStatus(`Error: ${err.message}`, 0);
      notify(err.message || "Could not load FFmpeg Wasm.");
    } finally {
      offlineState.converting = false;
      offlineState.lastProgressFileId = null;
      renderConverterFiles();
    }
  }

  async function downloadAllConvertedAsZip() {
    const done = offlineState.files.filter((f) => f.status === "done" && f.outputBlob);
    if (done.length < 2) return;
    notify("Creating ZIP inside browser…");
    await loadScriptOnce(JSZIP_URL);
    const zip = new window.JSZip();
    for (const f of done) {
      zip.file(f.outputName, f.outputBlob);
    }
    const blob = await zip.generateAsync({ type: "blob" });
    triggerBlobDownload(blob, `downloadbox-converted-${done.length}-files.zip`);
    notify("ZIP saved!");
  }

  // =========================================================================
  // 3. UI Initialization & Event Binding
  // =========================================================================
  function syncOfflineFormatUI() {
    const fmt = offlineState.format;
    document.querySelectorAll("[data-off-fmt]").forEach((b) => {
      const active = b.dataset.offFmt === fmt;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-checked", String(active));
    });
    const qSel = document.getElementById("off-quality-select");
    const qLbl = document.getElementById("off-quality-label");
    if (!qSel || !qLbl) return;
    if (fmt === "wav" || fmt === "flac") {
      qLbl.textContent = "Quality";
      qSel.innerHTML = `<option value="lossless">Lossless (${fmt.toUpperCase()})</option>`;
      qSel.disabled = true;
    } else if (BITRATE_FMTS.has(fmt)) {
      qLbl.textContent = "Audio bitrate";
      qSel.disabled = false;
      qSel.innerHTML = [
        ["320", "320 kbps · Studio"],
        ["256", "256 kbps · High"],
        ["192", "192 kbps · Standard"],
        ["128", "128 kbps · Compact"],
        ["96", "96 kbps · Voice"],
      ].map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
      qSel.value = offlineState.bitrate;
    } else {
      qLbl.textContent = "Resolution";
      qSel.disabled = false;
      qSel.innerHTML = [
        ["best", "Best / Original"],
        ["2160", "2160p · 4K"],
        ["1440", "1440p · QHD"],
        ["1080", "1080p · Full HD"],
        ["720", "720p · HD"],
        ["480", "480p · SD"],
        ["360", "360p · Compact"],
      ].map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
      qSel.value = offlineState.videoQuality;
    }
    renderCommandOutput();
  }

  function initOfflineTools() {
    const root = document.getElementById("serverless-section");
    if (!root) return;

    // Mode switch between Offline Converter & yt-dlp Command Builder
    const tabCmd = document.getElementById("sv-tab-cmd");
    const tabConv = document.getElementById("sv-tab-conv");
    const panelCmd = document.getElementById("sv-panel-cmd");
    const panelConv = document.getElementById("sv-panel-conv");
    const setSvTab = (which) => {
      const isCmd = which === "cmd";
      tabCmd.classList.toggle("is-active", isCmd);
      tabConv.classList.toggle("is-active", !isCmd);
      tabCmd.setAttribute("aria-selected", String(isCmd));
      tabConv.setAttribute("aria-selected", String(!isCmd));
      panelCmd.hidden = !isCmd;
      panelConv.hidden = isCmd;
    };
    tabCmd.addEventListener("click", () => setSvTab("cmd"));
    tabConv.addEventListener("click", () => setSvTab("conv"));

    // Shared format buttons
    document.querySelectorAll("[data-off-fmt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        offlineState.format = btn.dataset.offFmt;
        syncOfflineFormatUI();
      });
    });

    const qSel = document.getElementById("off-quality-select");
    qSel.addEventListener("change", () => {
      if (BITRATE_FMTS.has(offlineState.format)) offlineState.bitrate = qSel.value;
      else if (!AUDIO_FMTS.has(offlineState.format)) offlineState.videoQuality = qSel.value;
      renderCommandOutput();
    });

    // Shared options binding
    const bindVal = (id, key, transform = (v) => v) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener("input", () => { offlineState[key] = transform(el.value); renderCommandOutput(); });
      el.addEventListener("change", () => { offlineState[key] = transform(el.value); renderCommandOutput(); });
    };
    const bindChk = (id, key) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener("change", () => { offlineState[key] = el.checked; renderCommandOutput(); });
    };

    bindVal("off-sample-rate", "sampleRate");
    bindVal("off-channels", "channels");
    bindVal("off-speed", "speed", (v) => Number(v) || 1);
    bindVal("off-fade-in", "fadeIn", (v) => Math.max(0, Number(v) || 0));
    bindVal("off-trim-start", "trimStart");
    bindVal("off-trim-end", "trimEnd");
    bindVal("off-codec", "codec");
    bindVal("off-fps", "fpsCap");
    bindVal("off-sub-mode", "subMode");
    bindVal("off-sub-lang", "subLang");
    bindVal("off-filename-tpl", "filenameTemplate");
    bindVal("off-meta-artist", "metaArtist");
    bindVal("off-meta-album", "metaAlbum");
    bindVal("off-meta-year", "metaYear");
    bindVal("off-meta-genre", "metaGenre");
    bindVal("cmd-playlist-mode", "playlistMode", (v) => {
      const rangeRow = document.getElementById("cmd-range-wrap");
      if (rangeRow) rangeRow.hidden = v !== "range";
      return v;
    });
    bindVal("cmd-playlist-range", "playlistRange");
    bindVal("cmd-shell-select", "shell");
    bindChk("off-normalize", "normalize");
    bindChk("off-split-chapters", "splitChapters");
    bindChk("off-embed-meta", "embedMeta");
    bindChk("off-embed-thumb", "embedThumb");

    document.querySelectorAll("#off-sponsorblock-chips input").forEach((cb) => {
      cb.addEventListener("change", () => {
        if (cb.checked) offlineState.sponsorblock.add(cb.value);
        else offlineState.sponsorblock.delete(cb.value);
        renderCommandOutput();
      });
    });

    // Command Builder URL input + live oEmbed preview
    const cmdInput = document.getElementById("cmd-urls-input");
    let previewTimer = null;
    cmdInput.addEventListener("input", () => {
      renderCommandOutput();
      clearTimeout(previewTimer);
      previewTimer = setTimeout(() => {
        const firstLine = cmdInput.value.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "";
        fetchOembedPreview(firstLine);
      }, 380);
    });

    document.getElementById("cmd-copy-btn").addEventListener("click", async () => {
      const cmd = document.getElementById("cmd-output").textContent;
      try {
        await navigator.clipboard.writeText(cmd);
        notify("yt-dlp command copied!");
      } catch {
        notify("Select the command box and press Ctrl/Cmd+C");
      }
    });

    document.getElementById("cmd-download-script-btn").addEventListener("click", () => {
      const cmd = document.getElementById("cmd-output").textContent;
      const isWin = offlineState.shell === "powershell" || offlineState.shell === "cmd";
      const ext = offlineState.shell === "powershell" ? "ps1" : isWin ? "bat" : "sh";
      const header = isWin ? (ext === "bat" ? "@echo off\r\n" : "# Downloadbox yt-dlp script\r\n") : "#!/usr/bin/env bash\nset -e\n";
      const body = header + cmd + (isWin ? "\r\npause\r\n" : "\n");
      triggerBlobDownload(new Blob([body], { type: "text/plain;charset=utf-8" }), `downloadbox.${ext}`);
      notify(`Saved downloadbox.${ext}`);
    });

    document.querySelectorAll("[data-install-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const cmd = btn.dataset.installCopy;
        try {
          await navigator.clipboard.writeText(cmd);
          notify(`Copied: ${cmd}`);
        } catch {
          notify(cmd);
        }
      });
    });

    // Converter dropzone
    const dropzone = document.getElementById("conv-dropzone");
    const fileInput = document.getElementById("conv-file-input");
    dropzone.addEventListener("click", () => fileInput.click());
    dropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
    });
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files.length) addConverterFiles(fileInput.files);
      fileInput.value = "";
    });
    dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("is-dragover"); });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("is-dragover"));
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
      if (e.dataTransfer.files && e.dataTransfer.files.length) addConverterFiles(e.dataTransfer.files);
    });

    document.getElementById("conv-start-btn").addEventListener("click", runOfflineConversion);
    document.getElementById("conv-zip-btn").addEventListener("click", downloadAllConvertedAsZip);
    document.getElementById("conv-clear-btn").addEventListener("click", () => {
      if (offlineState.converting) return;
      offlineState.files = [];
      renderConverterFiles();
    });

    syncOfflineFormatUI();
    renderCommandOutput();
    renderConverterFiles();
  }

  // Expose helper so app.js can seamlessly activate serverless mode when /api/health returns 404
  window.DownloadboxOffline = {
    activateServerlessMode() {
      const heroForm = document.getElementById("inspect-form");
      const batchForm = document.getElementById("batch-form");
      const modeTabs = document.querySelector(".input-mode-tabs");
      const heroOpts = document.querySelector(".hero-options-row");
      const svSection = document.getElementById("serverless-section");
      const svBanner = document.getElementById("serverless-badge-row");
      if (heroForm) heroForm.hidden = true;
      if (batchForm) batchForm.hidden = true;
      if (modeTabs) modeTabs.hidden = true;
      if (heroOpts) heroOpts.hidden = true;
      if (svSection) svSection.hidden = false;
      if (svBanner) svBanner.hidden = false;
    },
    setCommandUrl(url) {
      const inp = document.getElementById("cmd-urls-input");
      if (inp && url) {
        inp.value = url;
        renderCommandOutput();
        fetchOembedPreview(url);
      }
    },
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initOfflineTools);
  else initOfflineTools();
})();
