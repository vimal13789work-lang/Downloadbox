/* ==========================================================================
   Downloadbox v3 — Workflow, Privacy & Ecosystem Suite (#41–#60)
   100% Free, Zero-Server, Client-Side Enhancements
   ========================================================================== */
(() => {
  "use strict";

  const core = () => window.DownloadboxCore;
  const notify = (m) => core().notify(m);
  const escapeHtml = (v) => core().escapeHtml(v);
  const formatBytes = (b) => core().formatBytes(b);
  const triggerDownload = (b, n) => core().triggerDownload(b, n);

  const KEYS = {
    scripts: "dbx_saved_scripts_v1",
    accent: "dbx_accent_v1",
    lang: "dbx_lang_v1",
    density: "dbx_density_v1",
    apiBase: "dbx_api_base_v1",
  };

  // #43 Multi-language UI dictionary (English / Hinglish / हिंदी)
  const I18N = {
    en: {
      heroTitle: "Save YouTube videos & playlists, your way.",
      tabCmd: "yt-dlp Builder",
      tabConv: "Offline Converter",
      tabStudio: "Audio & Video Studio",
      tabTools: "File & Playlist Tools",
      tabMore: "Privacy & Settings",
    },
    hinglish: {
      heroTitle: "YouTube videos & playlists save karo, apni marzi se.",
      tabCmd: "yt-dlp Builder",
      tabConv: "Offline Converter",
      tabStudio: "Audio & Video Studio",
      tabTools: "File & Playlist Tools",
      tabMore: "Privacy & Settings",
    },
    hi: {
      heroTitle: "यूट्यूब वीडियो और प्लेलिस्ट, अपने तरीके से सेव करें।",
      tabCmd: "yt-dlp बिल्डर",
      tabConv: "ऑफलाइन कन्वर्टर",
      tabStudio: "ऑडियो & वीडियो स्टूडियो",
      tabTools: "फ़ाइल & प्लेलिस्ट टूल्स",
      tabMore: "प्राइवेसी & सेटिंग्स",
    },
  };

  const ACCENTS = {
    vermilion: { light: "#c83226", hover: "#a8261c", dark: "#de473a" },
    green: { light: "#1b6e4c", hover: "#14563b", dark: "#3db484" },
    amber: { light: "#b26311", hover: "#8f4e0c", dark: "#e29a3b" },
    graphite: { light: "#302f2d", hover: "#171614", dark: "#9e988e" },
  };

  function applyAccent(name) {
    const p = ACCENTS[name] || ACCENTS.vermilion;
    document.documentElement.dataset.accent = name;
    const isDark = document.documentElement.dataset.theme === "dark";
    document.documentElement.style.setProperty("--accent", isDark ? p.dark : p.light);
    document.documentElement.style.setProperty("--accent-hover", p.hover);
    localStorage.setItem(KEYS.accent, name);
  }

  function applyLang(lang) {
    const d = I18N[lang] || I18N.en;
    const h = document.getElementById("hero-title");
    if (h) h.textContent = d.heroTitle;
    const map = {
      "sv-tab-cmd": d.tabCmd, "sv-tab-conv": d.tabConv,
      "sv-tab-studio": d.tabStudio, "sv-tab-tools": d.tabTools, "sv-tab-more": d.tabMore,
    };
    Object.entries(map).forEach(([id, txt]) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    });
    localStorage.setItem(KEYS.lang, lang);
  }

  function applyDensity(mode) {
    document.documentElement.dataset.density = mode;
    localStorage.setItem(KEYS.density, mode);
  }

  // #41 Saved Scripts Library
  function loadScripts() {
    try { return JSON.parse(localStorage.getItem(KEYS.scripts) || "[]"); } catch { return []; }
  }
  function saveScripts(list) {
    try { localStorage.setItem(KEYS.scripts, JSON.stringify(list)); } catch {}
  }
  function renderScripts(filter = "") {
    const listEl = document.getElementById("eco-scripts-list");
    if (!listEl) return;
    const q = filter.trim().toLowerCase();
    const items = loadScripts().filter((s) => !q || s.name.toLowerCase().includes(q) || s.cmd.toLowerCase().includes(q) || (s.tag || "").toLowerCase().includes(q));
    if (!items.length) {
      listEl.innerHTML = `<p class="conv-hint">No saved scripts yet. Save your active yt-dlp command above!</p>`;
      return;
    }
    listEl.innerHTML = items.map((s) => `
      <div class="history-item" style="align-items:flex-start;flex-direction:column;gap:6px">
        <div style="display:flex;width:100%;justify-content:space-between;align-items:center;gap:8px">
          <strong>${escapeHtml(s.name)} ${s.tag ? `<span class="job-opt-tag">${escapeHtml(s.tag)}</span>` : ""}</strong>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn btn-secondary btn-xs" data-scr-copy="${escapeHtml(s.id)}">Copy</button>
            <button type="button" class="btn btn-ghost btn-xs" data-scr-del="${escapeHtml(s.id)}">Del</button>
          </div>
        </div>
        <code class="mono" style="font-size:0.72rem;color:var(--ink-muted);word-break:break-all">${escapeHtml(s.cmd.slice(0, 180))}</code>
      </div>
    `).join("");

    listEl.querySelectorAll("[data-scr-copy]").forEach((b) => {
      b.addEventListener("click", async () => {
        const s = loadScripts().find((x) => x.id === b.dataset.scrCopy);
        if (s) { try { await navigator.clipboard.writeText(s.cmd); notify("Script copied!"); } catch {} }
      });
    });
    listEl.querySelectorAll("[data-scr-del]").forEach((b) => {
      b.addEventListener("click", () => {
        saveScripts(loadScripts().filter((x) => x.id !== b.dataset.scrDel));
        renderScripts(document.getElementById("eco-scripts-search").value);
      });
    });
  }

  // #47 Local Usage Stats
  function renderLocalStats() {
    const box = document.getElementById("eco-usage-stats");
    if (!box) return;
    let st = { count: 0, inBytes: 0, outBytes: 0, formats: {} };
    try { st = { ...st, ...JSON.parse(localStorage.getItem("dbx_local_stats_v1") || "{}") }; } catch {}
    const topFmt = Object.entries(st.formats).sort((a, b) => b[1] - a[1])[0];
    const diff = Math.max(0, st.inBytes - st.outBytes);
    box.innerHTML = `
      <div class="stat-tile"><span>Files processed</span><strong>${st.count}</strong></div>
      <div class="stat-tile"><span>Total processed</span><strong>${formatBytes(st.inBytes)}</strong></div>
      <div class="stat-tile"><span>Space saved</span><strong>${formatBytes(diff)}</strong></div>
      <div class="stat-tile"><span>Top format</span><strong>${topFmt ? `${topFmt[0]} (${topFmt[1]})` : "—"}</strong></div>
    `;
  }

  // #55 Offline SHA-256 / SHA-1 / SHA-512 Checksum (Web Crypto API)
  async function computeHashes(file) {
    const out = document.getElementById("eco-hash-out");
    if (!file || !out) return;
    out.textContent = "Hashing locally…";
    const buf = await file.arrayBuffer();
    const results = [];
    for (const algo of ["SHA-256", "SHA-1", "SHA-512"]) {
      const digest = await crypto.subtle.digest(algo, buf);
      const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      results.push(`${algo}: ${hex}`);
    }
    out.textContent = results.join("\n");
  }

  // #56 EXIF / Metadata Privacy Stripper
  async function stripMetadata(file) {
    const status = document.getElementById("eco-strip-status");
    if (!file || !status) return notify("Choose a file to strip metadata.");
    status.hidden = false;
    try {
      if (file.type.startsWith("image/")) {
        status.textContent = "Re-encoding image cleanly (all EXIF/GPS tags stripped)…";
        const url = URL.createObjectURL(file);
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
        const c = document.createElement("canvas");
        c.width = img.width; c.height = img.height;
        c.getContext("2d").drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        const mime = file.type === "image/png" ? "image/png" : "image/jpeg";
        const blob = await new Promise((r) => c.toBlob(r, mime, 0.94));
        triggerDownload(blob, `${core().sanitizeStem(file.name)}-clean.${mime === "image/png" ? "png" : "jpg"}`);
        status.textContent = `Done! Clean image downloaded (${formatBytes(blob.size)}).`;
      } else {
        const ff = await core().getFFmpeg((m) => { status.textContent = m; });
        const { fetchFile } = window.FFmpegUtil;
        const ext = (file.name.match(/\.[A-Za-z0-9]+$/) || [".mp4"])[0].toLowerCase();
        await ff.writeFile(`st_in${ext}`, await fetchFile(file));
        await ff.exec(["-i", `st_in${ext}`, "-map_metadata", "-1", "-c", "copy", "-y", `st_out${ext}`]);
        const bytes = await ff.readFile(`st_out${ext}`);
        const blob = new Blob([bytes.buffer], { type: file.type || "application/octet-stream" });
        triggerDownload(blob, `${core().sanitizeStem(file.name)}-clean${ext}`);
        try { await ff.deleteFile(`st_in${ext}`); } catch {}
        try { await ff.deleteFile(`st_out${ext}`); } catch {}
        status.textContent = `Done! Metadata stripped (${formatBytes(blob.size)}).`;
      }
      notify("Metadata stripped safely!");
    } catch (err) {
      status.textContent = `Error: ${err.message}`;
    }
  }

  // #57 Batch Image Converter & Compressor
  async function convertImagesBatch() {
    const files = [...(document.getElementById("eco-img-files").files || [])];
    if (!files.length) return notify("Select one or more images.");
    const fmt = document.getElementById("eco-img-fmt").value;
    const q = (Number(document.getElementById("eco-img-quality").value) || 85) / 100;
    const status = document.getElementById("eco-img-status");
    status.hidden = false;
    status.textContent = `Converting ${files.length} image(s)…`;
    const mime = fmt === "png" ? "image/png" : fmt === "webp" ? "image/webp" : "image/jpeg";
    await core().loadScriptOnce(core().JSZIP_URL);
    const zip = new window.JSZip();
    for (const f of files) {
      const url = URL.createObjectURL(f);
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      c.getContext("2d").drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      const blob = await new Promise((r) => c.toBlob(r, mime, q));
      zip.file(`${core().sanitizeStem(f.name)}.${fmt}`, blob);
    }
    const out = files.length === 1
      ? await zip.file(`${core().sanitizeStem(files[0].name)}.${fmt}`).async("blob")
      : await zip.generateAsync({ type: "blob" });
    triggerDownload(out, files.length === 1 ? `${core().sanitizeStem(files[0].name)}.${fmt}` : "downloadbox-images.zip");
    status.textContent = `Done! Converted ${files.length} image(s) to ${fmt.toUpperCase()}.`;
    notify("Images converted!");
  }

  // #51 Downloadable Companion Extension ZIP
  async function downloadExtensionZip() {
    await core().loadScriptOnce(core().JSZIP_URL);
    const zip = new window.JSZip();
    zip.file("manifest.json", JSON.stringify({
      manifest_version: 3, name: "Downloadbox Companion", version: "1.0.0",
      description: "Send active YouTube tab to Downloadbox", permissions: ["activeTab"],
      action: { default_title: "Open in Downloadbox", default_popup: "popup.html" },
    }, null, 2));
    zip.file("popup.html", `<!DOCTYPE html><html><body style="width:260px;font-family:sans-serif;padding:12px"><h3>Downloadbox</h3><button id="go" style="width:100%;padding:10px;background:#c83226;color:#fff;border:0;border-radius:8px;cursor:pointer">Send to Downloadbox</button><script src="popup.js"></script></body></html>`);
    zip.file("popup.js", `chrome.tabs.query({active:true,currentWindow:true},t=>{document.getElementById('go').onclick=()=>chrome.tabs.create({url:'https://download.privacy360.online/?url='+encodeURIComponent(t[0]?.url||'')});});`);
    const blob = await zip.generateAsync({ type: "blob" });
    triggerDownload(blob, "downloadbox-extension-mv3.zip");
    notify("Extension ZIP saved — load unpacked in chrome://extensions!");
  }

  // #58 Browser Capability Diagnostics
  function renderCapabilities() {
    const box = document.getElementById("eco-caps-out");
    if (!box) return;
    const checks = [
      ["WebAssembly", typeof WebAssembly === "object"],
      ["Web Crypto (SHA)", Boolean(window.crypto && crypto.subtle)],
      ["Web Audio API", Boolean(window.AudioContext || window.webkitAudioContext)],
      ["Clipboard API", Boolean(navigator.clipboard)],
      ["Cache API (Offline)", "caches" in window],
      ["Service Worker (PWA)", "serviceWorker" in navigator],
      ["Notifications", "Notification" in window],
      ["Device Memory", navigator.deviceMemory ? `${navigator.deviceMemory} GB` : "Browser-managed"],
    ];
    box.innerHTML = checks.map(([k, v]) => `
      <div class="stat-tile"><span>${escapeHtml(k)}</span><strong>${typeof v === "boolean" ? (v ? "✓ Supported" : "✕ Limited") : escapeHtml(v)}</strong></div>
    `).join("");
  }

  // #59 Printable Tracklist Sheet
  function openPrintableSheet() {
    const urls = (document.getElementById("cmd-urls-input")?.value || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const cmd = document.getElementById("cmd-output")?.textContent || "";
    const w = window.open("", "_blank");
    if (!w) return notify("Allow pop-ups to open printable view.");
    w.document.write(`<!DOCTYPE html><html><head><title>Downloadbox Tracklist</title><style>body{font-family:system-ui,sans-serif;max-width:720px;margin:32px auto;padding:0 16px;color:#171614}h1{margin:0 0 6px}pre{background:#f6f4ef;padding:12px;border-radius:8px;white-space:pre-wrap;word-break:break-all;font-size:12px}li{margin:6px 0;word-break:break-all}</style></head><body><h1>Downloadbox Tracklist</h1><p>Generated at download.privacy360.online · ${new Date().toLocaleString()}</p><h3>URLs (${urls.length})</h3><ol>${urls.map((u) => `<li>${escapeHtml(u)}</li>`).join("") || "<li>None entered yet</li>"}</ol><h3>yt-dlp Command</h3><pre>${escapeHtml(cmd)}</pre><script>window.print()</script></body></html>`);
    w.document.close();
  }

  // #54 Share settings via URL #hash
  function copyHashConfigLink() {
    const cfg = {
      urls: document.getElementById("cmd-urls-input")?.value || "",
      mode: document.getElementById("cmd-playlist-mode")?.value || "auto",
      shell: document.getElementById("cmd-shell-select")?.value || "powershell",
      accent: localStorage.getItem(KEYS.accent) || "vermilion",
    };
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(cfg))));
    const link = `${location.origin}${location.pathname}#cfg=${encoded}`;
    navigator.clipboard?.writeText(link).then(() => notify("Shareable config #hash link copied!")).catch(() => window.prompt("Copy link:", link));
  }

  function restoreHashConfig() {
    if (!location.hash.startsWith("#cfg=")) return;
    try {
      const cfg = JSON.parse(decodeURIComponent(escape(atob(location.hash.slice(5)))));
      if (cfg.urls && document.getElementById("cmd-urls-input")) {
        document.getElementById("cmd-urls-input").value = cfg.urls;
        document.getElementById("cmd-urls-input").dispatchEvent(new Event("input"));
      }
      if (cfg.accent) applyAccent(cfg.accent);
      notify("Loaded shared settings from link!");
    } catch {}
  }

  // #48 Smart Clipboard Prompt
  let lastClipPrompted = "";
  function setupClipboardWatcher() {
    window.addEventListener("focus", async () => {
      if (!navigator.clipboard || !navigator.clipboard.readText) return;
      try {
        const text = (await navigator.clipboard.readText()).trim();
        if (!text || text === lastClipPrompted || !/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(text)) return;
        lastClipPrompted = text;
        const bar = document.getElementById("eco-clip-banner");
        const txt = document.getElementById("eco-clip-url");
        if (bar && txt) {
          txt.textContent = text.slice(0, 64) + (text.length > 64 ? "…" : "");
          bar.hidden = false;
          document.getElementById("eco-clip-use-btn").onclick = () => {
            const inp = document.getElementById("cmd-urls-input");
            if (inp) { inp.value = text; inp.dispatchEvent(new Event("input")); }
            bar.hidden = true;
            notify("Loaded copied YouTube link!");
          };
          document.getElementById("eco-clip-dismiss-btn").onclick = () => { bar.hidden = true; };
        }
      } catch {
        // Silently ignore denied clipboard read
      }
    });
  }

  // #46 Drag-to-reorder converter file queue
  function enableQueueDragReorder() {
    const list = document.getElementById("conv-file-list");
    if (!list) return;
    let dragEl = null;
    list.addEventListener("dragstart", (e) => {
      const row = e.target.closest(".conv-file-row");
      if (!row) return;
      dragEl = row;
      row.style.opacity = "0.5";
    });
    list.addEventListener("dragend", () => {
      if (dragEl) dragEl.style.opacity = "";
      dragEl = null;
    });
    list.addEventListener("dragover", (e) => {
      e.preventDefault();
      const target = e.target.closest(".conv-file-row");
      if (!target || !dragEl || target === dragEl) return;
      const rect = target.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      list.insertBefore(dragEl, after ? target.nextSibling : target);
    });
  }

  // #52 Bookmarklet
  function setupBookmarklet() {
    const a = document.getElementById("eco-bookmarklet");
    if (!a) return;
    a.href = `javascript:void(window.open('https://download.privacy360.online/?url='+encodeURIComponent(location.href),'_blank'))`;
  }

  function initEcosystem() {
    // Wire top-level 5 serverless tabs cleanly
    const tabs = [
      ["sv-tab-cmd", "sv-panel-cmd"],
      ["sv-tab-conv", "sv-panel-conv"],
      ["sv-tab-studio", "sv-panel-studio"],
      ["sv-tab-tools", "sv-panel-tools"],
      ["sv-tab-more", "sv-panel-more"],
    ];
    tabs.forEach(([tId, pId]) => {
      const btn = document.getElementById(tId);
      if (!btn) return;
      btn.addEventListener("click", () => {
        tabs.forEach(([ot, op]) => {
          const active = ot === tId;
          const ob = document.getElementById(ot);
          const opp = document.getElementById(op);
          if (ob) { ob.classList.toggle("is-active", active); ob.setAttribute("aria-selected", String(active)); }
          if (opp) opp.hidden = !active;
        });
        if (tId === "sv-tab-more") { renderLocalStats(); renderCapabilities(); renderScripts(); }
      });
    });

    // Apply saved preferences
    applyAccent(localStorage.getItem(KEYS.accent) || "vermilion");
    const savedLang = localStorage.getItem(KEYS.lang) || "en";
    applyLang(savedLang);
    const savedDensity = localStorage.getItem(KEYS.density) || "comfortable";
    applyDensity(savedDensity);

    document.querySelectorAll("[data-accent-pick]").forEach((b) => {
      b.addEventListener("click", () => { applyAccent(b.dataset.accentPick); notify(`Accent: ${b.dataset.accentPick}`); });
    });
    const langSel = document.getElementById("eco-lang-select");
    if (langSel) { langSel.value = savedLang; langSel.addEventListener("change", () => applyLang(langSel.value)); }
    const densSel = document.getElementById("eco-density-select");
    if (densSel) { densSel.value = savedDensity; densSel.addEventListener("change", () => applyDensity(densSel.value)); }

    // #45 Split-screen toggle
    const splitBtn = document.getElementById("eco-split-toggle");
    if (splitBtn) splitBtn.addEventListener("change", () => {
      document.getElementById("serverless-section")?.classList.toggle("is-split-mode", splitBtn.checked);
    });

    // #41 Scripts save/search
    const saveScrBtn = document.getElementById("eco-save-script-btn");
    if (saveScrBtn) saveScrBtn.addEventListener("click", () => {
      const cmd = document.getElementById("cmd-output")?.textContent?.trim();
      if (!cmd) return;
      const name = document.getElementById("eco-script-name")?.value.trim() || `Script ${new Date().toLocaleDateString()}`;
      const tag = document.getElementById("eco-script-tag")?.value.trim() || "";
      saveScripts([{ id: `s_${Date.now()}`, name, tag, cmd }, ...loadScripts()].slice(0, 50));
      renderScripts();
      notify(`Saved script "${name}"`);
    });
    const scrSearch = document.getElementById("eco-scripts-search");
    if (scrSearch) scrSearch.addEventListener("input", () => renderScripts(scrSearch.value));

    // #42 Preset Export / Import JSON
    const expP = document.getElementById("eco-export-presets-btn");
    if (expP) expP.addEventListener("click", () => {
      const data = localStorage.getItem("dbx_presets_v1") || "[]";
      triggerDownload(new Blob([data], { type: "application/json" }), "downloadbox-presets.json");
      notify("Exported presets JSON");
    });
    const impP = document.getElementById("eco-import-presets-input");
    if (impP) impP.addEventListener("change", async () => {
      const f = impP.files[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        if (!Array.isArray(parsed)) throw new Error("Invalid preset JSON array.");
        localStorage.setItem("dbx_presets_v1", JSON.stringify(parsed));
        notify(`Imported ${parsed.length} preset(s)! Reload to apply.`);
      } catch (err) { notify(err.message); }
    });

    // #49 Offline Wasm Cache Manager
    const preCacheBtn = document.getElementById("eco-precache-btn");
    const clearCacheBtn = document.getElementById("eco-clear-cache-btn");
    if (preCacheBtn) preCacheBtn.addEventListener("click", async () => {
      const st = document.getElementById("eco-cache-status");
      if (st) st.textContent = "Pre-caching FFmpeg engine (~30 MB)…";
      try {
        await core().getFFmpeg((m) => { if (st) st.textContent = m; });
        if (st) st.textContent = "FFmpeg Wasm engine is loaded and cached!";
      } catch (e) { if (st) st.textContent = `Error: ${e.message}`; }
    });
    if (clearCacheBtn) clearCacheBtn.addEventListener("click", async () => {
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      localStorage.removeItem("dbx_local_stats_v1");
      renderLocalStats();
      notify("Offline caches cleared!");
    });

    // #55 Checksums
    document.getElementById("eco-hash-file")?.addEventListener("change", (e) => computeHashes(e.target.files[0]));
    // #56 Metadata Stripper
    document.getElementById("eco-strip-btn")?.addEventListener("click", () => stripMetadata(document.getElementById("eco-strip-file").files[0]));
    // #57 Image Converter
    document.getElementById("eco-img-btn")?.addEventListener("click", convertImagesBatch);
    // #51 Extension ZIP
    document.getElementById("eco-ext-zip-btn")?.addEventListener("click", downloadExtensionZip);
    // #54 Hash config sharing
    document.getElementById("eco-share-cfg-btn")?.addEventListener("click", copyHashConfigLink);
    // #59 Printable tracklist
    document.getElementById("eco-print-btn")?.addEventListener("click", openPrintableSheet);

    // #60 Custom API_BASE Bridge
    const apiInp = document.getElementById("eco-api-base");
    const apiSave = document.getElementById("eco-api-save-btn");
    if (apiInp) apiInp.value = localStorage.getItem(KEYS.apiBase) || "";
    if (apiSave) apiSave.addEventListener("click", () => {
      const val = (apiInp.value || "").trim().replace(/\/+$/, "");
      if (val) localStorage.setItem(KEYS.apiBase, val);
      else localStorage.removeItem(KEYS.apiBase);
      notify(val ? `Saved API Bridge: ${val}` : "Cleared custom API Bridge");
    });

    // #53 Android PWA share target (?text=...)
    const params = new URLSearchParams(location.search);
    const sharedText = params.get("text") || params.get("url") || "";
    const matchYt = sharedText.match(/https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\/\S+/i);
    if (matchYt && document.getElementById("cmd-urls-input")) {
      document.getElementById("cmd-urls-input").value = matchYt[0];
      document.getElementById("cmd-urls-input").dispatchEvent(new Event("input"));
    }

    setupBookmarklet();
    setupClipboardWatcher();
    enableQueueDragReorder();
    restoreHashConfig();
    renderLocalStats();
    renderCapabilities();
    renderScripts();
  }

  // Re-apply accent whenever theme toggles
  const observer = new MutationObserver(() => {
    const acc = localStorage.getItem(KEYS.accent) || "vermilion";
    applyAccent(acc);
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initEcosystem);
  else initEcosystem();
})();
