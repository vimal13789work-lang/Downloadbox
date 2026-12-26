/* ==========================================================================
   Downloadbox Simple Mode — 3 Steps Only:
   1. Paste URL  2. Choose MP3 or Video  3. Click Download
   Reads optional custom backend URL (dbx_api_base_v1) for Cloudflare Pages
   frontends connected to a FastAPI backend (Render, VPS, or Tunnel).
   ========================================================================== */
(() => {
  "use strict";

  const API_BASE_KEY = "dbx_api_base_v1";
  const $ = (id) => document.getElementById(id);

  const state = {
    format: "mp3", // "mp3" | "mp4"
    apiBase: (localStorage.getItem(API_BASE_KEY) || "").trim().replace(/\/+$/, ""),
    serverAvailable: null, // null = checking, true = FastAPI ready, false = static-only
    busy: false,
    pollTimer: null,
  };

  function apiUrl(path) {
    return `${state.apiBase}${path}`;
  }

  function toast(msg) {
    const t = $("toast");
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, 2800);
  }

  function escapeHtml(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function cleanYouTubeUrl(raw) {
    const text = (raw || "").trim();
    if (!text) return "";
    try {
      const u = new URL(text.startsWith("http") ? text : `https://${text}`);
      if (!/(^|\.)(youtube\.com|youtu\.be)$/i.test(u.hostname)) return "";
      const list = u.searchParams.get("list");
      let vid = u.searchParams.get("v");
      if (/youtu\.be$/i.test(u.hostname)) vid = u.pathname.replace(/^\/+/, "").split("/")[0] || null;
      else if (/^\/(shorts|embed|live)\//i.test(u.pathname)) vid = u.pathname.split("/")[2] || null;
      if (list && !vid) return `https://www.youtube.com/playlist?list=${list}`;
      if (vid && list) return `https://www.youtube.com/watch?v=${vid}&list=${list}`;
      if (vid) return `https://www.youtube.com/watch?v=${vid}`;
      return "";
    } catch {
      return "";
    }
  }

  function isWindows() {
    return /win/i.test(navigator.platform || navigator.userAgent || "");
  }

  function buildAutoCommand(url, fmt) {
    const q = isWindows()
      ? `'${url.replace(/'/g, "''")}'`
      : `'${url.replace(/'/g, `'\\''`)}'`;
    const isPlaylist = /list=/i.test(url);
    const plFlag = isPlaylist ? "--yes-playlist " : "--no-playlist ";
    if (fmt === "mp3") {
      return `yt-dlp ${plFlag}-f "bestaudio/best" -x --audio-format mp3 --audio-quality 192K --embed-metadata --embed-thumbnail -o "%(playlist_index|01)s - %(title)s.%(ext)s" ${q}`;
    }
    return `yt-dlp ${plFlag}-f "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best" --merge-output-format mp4 --embed-metadata -o "%(playlist_index|01)s - %(title)s.%(ext)s" ${q}`;
  }

  function triggerBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function setBusy(busy, label) {
    state.busy = busy;
    const btn = $("simple-download-btn");
    const lbl = btn?.querySelector(".btn-label");
    if (!btn) return;
    btn.disabled = busy;
    btn.classList.toggle("is-loading", busy);
    if (lbl && label) lbl.textContent = label;
  }

  function showSimpleError(msg) {
    const box = $("simple-result");
    if (!box) return;
    box.hidden = false;
    box.innerHTML = `<div class="simple-res-error">${escapeHtml(msg)}</div>`;
  }

  async function detectBackend() {
    try {
      const res = await fetch(apiUrl("/api/health"), {
        cache: "no-store",
        credentials: "include",
      });
      state.serverAvailable = res.ok;
    } catch {
      state.serverAvailable = false;
    }
    return state.serverAvailable;
  }

  async function fetchPreview(url) {
    try {
      const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  function renderServerProgress(job) {
    const box = $("simple-result");
    if (!box) return;
    const pct = Math.min(100, Math.max(0, Math.round(job.overall_progress || 0)));
    const ready = job.status === "done" || job.status === "partial";
    const failed = job.status === "failed";
    box.hidden = false;
    const dlHref = apiUrl(`/api/jobs/${encodeURIComponent(job.job_id)}/download`);

    if (ready) {
      box.innerHTML = `
        <div class="simple-res-card is-ready">
          <div class="simple-res-title">✓ Ready — ${escapeHtml(job.output_file_name || job.bundle_name)}</div>
          <p class="simple-res-sub">Your ${job.is_zip ? "ZIP archive" : job.format.toUpperCase()} download has started automatically.</p>
          <a class="btn btn-dark btn-sm" href="${escapeHtml(dlHref)}" download>Download again</a>
        </div>`;
    } else if (failed) {
      box.innerHTML = `<div class="simple-res-error">${escapeHtml(job.error || "Download failed. Please check the URL and try again.")}</div>`;
    } else {
      const label = job.status === "packaging" ? "Packaging files…" : job.status === "queued" ? "Starting…" : `Downloading… ${pct}%`;
      box.innerHTML = `
        <div class="simple-res-card">
          <div class="simple-res-title">${escapeHtml(label)}</div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          <p class="simple-res-sub">${job.completed_items}/${job.total_items} finished · ${escapeHtml(job.quality_label)}</p>
        </div>`;
    }
  }

  async function runServerFlow(url) {
    setBusy(true, "Preparing…");
    const box = $("simple-result");
    box.hidden = false;
    box.innerHTML = `<div class="simple-res-card"><div class="simple-res-title">Fetching video details…</div><div class="progress-track"><div class="progress-fill" style="width:15%"></div></div></div>`;

    const inspRes = await fetch(apiUrl("/api/inspect"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ url, mode: "auto" }),
    });
    const insp = await inspRes.json().catch(() => ({}));
    if (!inspRes.ok) throw new Error(insp.detail || "Could not load that YouTube link.");

    const items = (insp.items || []).filter((i) => i.is_available);
    if (!items.length) throw new Error("No downloadable videos found at that link.");

    const jobRes = await fetch(apiUrl("/api/jobs"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        items: items.map((i) => ({ id: i.id, title: i.title, url: i.url, channel: i.channel, upload_date: i.upload_date })),
        format: state.format,
        audio_bitrate: "192",
        video_quality: "1080",
        embed_metadata: true,
        embed_thumbnail: true,
        bundle_name: items.length === 1 ? items[0].title : `${insp.title} (${state.format.toUpperCase()})`,
      }),
    });
    const job = await jobRes.json().catch(() => ({}));
    if (!jobRes.ok) throw new Error(job.detail || "Could not start download.");

    renderServerProgress(job);
    clearInterval(state.pollTimer);
    state.pollTimer = setInterval(async () => {
      try {
        const r = await fetch(apiUrl(`/api/jobs/${encodeURIComponent(job.job_id)}`), {
          credentials: "include",
        });
        if (!r.ok) return;
        const cur = await r.json();
        renderServerProgress(cur);
        if (cur.status === "done" || cur.status === "partial") {
          clearInterval(state.pollTimer);
          setBusy(false, "Download");
          const a = document.createElement("a");
          a.href = apiUrl(`/api/jobs/${encodeURIComponent(cur.job_id)}/download`);
          a.download = cur.output_file_name || "";
          document.body.appendChild(a);
          a.click();
          a.remove();
          toast("Download started!");
        } else if (cur.status === "failed" || cur.status === "cancelled") {
          clearInterval(state.pollTimer);
          setBusy(false, "Download");
        }
      } catch {
        // Ignore transient poll error
      }
    }, 1000);
  }

  async function renderNoBackendCard(url) {
    setBusy(true, "Checking…");
    const preview = await fetchPreview(url);
    setBusy(false, "Download");

    const cmd = buildAutoCommand(url, state.format);
    const win = isWindows();
    const scriptExt = win ? "bat" : "sh";
    const installCmd = win ? "winget install yt-dlp.yt-dlp Gyan.FFmpeg" : "brew install yt-dlp ffmpeg";
    const thumbHtml = preview?.thumbnail_url
      ? `<img src="${escapeHtml(preview.thumbnail_url)}" alt="" class="simple-res-thumb" />`
      : "";
    const titleText = preview?.title || (/list=/i.test(url) ? "YouTube Playlist" : "YouTube Video");

    const box = $("simple-result");
    box.hidden = false;
    box.innerHTML = `
      <div class="simple-res-card">
        <div class="simple-res-head">
          ${thumbHtml}
          <div style="min-width:0;flex:1">
            <div class="simple-res-title">Connect backend for direct ${escapeHtml(state.format.toUpperCase())} download</div>
            <p class="simple-res-sub">
              Cloudflare Pages cannot download directly from YouTube (no server). Paste your backend URL below (Render Free, VPS, or local Tunnel) to enable 1-click browser downloads for <strong>${escapeHtml(titleText)}</strong>.
            </p>
          </div>
        </div>
        <form id="simple-connect-form" style="display:flex;gap:8px;flex-wrap:wrap">
          <input type="url" id="simple-api-input" class="tool-input mono" style="flex:1;min-width:200px;height:38px"
                 value="${escapeHtml(state.apiBase)}" placeholder="https://your-downloadbox-api.onrender.com" required />
          <button type="submit" class="btn btn-primary btn-sm">Connect &amp; Download</button>
        </form>
        <details style="margin-top:2px">
          <summary style="cursor:pointer;font-size:0.78rem;color:var(--ink-muted);font-weight:600">Or run locally with yt-dlp command</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px">
            <pre class="cmd-box mono" style="max-height:95px">${escapeHtml(cmd)}</pre>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              <button type="button" class="btn btn-secondary btn-xs" id="simple-copy-again">Copy command</button>
              <button type="button" class="btn btn-secondary btn-xs" id="simple-save-script">Save .${scriptExt}</button>
              <span class="simple-install-hint">Install once: <code class="mono" id="simple-install-code">${escapeHtml(installCmd)}</code></span>
            </div>
          </div>
        </details>
      </div>`;

    $("simple-connect-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const val = ($("simple-api-input").value || "").trim().replace(/\/+$/, "");
      if (!val.startsWith("http")) return showSimpleError("Backend URL must start with https:// or http://");
      state.apiBase = val;
      localStorage.setItem(API_BASE_KEY, val);
      const ok = await detectBackend();
      if (!ok) {
        showSimpleError(`Could not reach ${val}/api/health. Check that the backend is running and CORS allows this domain.`);
        return;
      }
      toast("Backend connected! Starting download…");
      try {
        await runServerFlow(url);
      } catch (err) {
        setBusy(false, "Download");
        showSimpleError(err.message || "Download failed.");
      }
    });

    $("simple-copy-again").addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(cmd); toast("Command copied!"); } catch { toast("Copy manually from the box above."); }
    });
    $("simple-save-script").addEventListener("click", () => {
      const content = win ? `@echo off\r\n${cmd}\r\npause\r\n` : `#!/usr/bin/env bash\nset -e\n${cmd}\n`;
      triggerBlob(new Blob([content], { type: "text/plain;charset=utf-8" }), `download-${state.format}.${scriptExt}`);
    });
    $("simple-install-code").addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(installCmd); toast("Install command copied!"); } catch {}
    });
  }

  async function handleDownload(ev) {
    ev.preventDefault();
    if (state.busy) return;
    const raw = ($("simple-url-input")?.value || "").trim();
    const clean = cleanYouTubeUrl(raw);
    if (!clean) {
      showSimpleError("Please paste a valid YouTube video or playlist link.");
      $("simple-url-input")?.focus();
      return;
    }

    try {
      const ok = await detectBackend();
      if (ok) await runServerFlow(clean);
      else await renderNoBackendCard(clean);
    } catch (err) {
      setBusy(false, "Download");
      showSimpleError(err.message || "Something went wrong. Please try again.");
    }
  }

  function setFormat(fmt) {
    state.format = fmt;
    document.querySelectorAll("[data-simple-fmt]").forEach((btn) => {
      const active = btn.dataset.simpleFmt === fmt;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-checked", String(active));
    });
  }

  function initSimpleMode() {
    if (!$("simple-card")) return;

    document.body.classList.add("is-simple-mode");

    // Allow ?api=https://... deep link to wire backend in 1 click
    const params = new URLSearchParams(location.search);
    const apiParam = (params.get("api") || "").trim().replace(/\/+$/, "");
    if (apiParam.startsWith("http")) {
      state.apiBase = apiParam;
      localStorage.setItem(API_BASE_KEY, apiParam);
    }

    detectBackend();

    $("simple-form").addEventListener("submit", handleDownload);

    document.querySelectorAll("[data-simple-fmt]").forEach((btn) => {
      btn.addEventListener("click", () => setFormat(btn.dataset.simpleFmt));
    });

    $("simple-paste-btn").addEventListener("click", async () => {
      try {
        const text = (await navigator.clipboard.readText()).trim();
        if (text) {
          $("simple-url-input").value = text;
          toast("Link pasted!");
        }
      } catch {
        toast("Press Ctrl/Cmd + V to paste");
      }
    });

    const advBtn = $("toggle-full-suite-btn");
    if (advBtn) {
      advBtn.addEventListener("click", () => {
        const showingSimple = document.body.classList.contains("is-simple-mode");
        document.body.classList.toggle("is-simple-mode", !showingSimple);
        advBtn.setAttribute("aria-expanded", String(showingSimple));
        advBtn.textContent = showingSimple
          ? "Back to simple downloader ▴"
          : "Need offline converter or advanced options? ▾";
        if (showingSimple) {
          if (state.serverAvailable) $("inspect-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
          else {
            const sv = $("serverless-section");
            if (sv) { sv.hidden = false; sv.scrollIntoView({ behavior: "smooth", block: "start" }); }
          }
        }
      });
    }

    const shared = params.get("url");
    if (shared && cleanYouTubeUrl(shared)) {
      $("simple-url-input").value = shared;
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initSimpleMode);
  else initSimpleMode();
})();
