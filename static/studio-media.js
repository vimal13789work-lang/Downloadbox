/* ==========================================================================
   Downloadbox v3 — Browser Audio & Video Studio (Features #1–#20)
   100% Free Client-Side using ffmpeg.wasm + Web Audio API + HTML5 Canvas
   ========================================================================== */
(() => {
  "use strict";

  const FFMPEG_JS = "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/umd/ffmpeg.js";
  const FFMPEG_UTIL = "https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.1/dist/umd/index.js";
  const FFMPEG_WORKER = "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/umd/814.ffmpeg.js";
  const FFMPEG_CORE_JS = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.js";
  const FFMPEG_CORE_WASM = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.wasm";
  const JSZIP_URL = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";

  const _scriptPromises = new Map();
  let _ffmpegInstance = null;
  let _ffmpegLoading = false;

  function loadScriptOnce(src) {
    if (_scriptPromises.has(src)) return _scriptPromises.get(src);
    const p = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.crossOrigin = "anonymous";
      s.onload = () => resolve();
      s.onerror = () => {
        _scriptPromises.delete(src);
        reject(new Error(`Failed to load ${src}`));
      };
      document.head.appendChild(s);
    });
    _scriptPromises.set(src, p);
    return p;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "0 B";
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
  }

  function formatTime(sec) {
    const t = Math.max(0, Number(sec) || 0);
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function escapeHtml(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function notify(msg) {
    const t = document.getElementById("toast");
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(notify._timer);
    notify._timer = setTimeout(() => { t.hidden = true; }, 2800);
  }

  function triggerDownload(blob, filename) {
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
    const dot = (name || "").lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : (name || "output");
    return base.replace(/[<>:"/\\|?*\x00-\x1f]/g, "").trim() || "output";
  }

  function recordLocalStat(inBytes, outBytes, fmt) {
    try {
      const raw = localStorage.getItem("dbx_local_stats_v1");
      const st = raw ? JSON.parse(raw) : { count: 0, inBytes: 0, outBytes: 0, formats: {} };
      st.count += 1;
      st.inBytes += Math.max(0, Number(inBytes) || 0);
      st.outBytes += Math.max(0, Number(outBytes) || 0);
      const k = String(fmt || "other").toUpperCase();
      st.formats[k] = (st.formats[k] || 0) + 1;
      localStorage.setItem("dbx_local_stats_v1", JSON.stringify(st));
    } catch {}
  }

  async function getFFmpeg(onStatus) {
    if (_ffmpegInstance) return _ffmpegInstance;
    if (_ffmpegLoading) throw new Error("FFmpeg engine is already loading — please wait.");
    _ffmpegLoading = true;
    try {
      if (onStatus) onStatus("Loading FFmpeg library…", 15);
      await Promise.all([loadScriptOnce(FFMPEG_JS), loadScriptOnce(FFMPEG_UTIL)]);
      const { FFmpeg } = window.FFmpegWASM;
      const { toBlobURL } = window.FFmpegUtil;
      if (onStatus) onStatus("Loading WebAssembly core (~28 MB, cached by browser)…", 45);
      const [classWorkerURL, coreURL, wasmURL] = await Promise.all([
        toBlobURL(FFMPEG_WORKER, "text/javascript"),
        toBlobURL(FFMPEG_CORE_JS, "text/javascript"),
        toBlobURL(FFMPEG_CORE_WASM, "application/wasm"),
      ]);
      if (onStatus) onStatus("Initializing studio engine…", 82);
      const ff = new FFmpeg();
      await ff.load({ classWorkerURL, coreURL, wasmURL });
      _ffmpegInstance = ff;
      if (onStatus) onStatus("FFmpeg Studio ready!", 100);
      return ff;
    } finally {
      _ffmpegLoading = false;
    }
  }

  // Expose shared core for power-tools.js & ecosystem.js
  window.DownloadboxCore = {
    loadScriptOnce,
    getFFmpeg,
    isFFmpegLoaded: () => Boolean(_ffmpegInstance),
    getFFmpegUrls: () => [FFMPEG_JS, FFMPEG_UTIL, FFMPEG_WORKER, FFMPEG_CORE_JS, FFMPEG_CORE_WASM],
    JSZIP_URL,
    formatBytes,
    formatTime,
    escapeHtml,
    notify,
    triggerDownload,
    sanitizeStem,
    recordLocalStat,
  };

  function getMediaDuration(file, kind) {
    return new Promise((resolve) => {
      const el = document.createElement(kind === "audio" ? "audio" : "video");
      el.preload = "metadata";
      const url = URL.createObjectURL(file);
      el.onloadedmetadata = () => {
        const d = Number.isFinite(el.duration) ? el.duration : 0;
        URL.revokeObjectURL(url);
        resolve(d);
      };
      el.onerror = () => { URL.revokeObjectURL(url); resolve(0); };
      el.src = url;
    });
  }

  // =========================================================================
  // Audio Studio (#1–#10)
  // =========================================================================
  const audioState = {
    file: null,
    mergeFiles: [],
    coverFile: null,
    coverCroppedBlob: null,
    duration: 0,
    trimStart: 0,
    trimEnd: 0,
    peaks: [],
    abOrigUrl: null,
    abOutUrl: null,
    outputBlob: null,
    outputName: "",
  };

  async function decodeAndDrawWaveform(file) {
    const canvas = document.getElementById("as-waveform-canvas");
    const infoEl = document.getElementById("as-wave-info");
    if (!canvas) return;
    try {
      const buf = await file.arrayBuffer();
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const decoded = await ctx.decodeAudioData(buf);
      audioState.duration = decoded.duration;
      audioState.trimStart = 0;
      audioState.trimEnd = decoded.duration;
      const raw = decoded.getChannelData(0);
      const samples = 240;
      const block = Math.max(1, Math.floor(raw.length / samples));
      const peaks = [];
      for (let i = 0; i < samples; i++) {
        let max = 0;
        for (let j = 0; j < block; j++) {
          const v = Math.abs(raw[i * block + j] || 0);
          if (v > max) max = v;
        }
        peaks.push(max);
      }
      audioState.peaks = peaks;
      ctx.close().catch(() => {});
      const sInp = document.getElementById("as-trim-start");
      const eInp = document.getElementById("as-trim-end");
      if (sInp) sInp.value = "0";
      if (eInp) eInp.value = decoded.duration.toFixed(1);
      if (infoEl) infoEl.textContent = `${formatTime(decoded.duration)} · ${decoded.sampleRate} Hz · ${decoded.numberOfChannels}ch`;
      drawWaveform();
    } catch {
      if (infoEl) infoEl.textContent = "Waveform preview unavailable for this codec (processing still works).";
    }
  }

  function drawWaveform() {
    const canvas = document.getElementById("as-waveform-canvas");
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(280, Math.round(rect.width || 640));
    const h = 110;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const c = canvas.getContext("2d");
    c.scale(dpr, dpr);

    const isDark = document.documentElement.dataset.theme === "dark";
    c.fillStyle = isDark ? "#181614" : "#faf8f4";
    c.fillRect(0, 0, w, h);

    const dur = audioState.duration || 1;
    const x1 = (audioState.trimStart / dur) * w;
    const x2 = (audioState.trimEnd / dur) * w;

    // Selected region tint
    c.fillStyle = isDark ? "rgba(222,71,58,0.16)" : "rgba(200,50,38,0.12)";
    c.fillRect(x1, 0, Math.max(2, x2 - x1), h);

    const peaks = audioState.peaks;
    if (peaks.length) {
      const barW = w / peaks.length;
      peaks.forEach((p, i) => {
        const bx = i * barW;
        const bh = Math.max(3, p * (h - 20));
        const inRange = bx >= x1 && bx <= x2;
        c.fillStyle = inRange
          ? (isDark ? "#e24a3e" : "#c83226")
          : (isDark ? "#4a463f" : "#ccc6bc");
        c.fillRect(bx + 0.5, (h - bh) / 2, Math.max(1.5, barW - 1), bh);
      });
    }

    // Start & end handle lines
    c.fillStyle = isDark ? "#f3efe7" : "#171614";
    c.fillRect(x1 - 1, 0, 2, h);
    c.fillRect(x2 - 1, 0, 2, h);
  }

  function buildEqFilter(preset, bands) {
    if (preset === "bass") return "bass=g=8:f=110:w=0.6";
    if (preset === "vocal") return "highpass=f=100,equalizer=f=2800:t=q:w=1.2:g=5,lowpass=f=12000";
    if (preset === "podcast") return "highpass=f=85,equalizer=f=250:t=q:w=1:g=2,equalizer=f=3200:t=q:w=1.2:g=4,acompressor";
    if (preset === "treble") return "treble=g=6:f=6000";
    if (preset === "custom") {
      const freqs = [60, 230, 910, 3600, 14000];
      return freqs.map((f, i) => `equalizer=f=${f}:t=q:w=1:g=${bands[i] || 0}`).join(",");
    }
    return "";
  }

  async function runAudioStudio() {
    const mode = document.getElementById("as-mode-select").value;
    const statusEl = document.getElementById("as-status");
    const dlBtn = document.getElementById("as-download-btn");
    const abBox = document.getElementById("as-ab-player");
    const setStatus = (m) => { if (statusEl) { statusEl.hidden = false; statusEl.textContent = m; } };

    if (mode === "merge") {
      if (audioState.mergeFiles.length < 2) return notify("Add at least 2 audio files to merge.");
    } else if (!audioState.file) {
      return notify("Select an audio/video file first.");
    }

    try {
      const ff = await getFFmpeg((m) => setStatus(m));
      const { fetchFile } = window.FFmpegUtil;

      if (mode === "merge") {
        setStatus("Preparing tracks for merge…");
        const listLines = [];
        const tmpNames = [];
        for (let i = 0; i < audioState.mergeFiles.length; i++) {
          const f = audioState.mergeFiles[i];
          const ext = (f.name.match(/\.[A-Za-z0-9]+$/) || [".mp3"])[0].toLowerCase();
          const name = `m_${i}${ext}`;
          await ff.writeFile(name, await fetchFile(f));
          tmpNames.push(name);
          listLines.push(`file '${name}'`);
        }
        await ff.writeFile("concat_list.txt", new TextEncoder().encode(listLines.join("\n")));
        setStatus("Merging audio tracks…");
        const outExt = document.getElementById("as-out-format").value;
        const outName = `merged.${outExt}`;
        const code = await ff.exec(["-f", "concat", "-safe", "0", "-i", "concat_list.txt", "-c:a", outExt === "wav" ? "pcm_s16le" : "libmp3lame", "-b:a", "192k", "-y", outName]);
        if (code !== 0) {
          // Fallback re-encode filter concat for mismatched codecs
          const inputs = tmpNames.flatMap((n) => ["-i", n]);
          const refs = tmpNames.map((_, i) => `[${i}:a]`).join("");
          await ff.exec([...inputs, "-filter_complex", `${refs}concat=n=${tmpNames.length}:v=0:a=1[out]`, "-map", "[out]", "-y", outName]);
        }
        const bytes = await ff.readFile(outName);
        audioState.outputBlob = new Blob([bytes.buffer], { type: outExt === "wav" ? "audio/wav" : "audio/mpeg" });
        audioState.outputName = `downloadbox-merged.${outExt}`;
        for (const n of [...tmpNames, "concat_list.txt", outName]) { try { await ff.deleteFile(n); } catch {} }
        recordLocalStat(audioState.mergeFiles.reduce((s, x) => s + x.size, 0), audioState.outputBlob.size, outExt);
      } else {
        const f = audioState.file;
        const ext = (f.name.match(/\.[A-Za-z0-9]+$/) || [".mp3"])[0].toLowerCase();
        const inName = `as_in${ext}`;
        await ff.writeFile(inName, await fetchFile(f));

        let outFmt = document.getElementById("as-out-format").value;
        if (mode === "ringtone-m4r") outFmt = "m4r";
        const outName = `as_out.${outFmt === "m4r" ? "m4a" : outFmt}`;

        const args = [];
        const tStart = Number(document.getElementById("as-trim-start").value) || 0;
        const tEnd = Number(document.getElementById("as-trim-end").value) || 0;
        if (tStart > 0) args.push("-ss", String(tStart));
        if (mode === "ringtone-mp3" || mode === "ringtone-m4r") {
          args.push("-t", "30");
        } else if (tEnd > tStart) {
          args.push("-to", String(tEnd));
        }

        args.push("-i", inName);

        // Cover art input (#10)
        let hasCover = false;
        if (audioState.coverCroppedBlob && (outFmt === "mp3" || outFmt === "m4a" || outFmt === "flac")) {
          await ff.writeFile("cover.jpg", new Uint8Array(await audioState.coverCroppedBlob.arrayBuffer()));
          args.push("-i", "cover.jpg");
          hasCover = true;
        }

        const filters = [];
        // #4 Silence remover
        if (document.getElementById("as-silence-remove").checked) {
          filters.push("silenceremove=start_periods=1:start_silence=0.3:start_threshold=-40dB:stop_periods=-1:stop_silence=0.6:stop_threshold=-40dB");
        }
        // #7 Karaoke / Vocal reducer
        if (document.getElementById("as-vocal-reduce").checked) {
          filters.push("pan=stereo|c0=c0-c1|c1=c1-c0");
        }
        // #8 Slowed + Reverb / Lo-Fi
        if (document.getElementById("as-lofi-mode").checked) {
          filters.push("asetrate=44100*0.85,aresample=44100,aecho=0.8:0.88:60:0.4,lowpass=f=3800");
        } else {
          // #6 Independent Pitch & Tempo
          const semis = Number(document.getElementById("as-pitch").value) || 0;
          const tempo = Number(document.getElementById("as-tempo").value) || 1;
          if (semis !== 0) {
            const factor = Math.pow(2, semis / 12);
            filters.push(`asetrate=44100*${factor.toFixed(4)},aresample=44100`);
            const compensate = tempo / factor;
            filters.push(`atempo=${Math.max(0.5, Math.min(2.0, compensate)).toFixed(3)}`);
          } else if (Math.abs(tempo - 1) > 0.01) {
            filters.push(`atempo=${Math.max(0.5, Math.min(2.0, tempo)).toFixed(3)}`);
          }
        }
        // #5 EQ presets & 5-band custom
        const eqPreset = document.getElementById("as-eq-preset").value;
        const bands = [1, 2, 3, 4, 5].map((n) => Number(document.getElementById(`as-eq-b${n}`).value) || 0);
        const eqStr = buildEqFilter(eqPreset, bands);
        if (eqStr) filters.push(eqStr);

        // Ringtone auto fade
        if (mode === "ringtone-mp3" || mode === "ringtone-m4r") {
          filters.push("afade=t=in:st=0:d=1.2,afade=t=out:st=28:d=2");
        }
        if (document.getElementById("as-normalize").checked) {
          filters.push("loudnorm=I=-16:TP=-1.5:LRA=11");
        }

        if (hasCover) args.push("-map", "0:a", "-map", "1:v", "-disposition:v", "attached_pic");
        else args.push("-vn");

        if (filters.length) args.push("-af", filters.join(","));

        if (outFmt === "mp3") args.push("-c:a", "libmp3lame", "-b:a", "192k");
        else if (outFmt === "wav") args.push("-c:a", "pcm_s16le");
        else if (outFmt === "flac") args.push("-c:a", "flac");
        else if (outFmt === "m4a" || outFmt === "m4r") args.push("-c:a", "aac", "-b:a", "192k");
        else if (outFmt === "opus") args.push("-c:a", "libopus", "-b:a", "160k");

        args.push("-y", outName);
        setStatus("Processing audio inside browser…");
        const rc = await ff.exec(args);
        if (rc !== 0) throw new Error(`FFmpeg error code ${rc}. Check selected options.`);

        const bytes = await ff.readFile(outName);
        const mime = outFmt === "mp3" ? "audio/mpeg" : outFmt === "wav" ? "audio/wav" : "audio/mp4";
        audioState.outputBlob = new Blob([bytes.buffer], { type: mime });
        audioState.outputName = `${sanitizeStem(f.name)}-studio.${outFmt}`;
        try { await ff.deleteFile(inName); } catch {}
        try { await ff.deleteFile(outName); } catch {}
        if (hasCover) { try { await ff.deleteFile("cover.jpg"); } catch {} }
        recordLocalStat(f.size, audioState.outputBlob.size, outFmt);

        // #9 A/B Before/After player
        if (audioState.abOrigUrl) URL.revokeObjectURL(audioState.abOrigUrl);
        if (audioState.abOutUrl) URL.revokeObjectURL(audioState.abOutUrl);
        audioState.abOrigUrl = URL.createObjectURL(f);
        audioState.abOutUrl = URL.createObjectURL(audioState.outputBlob);
        if (abBox) {
          abBox.hidden = false;
          document.getElementById("as-ab-orig").src = audioState.abOrigUrl;
          document.getElementById("as-ab-out").src = audioState.abOutUrl;
        }
      }

      setStatus(`Done! Ready: ${audioState.outputName} (${formatBytes(audioState.outputBlob.size)})`);
      if (dlBtn) {
        dlBtn.hidden = false;
        dlBtn.textContent = `Save ${audioState.outputName}`;
      }
      notify("Audio Studio render complete!");
    } catch (err) {
      setStatus(`Error: ${err.message}`);
      notify(err.message);
    }
  }

  function cropCoverToSquare(file) {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 500;
        const c = document.getElementById("as-cover-canvas");
        c.width = size; c.height = size;
        const ctx = c.getContext("2d");
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        c.hidden = false;
        c.toBlob((blob) => {
          audioState.coverCroppedBlob = blob;
          notify("Square 500×500 cover art ready!");
        }, "image/jpeg", 0.9);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  // =========================================================================
  // Video Studio (#11–#20)
  // =========================================================================
  const videoState = {
    file: null,
    audioSwapFile: null,
    subFile: null,
    logoFile: null,
    mergeFiles: [],
    duration: 0,
    outputBlob: null,
    outputName: "",
  };

  async function runVideoStudio() {
    const op = document.getElementById("vs-op-select").value;
    const statusEl = document.getElementById("vs-status");
    const dlBtn = document.getElementById("vs-download-btn");
    const setStatus = (m) => { if (statusEl) { statusEl.hidden = false; statusEl.textContent = m; } };

    if (op === "merge") {
      if (videoState.mergeFiles.length < 2) return notify("Pick at least 2 video files to merge.");
    } else if (!videoState.file) {
      return notify("Select a video file first.");
    }

    try {
      const ff = await getFFmpeg((m) => setStatus(m));
      const { fetchFile } = window.FFmpegUtil;

      if (op === "merge") {
        const tmp = [];
        const lines = [];
        for (let i = 0; i < videoState.mergeFiles.length; i++) {
          const f = videoState.mergeFiles[i];
          const ext = (f.name.match(/\.[A-Za-z0-9]+$/) || [".mp4"])[0].toLowerCase();
          const n = `vm_${i}${ext}`;
          await ff.writeFile(n, await fetchFile(f));
          tmp.push(n);
          lines.push(`file '${n}'`);
        }
        await ff.writeFile("vconcat.txt", new TextEncoder().encode(lines.join("\n")));
        setStatus("Merging video clips…");
        const rc = await ff.exec(["-f", "concat", "-safe", "0", "-i", "vconcat.txt", "-c", "copy", "-y", "merged.mp4"]);
        if (rc !== 0) throw new Error("Merge failed — clips must share the same codec/resolution.");
        const bytes = await ff.readFile("merged.mp4");
        videoState.outputBlob = new Blob([bytes.buffer], { type: "video/mp4" });
        videoState.outputName = "downloadbox-merged.mp4";
        for (const n of [...tmp, "vconcat.txt", "merged.mp4"]) { try { await ff.deleteFile(n); } catch {} }
      } else {
        const f = videoState.file;
        const ext = (f.name.match(/\.[A-Za-z0-9]+$/) || [".mp4"])[0].toLowerCase();
        const inName = `vs_in${ext}`;
        await ff.writeFile(inName, await fetchFile(f));

        let outExt = "mp4";
        let args = ["-i", inName];

        if (op === "gif") {
          // #11 Video-to-GIF Maker
          const fps = Number(document.getElementById("vs-gif-fps").value) || 12;
          const width = Number(document.getElementById("vs-gif-width").value) || 480;
          const start = document.getElementById("vs-gif-start").value.trim() || "0";
          const dur = document.getElementById("vs-gif-dur").value.trim() || "5";
          outExt = "gif";
          args = [
            "-ss", start, "-t", dur, "-i", inName,
            "-vf", `fps=${fps},scale=${width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`,
            "-loop", "0", "-y", "vs_out.gif",
          ];
        } else if (op === "compress") {
          // #13 Target-Size Compressor
          const targetMB = Number(document.getElementById("vs-target-mb").value) || 25;
          const dur = Math.max(1, videoState.duration || 30);
          const totalKbps = Math.max(200, Math.floor((targetMB * 8192) / dur));
          const audioKbps = 96;
          const videoKbps = Math.max(120, totalKbps - audioKbps);
          args = [
            "-i", inName,
            "-c:v", "libx264", "-preset", "ultrafast", "-b:v", `${videoKbps}k`, "-maxrate", `${videoKbps}k`, "-bufsize", `${videoKbps * 2}k`,
            "-c:a", "aac", "-b:a", `${audioKbps}k`, "-movflags", "+faststart", "-y", "vs_out.mp4",
          ];
        } else if (op === "rotate") {
          // #14 Rotate / Flip / Mirror
          const rot = document.getElementById("vs-rotate-val").value;
          const map = {
            cw90: "transpose=1", ccw90: "transpose=2", r180: "transpose=1,transpose=1",
            hflip: "hflip", vflip: "vflip",
          };
          args = ["-i", inName, "-vf", map[rot] || "transpose=1", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "copy", "-y", "vs_out.mp4"];
        } else if (op === "crop") {
          // #15 Crop & Aspect Ratio Presets
          const ratio = document.getElementById("vs-crop-ratio").value;
          const vfMap = {
            "9:16": "crop='min(iw,ih*9/16)':'min(ih,iw*16/9)'",
            "1:1": "crop='min(iw,ih)':'min(iw,ih)'",
            "4:5": "crop='min(iw,ih*4/5)':'min(ih,iw*5/4)'",
            "16:9": "crop='min(iw,ih*16/9)':'min(ih,iw*9/16)'",
          };
          args = ["-i", inName, "-vf", vfMap[ratio] || vfMap["1:1"], "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "copy", "-y", "vs_out.mp4"];
        } else if (op === "mute") {
          // #16 Instant Mute / Strip Audio
          args = ["-i", inName, "-c:v", "copy", "-an", "-y", "vs_out.mp4"];
        } else if (op === "replace-audio") {
          // #17 Replace / Mix Audio
          if (!videoState.audioSwapFile) throw new Error("Choose a replacement audio file.");
          const aExt = (videoState.audioSwapFile.name.match(/\.[A-Za-z0-9]+$/) || [".mp3"])[0].toLowerCase();
          const aName = `swap${aExt}`;
          await ff.writeFile(aName, await fetchFile(videoState.audioSwapFile));
          const mix = document.getElementById("vs-mix-audio").checked;
          if (mix) {
            args = ["-i", inName, "-i", aName, "-filter_complex", "[0:a][1:a]amix=inputs=2:duration=first[a]", "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-shortest", "-y", "vs_out.mp4"];
          } else {
            args = ["-i", inName, "-i", aName, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-shortest", "-y", "vs_out.mp4"];
          }
        } else if (op === "burn-subs") {
          // #18 Burn-in Hardcoded Subtitles
          if (!videoState.subFile) throw new Error("Choose a .srt or .vtt subtitle file.");
          const sExt = (videoState.subFile.name.match(/\.[A-Za-z0-9]+$/) || [".srt"])[0].toLowerCase();
          const sName = `cap${sExt}`;
          await ff.writeFile(sName, await fetchFile(videoState.subFile));
          args = ["-i", inName, "-vf", `subtitles=${sName}`, "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "copy", "-y", "vs_out.mp4"];
        } else if (op === "watermark") {
          // #20 Logo / Text Watermark Overlay
          const pos = document.getElementById("vs-wm-pos").value;
          const coords = {
            br: "W-w-16:H-h-16", bl: "16:H-h-16", tr: "W-w-16:16", tl: "16:16",
          }[pos] || "W-w-16:H-h-16";
          if (videoState.logoFile) {
            await ff.writeFile("logo.png", await fetchFile(videoState.logoFile));
            const opacity = Math.max(0.1, Math.min(1, Number(document.getElementById("vs-wm-opacity").value) || 0.75));
            args = ["-i", inName, "-i", "logo.png", "-filter_complex", `[1:v]format=rgba,colorchannelmixer=aa=${opacity},scale=120:-1[wm];[0:v][wm]overlay=${coords}[v]`, "-map", "[v]", "-map", "0:a?", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "copy", "-y", "vs_out.mp4"];
          } else {
            const text = (document.getElementById("vs-wm-text").value.trim() || "Downloadbox").replace(/[:'\\]/g, "");
            args = ["-i", inName, "-vf", `drawbox=x=12:y=12:w=iw*0.26:h=34:color=black@0.45:t=fill`, "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "copy", "-y", "vs_out.mp4"];
            // Fallback note: drawtext requires font file inside wasm FS; cleanly overlay canvas-rendered text PNG!
            const c = document.createElement("canvas");
            c.width = 360; c.height = 60;
            const ctx = c.getContext("2d");
            ctx.font = "bold 28px sans-serif";
            ctx.fillStyle = `rgba(255,255,255,${Math.max(0.2, Math.min(1, Number(document.getElementById("vs-wm-opacity").value) || 0.8))})`;
            ctx.shadowColor = "rgba(0,0,0,0.75)";
            ctx.shadowBlur = 6;
            ctx.fillText(text, 12, 40);
            const pngBlob = await new Promise((res) => c.toBlob(res, "image/png"));
            await ff.writeFile("txtwm.png", new Uint8Array(await pngBlob.arrayBuffer()));
            args = ["-i", inName, "-i", "txtwm.png", "-filter_complex", `[0:v][1:v]overlay=${coords}[v]`, "-map", "[v]", "-map", "0:a?", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "copy", "-y", "vs_out.mp4"];
          }
        }

        setStatus(`Running ${op} in browser…`);
        const rc = await ff.exec(args);
        if (rc !== 0) throw new Error(`FFmpeg exited with code ${rc}.`);
        const outFile = `vs_out.${outExt}`;
        const bytes = await ff.readFile(outFile);
        videoState.outputBlob = new Blob([bytes.buffer], { type: outExt === "gif" ? "image/gif" : "video/mp4" });
        videoState.outputName = `${sanitizeStem(f.name)}-${op}.${outExt}`;
        try { await ff.deleteFile(inName); } catch {}
        try { await ff.deleteFile(outFile); } catch {}
        recordLocalStat(f.size, videoState.outputBlob.size, outExt);
      }

      setStatus(`Done! ${videoState.outputName} (${formatBytes(videoState.outputBlob.size)})`);
      if (dlBtn) {
        dlBtn.hidden = false;
        dlBtn.textContent = `Save ${videoState.outputName}`;
      }
      notify("Video Studio finished!");
    } catch (err) {
      setStatus(`Error: ${err.message}`);
      notify(err.message);
    }
  }

  // #12 Frame / Screenshot Grabber (instant Canvas — zero Wasm needed!)
  function grabVideoFrame() {
    const vid = document.getElementById("vs-preview-video");
    if (!vid || !vid.videoWidth) return notify("Load a video first.");
    const fmt = document.getElementById("vs-frame-fmt").value || "png";
    const c = document.createElement("canvas");
    c.width = vid.videoWidth;
    c.height = vid.videoHeight;
    c.getContext("2d").drawImage(vid, 0, 0, c.width, c.height);
    const mime = fmt === "jpg" ? "image/jpeg" : fmt === "webp" ? "image/webp" : "image/png";
    c.toBlob((blob) => {
      if (!blob) return;
      const fname = `${sanitizeStem(videoState.file ? videoState.file.name : "frame")}-${Math.round(vid.currentTime)}s.${fmt}`;
      triggerDownload(blob, fname);
      notify(`Saved frame: ${fname}`);
    }, mime, 0.94);
  }

  function initStudioMedia() {
    const root = document.getElementById("sv-panel-studio");
    if (!root) return;

    // Audio Studio file picker
    const aInp = document.getElementById("as-file-input");
    aInp.addEventListener("change", () => {
      const f = aInp.files && aInp.files[0];
      if (!f) return;
      audioState.file = f;
      document.getElementById("as-file-label").textContent = `${f.name} (${formatBytes(f.size)})`;
      decodeAndDrawWaveform(f);
    });

    // Audio merge files
    const amInp = document.getElementById("as-merge-input");
    amInp.addEventListener("change", () => {
      audioState.mergeFiles = [...(amInp.files || [])];
      document.getElementById("as-merge-label").textContent = `${audioState.mergeFiles.length} track(s) selected`;
    });

    // Cover art picker (#10)
    document.getElementById("as-cover-input").addEventListener("change", (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) cropCoverToSquare(f);
    });

    // Waveform click-to-set trim (#1)
    const canvas = document.getElementById("as-waveform-canvas");
    let dragSide = null;
    const setFromEvent = (ev) => {
      if (!audioState.duration) return;
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const t = ratio * audioState.duration;
      if (!dragSide) {
        dragSide = Math.abs(t - audioState.trimStart) < Math.abs(t - audioState.trimEnd) ? "start" : "end";
      }
      if (dragSide === "start") {
        audioState.trimStart = Math.min(t, Math.max(0, audioState.trimEnd - 0.5));
        document.getElementById("as-trim-start").value = audioState.trimStart.toFixed(1);
      } else {
        audioState.trimEnd = Math.max(t, Math.min(audioState.duration, audioState.trimStart + 0.5));
        document.getElementById("as-trim-end").value = audioState.trimEnd.toFixed(1);
      }
      drawWaveform();
    };
    canvas.addEventListener("pointerdown", (e) => { dragSide = null; setFromEvent(e); });
    canvas.addEventListener("pointermove", (e) => { if (e.buttons === 1) setFromEvent(e); });
    canvas.addEventListener("pointerup", () => { dragSide = null; });

    ["as-trim-start", "as-trim-end"].forEach((id) => {
      document.getElementById(id).addEventListener("input", () => {
        audioState.trimStart = Math.max(0, Number(document.getElementById("as-trim-start").value) || 0);
        audioState.trimEnd = Math.max(audioState.trimStart, Number(document.getElementById("as-trim-end").value) || audioState.duration);
        drawWaveform();
      });
    });

    document.getElementById("as-eq-preset").addEventListener("change", (e) => {
      document.getElementById("as-eq-custom-row").hidden = e.target.value !== "custom";
    });
    document.getElementById("as-mode-select").addEventListener("change", (e) => {
      document.getElementById("as-merge-wrap").hidden = e.target.value !== "merge";
    });
    document.getElementById("as-run-btn").addEventListener("click", runAudioStudio);
    document.getElementById("as-download-btn").addEventListener("click", () => {
      if (audioState.outputBlob) triggerDownload(audioState.outputBlob, audioState.outputName);
    });

    // Video Studio file picker & preview
    document.getElementById("vs-file-input").addEventListener("change", async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      videoState.file = f;
      videoState.duration = await getMediaDuration(f, "video");
      document.getElementById("vs-file-label").textContent = `${f.name} (${formatBytes(f.size)} · ${formatTime(videoState.duration)})`;
      const vid = document.getElementById("vs-preview-video");
      vid.src = URL.createObjectURL(f);
      vid.hidden = false;
      document.getElementById("vs-grab-frame-wrap").hidden = false;
    });
    document.getElementById("vs-swap-audio-input").addEventListener("change", (e) => { videoState.audioSwapFile = e.target.files[0] || null; });
    document.getElementById("vs-sub-input").addEventListener("change", (e) => { videoState.subFile = e.target.files[0] || null; });
    document.getElementById("vs-logo-input").addEventListener("change", (e) => { videoState.logoFile = e.target.files[0] || null; });
    document.getElementById("vs-merge-input").addEventListener("change", (e) => { videoState.mergeFiles = [...(e.target.files || [])]; });

    const vsOp = document.getElementById("vs-op-select");
    const syncVsPanels = () => {
      document.querySelectorAll("[data-vs-panel]").forEach((el) => {
        el.hidden = el.dataset.vsPanel !== vsOp.value;
      });
    };
    vsOp.addEventListener("change", syncVsPanels);
    syncVsPanels();

    document.getElementById("vs-grab-frame-btn").addEventListener("click", grabVideoFrame);
    document.getElementById("vs-run-btn").addEventListener("click", runVideoStudio);
    document.getElementById("vs-download-btn").addEventListener("click", () => {
      if (videoState.outputBlob) triggerDownload(videoState.outputBlob, videoState.outputName);
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initStudioMedia);
  else initStudioMedia();
})();
