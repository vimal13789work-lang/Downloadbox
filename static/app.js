(() => {
  "use strict";

  const AUDIO_FORMATS = new Set(["mp3", "wav", "flac", "m4a", "opus"]);
  const VIDEO_FORMATS = new Set(["mp4", "webm", "mkv"]);
  const BITRATE_FORMATS = new Set(["mp3", "m4a", "opus"]);
  const ACTIVE_STATUSES = new Set(["queued", "running", "packaging"]);

  const STORAGE_KEYS = {
    theme: "dbx_theme",
    history: "dbx_history_v1",
    presets: "dbx_presets_v1",
    prefs: "dbx_prefs_v1",
  };

  const QUALITY_OPTIONS = {
    audio: [
      { value: "320", label: "320 kbps · Studio" },
      { value: "256", label: "256 kbps · Very High" },
      { value: "192", label: "192 kbps · Standard" },
      { value: "128", label: "128 kbps · Compact" },
      { value: "96", label: "96 kbps · Voice / Podcast" },
    ],
    video: [
      { value: "best", label: "Best available" },
      { value: "2160", label: "2160p · 4K UHD" },
      { value: "1440", label: "1440p · QHD" },
      { value: "1080", label: "1080p · Full HD" },
      { value: "720", label: "720p · HD" },
      { value: "480", label: "480p · SD" },
      { value: "360", label: "360p · Compact" },
    ],
  };

  const BUILTIN_PRESETS = [
    {
      id: "builtin_music",
      name: "Music Library (MP3 320)",
      builtin: true,
      config: { format: "mp3", audioBitrate: "320", sampleRate: "44100", channels: "stereo", normalize: false, speed: 1 },
    },
    {
      id: "builtin_podcast",
      name: "Podcast / Lecture (MP3 Mono 96)",
      builtin: true,
      config: { format: "mp3", audioBitrate: "96", sampleRate: "22050", channels: "mono", normalize: true, speed: 1.25 },
    },
    {
      id: "builtin_lossless",
      name: "Studio Lossless (FLAC 48 kHz)",
      builtin: true,
      config: { format: "flac", sampleRate: "48000", channels: "stereo", normalize: false, speed: 1 },
    },
    {
      id: "builtin_archive_vid",
      name: "Archive Video (MP4 1080p H.264)",
      builtin: true,
      config: { format: "mp4", videoQuality: "1080", videoCodec: "h264", fpsCap: "best", subMode: "embed" },
    },
    {
      id: "builtin_small_vid",
      name: "Small Video (MP4 480p 30fps)",
      builtin: true,
      config: { format: "mp4", videoQuality: "480", videoCodec: "h264", fpsCap: "30", subMode: "off" },
    },
  ];

  const state = {
    inputMode: "single", // single | batch
    currentUrl: "",
    inspected: null,
    selectedIds: new Set(),
    lastClickedIndex: null,
    filterText: "",
    durationFilter: "all",
    sortBy: "index",
    queueFilter: "all",

    format: "mp3",
    audioBitrate: "192",
    videoQuality: "720",
    embedMetadata: true,
    embedThumbnail: true,

    jobs: [],
    prevJobStatuses: new Map(),
    autoDownloadedIds: new Set(),
    expandedJobIds: new Set(),
    pollTimer: null,
    estimateTimer: null,
    isInspecting: false,

    customPresets: [],
    history: [],
    prefs: {
      autoFetch: false,
      autoDownload: false,
      soundChime: true,
      desktopNotify: false,
    },
  };

  const $ = (id) => document.getElementById(id);

  const el = {
    engineStatusDot: $("engine-status-dot"),
    engineStatusText: $("engine-status-text"),
    footerVersions: $("footer-versions"),
    ffmpegWarning: $("ffmpeg-warning"),
    openStatsBtn: $("open-stats-btn"),
    openHistoryBtn: $("open-history-btn"),
    openShortcutsBtn: $("open-shortcuts-btn"),
    openGuideBtn: $("open-guide-btn"),
    themeToggleBtn: $("theme-toggle-btn"),
    themeIconMoon: $("theme-icon-moon"),
    themeIconSun: $("theme-icon-sun"),
    jumpQueueBtn: $("jump-queue-btn"),
    queueCountChip: $("queue-count-chip"),

    tabSingleBtn: $("tab-single-btn"),
    tabBatchBtn: $("tab-batch-btn"),
    inspectForm: $("inspect-form"),
    urlInput: $("url-input"),
    pasteBtn: $("paste-url-btn"),
    clearUrlBtn: $("clear-url-btn"),
    inspectBtn: $("inspect-btn"),
    batchForm: $("batch-form"),
    batchUrlsInput: $("batch-urls-input"),
    batchCount: $("batch-count"),
    clearBatchBtn: $("clear-batch-btn"),
    inspectBatchBtn: $("inspect-batch-btn"),
    autoFetchCheckbox: $("auto-fetch-checkbox"),

    errorBanner: $("error-banner"),
    errorText: $("error-text"),
    errorCloseBtn: $("error-close-btn"),
    loadingSkeleton: $("loading-skeleton"),
    resultsSection: $("results-section"),

    sourceTypeLabel: $("source-type-label"),
    sourceMetaCount: $("source-meta-count"),
    sourceMetaDuration: $("source-meta-duration"),
    sourceLiveBadge: $("source-live-badge"),
    sourceTitle: $("source-title"),
    sourceUploader: $("source-uploader"),
    modeToggle: $("mode-toggle"),
    modePlaylistBtn: $("mode-playlist-btn"),
    modeVideoBtn: $("mode-video-btn"),
    shareLinkBtn: $("share-link-btn"),
    openDetailsBtn: $("open-details-btn"),
    openSubsBtn: $("open-subs-btn"),
    downloadThumbBtn: $("download-thumb-btn"),
    exportPlaylistSelect: $("export-playlist-select"),
    batchErrorsNote: $("batch-errors-note"),

    qualityLabel: $("quality-label"),
    qualitySelect: $("quality-select"),
    wavSpec: $("wav-spec"),
    presetSelect: $("preset-select"),
    savePresetBtn: $("save-preset-btn"),
    deletePresetBtn: $("delete-preset-btn"),
    estimateTotal: $("estimate-total"),
    estimateRate: $("estimate-rate"),

    embedMetaCheckbox: $("embed-metadata-checkbox"),
    embedThumbCheckbox: $("embed-thumb-checkbox"),
    autoDownloadCheckbox: $("auto-download-checkbox"),
    toggleAdvancedBtn: $("toggle-advanced-btn"),
    advActiveCount: $("adv-active-count"),
    advancedDrawer: $("advanced-drawer"),
    resetAdvancedBtn: $("reset-advanced-btn"),

    optSampleRate: $("opt-sample-rate"),
    optChannels: $("opt-channels"),
    optSpeed: $("opt-speed"),
    optFadeIn: $("opt-fade-in"),
    optFadeOut: $("opt-fade-out"),
    optNormalize: $("opt-normalize"),
    optVideoCodec: $("opt-video-codec"),
    optFpsCap: $("opt-fps-cap"),
    optTrimStart: $("opt-trim-start"),
    optTrimEnd: $("opt-trim-end"),
    optSplitChapters: $("opt-split-chapters"),
    optSubMode: $("opt-sub-mode"),
    optSubLang: $("opt-sub-lang"),
    sponsorblockChips: $("sponsorblock-chips"),
    optFilenameTemplate: $("opt-filename-template"),
    filenamePreview: $("filename-preview"),
    optZipName: $("opt-zip-name"),
    optZipCompression: $("opt-zip-compression"),
    optMetaArtist: $("opt-meta-artist"),
    optMetaAlbum: $("opt-meta-album"),
    optMetaYear: $("opt-meta-year"),
    optMetaGenre: $("opt-meta-genre"),
    optSoundChime: $("opt-sound-chime"),
    optDesktopNotify: $("opt-desktop-notify"),

    selectionToolbar: $("selection-toolbar"),
    selectAllCheckbox: $("select-all-checkbox"),
    invertSelectionBtn: $("invert-selection-btn"),
    selectionStat: $("selection-stat"),
    playlistTools: $("playlist-tools"),
    durationFilterSelect: $("duration-filter-select"),
    sortSelect: $("sort-select"),
    rangeInput: $("range-input"),
    applyRangeBtn: $("apply-range-btn"),
    filterInput: $("filter-input"),
    trackList: $("track-list"),
    emptyFilter: $("empty-filter"),
    resetFilterBtn: $("reset-filter-btn"),

    actionDock: $("action-dock"),
    dockCount: $("dock-count"),
    dockDetail: $("dock-detail"),
    dockClearBtn: $("dock-clear-btn"),
    startDownloadBtn: $("start-download-btn"),
    startDownloadLabel: $("start-download-label"),

    queueSection: $("queue-section"),
    queueFilterTabs: $("queue-filter-tabs"),
    clearFinishedBtn: $("clear-finished-btn"),
    jobList: $("job-list"),

    modalBackdrop: $("modal-backdrop"),
    modalTitle: $("modal-title"),
    modalBody: $("modal-body"),
    modalCloseBtn: $("modal-close-btn"),
    toast: $("toast"),
  };

  let toastTimer = null;

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore storage quota errors
    }
  }

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.toast.hidden = true; }, 2600);
  }

  function showError(msg) {
    el.errorText.textContent = msg;
    el.errorBanner.hidden = false;
  }

  function hideError() {
    el.errorBanner.hidden = true;
    el.errorText.textContent = "";
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatDuration(seconds) {
    if (!seconds || seconds <= 0) return "—";
    const total = Math.round(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "";
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
  }

  function formatCompactCount(num) {
    if (!num && num !== 0) return "";
    if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
    if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
    return String(num);
  }

  function isLikelyYouTubeUrl(str) {
    return /https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(str || "");
  }

  function triggerDownloadUrl(url, filename) {
    const a = document.createElement("a");
    a.href = url;
    if (filename) a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // Theme
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    el.themeIconMoon.toggleAttribute("hidden", theme === "dark");
    el.themeIconSun.toggleAttribute("hidden", theme !== "dark");
    localStorage.setItem(STORAGE_KEYS.theme, theme);
  }

  function toggleTheme() {
    const cur = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    applyTheme(cur === "dark" ? "light" : "dark");
  }

  // Chime (Web Audio API)
  function playCompletionChime() {
    if (!state.prefs.soundChime) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const now = ctx.currentTime;
      [523.25, 659.25].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + i * 0.11);
        gain.gain.setValueAtTime(0.001, now + i * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.07, now + i * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.11 + 0.32);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.11);
        osc.stop(now + i * 0.11 + 0.35);
      });
    } catch {
      // Audio blocked gracefully
    }
  }

  function sendDesktopNotification(title, body) {
    if (!state.prefs.desktopNotify || !("Notification" in window)) return;
    if (Notification.permission === "granted") {
      try {
        new Notification(title, { body });
      } catch {
        // Ignore notification errors
      }
    }
  }

  // Modal helpers
  function openModal(title, htmlContent) {
    el.modalTitle.textContent = title;
    el.modalBody.innerHTML = htmlContent;
    el.modalBackdrop.hidden = false;
    el.modalCloseBtn.focus();
  }

  function closeModal() {
    el.modalBackdrop.hidden = true;
    el.modalBody.innerHTML = "";
  }

  // History
  function pushHistory(entry) {
    state.history = [entry, ...state.history.filter((h) => h.url !== entry.url)].slice(0, 15);
    saveJson(STORAGE_KEYS.history, state.history);
  }

  function openHistoryModal() {
    if (state.history.length === 0) {
      openModal("Recent Lookups", `<p style="color:var(--ink-muted)">Your local lookup history is empty. Videos and playlists you inspect appear here for quick reload (stored only in your browser).</p>`);
      return;
    }
    openModal(
      "Recent Lookups",
      `
        <div class="history-list">
          ${state.history
            .map(
              (h, i) => `
            <div class="history-item">
              <div style="min-width:0">
                <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(h.title)}</div>
                <div class="mono" style="font-size:0.74rem;color:var(--ink-muted)">${escapeHtml(h.type)} · ${h.count} item${h.count === 1 ? "" : "s"}</div>
              </div>
              <button type="button" class="btn btn-secondary btn-xs" data-history-idx="${i}">Load</button>
            </div>`
            )
            .join("")}
        </div>
        <div style="display:flex;justify-content:flex-end">
          <button type="button" class="btn btn-ghost btn-xs" id="clear-history-btn">Clear history</button>
        </div>
      `
    );
    el.modalBody.querySelectorAll("[data-history-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = state.history[Number(btn.dataset.historyIdx)];
        if (!item) return;
        setInputMode("single");
        el.urlInput.value = item.url;
        syncUrlButtons();
        closeModal();
        inspectUrl(item.url, "auto");
      });
    });
    const clearBtn = document.getElementById("clear-history-btn");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        state.history = [];
        saveJson(STORAGE_KEYS.history, state.history);
        closeModal();
        showToast("History cleared");
      });
    }
  }

  function openShortcutsModal() {
    openModal(
      "Keyboard Shortcuts",
      `
        <div class="shortcut-list">
          <div class="shortcut-row"><span>Focus playlist search filter</span><kbd>/</kbd></div>
          <div class="shortcut-row"><span>Start download of selected videos</span><span><kbd>Ctrl</kbd> + <kbd>Enter</kbd></span></div>
          <div class="shortcut-row"><span>Select / deselect all visible videos</span><kbd>A</kbd></div>
          <div class="shortcut-row"><span>Invert selection</span><kbd>I</kbd></div>
          <div class="shortcut-row"><span>Select range of rows</span><span><kbd>Shift</kbd> + Click</span></div>
          <div class="shortcut-row"><span>Toggle light / dark theme</span><kbd>D</kbd></div>
          <div class="shortcut-row"><span>Open keyboard shortcuts</span><kbd>?</kbd></div>
          <div class="shortcut-row"><span>Close active dialog</span><kbd>Esc</kbd></div>
        </div>
      `
    );
  }

  function openGuideModal() {
    openModal(
      "Formats & Privacy Guide",
      `
        <div>
          <strong style="display:block;margin-bottom:4px">Audio Formats</strong>
          <p style="margin:0;color:var(--ink-soft)"><strong>MP3</strong> (universal), <strong>M4A</strong> (modern Apple/YouTube native efficiency), <strong>OPUS</strong> (best quality per MB), <strong>FLAC</strong> (compressed lossless), <strong>WAV</strong> (uncompressed studio PCM).</p>
        </div>
        <div>
          <strong style="display:block;margin-bottom:4px">Video Formats</strong>
          <p style="margin:0;color:var(--ink-soft)"><strong>MP4</strong> (best device compatibility, pair with H.264 codec), <strong>WEBM</strong> (smaller VP9/AV1 web streams), <strong>MKV</strong> (great for embedded subtitles &amp; high-res archives).</p>
        </div>
        <div>
          <strong style="display:block;margin-bottom:4px">Privacy at download.privacy360.online</strong>
          <ul style="margin:4px 0 0;padding-left:18px;color:var(--ink-soft)">
            <li>No login or account required.</li>
            <li>Each browser receives an anonymous <code>HttpOnly</code> session cookie so your queue and files are strictly isolated from other visitors.</li>
            <li>Temporary files are automatically deleted after 1 hour (or immediately when you click <em>Remove</em>).</li>
            <li>Lookup history and custom presets stay strictly in your own browser's <code>localStorage</code>.</li>
          </ul>
        </div>
      `
    );
  }

  async function openStatsModal() {
    openModal("Server Status & Health", `<p style="color:var(--ink-muted)">Loading metrics…</p>`);
    try {
      const res = await fetch("/api/stats");
      const s = await res.json();
      openModal(
        "Server Status & Health",
        `
          <div class="stat-grid">
            <div class="stat-tile"><span>yt-dlp Version</span><strong>${escapeHtml(s.yt_dlp_version)}</strong></div>
            <div class="stat-tile"><span>ffmpeg</span><strong>${s.ffmpeg_available ? escapeHtml(s.ffmpeg_version || "Ready") : "Missing"}</strong></div>
            <div class="stat-tile"><span>Queue Capacity</span><strong>${s.active_jobs} / ${s.max_active_jobs}</strong></div>
            <div class="stat-tile"><span>Your Session Jobs</span><strong>${s.session_jobs} (${s.session_completed_items} done)</strong></div>
            <div class="stat-tile"><span>Disk Free</span><strong>${formatBytes(s.disk_free_bytes)}</strong></div>
            <div class="stat-tile"><span>Temp Storage Used</span><strong>${formatBytes(s.downloads_bytes)}</strong></div>
          </div>
          <p style="margin:0;font-size:0.8rem;color:var(--ink-muted)">Finished jobs and temporary media files auto-expire after <strong>${s.job_ttl_minutes} minutes</strong>.</p>
        `
      );
    } catch {
      openModal("Server Status & Health", `<p style="color:var(--danger)">Could not reach the server stats endpoint.</p>`);
    }
  }

  function openDetailsModal() {
    const item = state.inspected && state.inspected.items[0];
    if (!item) return;
    const stats = [];
    if (item.view_count != null) stats.push(`${formatCompactCount(item.view_count)} views`);
    if (item.like_count != null) stats.push(`${formatCompactCount(item.like_count)} likes`);
    if (item.upload_date && item.upload_date.length === 8) {
      stats.push(`${item.upload_date.slice(0, 4)}-${item.upload_date.slice(4, 6)}-${item.upload_date.slice(6, 8)}`);
    }
    if (item.available_heights && item.available_heights.length) {
      stats.push(`Streams: ${item.available_heights.map((h) => `${h}p`).join(", ")}`);
    }
    const tagsHtml =
      item.tags && item.tags.length
        ? `<div style="display:flex;flex-wrap:wrap;gap:5px">${item.tags.map((t) => `<span class="job-opt-tag">#${escapeHtml(t)}</span>`).join("")}</div>`
        : "";
    const chaptersHtml =
      item.chapters && item.chapters.length
        ? `<div>
            <strong style="display:block;margin-bottom:6px">Chapters (click to set Trim range)</strong>
            <div class="chapter-list">
              ${item.chapters
                .map(
                  (c, idx) => `
                <button type="button" class="chapter-item" data-ch-idx="${idx}" style="font-family:inherit;color:inherit;width:100%;text-align:left">
                  <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(c.title)}</span>
                  <span class="mono" style="font-size:0.75rem;color:var(--accent);flex-shrink:0">${escapeHtml(c.start_text)} – ${escapeHtml(c.end_text)}</span>
                </button>`
                )
                .join("")}
            </div>
          </div>`
        : `<p style="margin:0;color:var(--ink-muted);font-size:0.82rem">No chapters embedded in this video.</p>`;

    openModal(
      item.title,
      `
        <div class="detail-stats mono">${stats.map((s) => `<span>${escapeHtml(s)}</span>`).join(" · ")}</div>
        ${item.description ? `<div class="detail-desc">${escapeHtml(item.description)}</div>` : ""}
        ${tagsHtml}
        ${chaptersHtml}
      `
    );

    el.modalBody.querySelectorAll("[data-ch-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = item.chapters[Number(btn.dataset.chIdx)];
        if (!ch) return;
        el.optTrimStart.value = ch.start_text;
        el.optTrimEnd.value = ch.end_text;
        el.advancedDrawer.hidden = false;
        el.toggleAdvancedBtn.setAttribute("aria-expanded", "true");
        updateAdvancedBadge();
        closeModal();
        showToast(`Trim set to ${ch.start_text} – ${ch.end_text}`);
      });
    });
  }

  function openTranscriptModal() {
    const item = state.inspected && state.inspected.items[0];
    if (!item) return;
    const langs = item.subtitles && item.subtitles.length
      ? item.subtitles
      : [
          { code: "en", name: "English", is_auto: false },
          { code: "hi", name: "Hindi", is_auto: false },
          { code: "es", name: "Spanish", is_auto: false },
        ];
    openModal(
      "Download Transcript / Subtitles",
      `
        <p style="margin:0;color:var(--ink-soft)">Grab captions directly without downloading the video or audio stream.</p>
        <div class="field-pair">
          <label class="field">
            <span>Language</span>
            <select id="sub-modal-lang" class="select-compact">
              ${langs.map((l) => `<option value="${escapeHtml(l.code)}">${escapeHtml(l.name)}${l.is_auto ? " (auto)" : ""}</option>`).join("")}
            </select>
          </label>
          <label class="field">
            <span>Format</span>
            <select id="sub-modal-fmt" class="select-compact">
              <option value="srt">.srt (SubRip subtitles)</option>
              <option value="vtt">.vtt (WebVTT subtitles)</option>
              <option value="txt">.txt (Clean readable transcript)</option>
            </select>
          </label>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button type="button" class="btn btn-primary btn-sm" id="sub-modal-dl-btn">Download captions</button>
        </div>
      `
    );
    const btn = document.getElementById("sub-modal-dl-btn");
    btn.addEventListener("click", async () => {
      const lang = document.getElementById("sub-modal-lang").value;
      const fmt = document.getElementById("sub-modal-fmt").value;
      btn.disabled = true;
      btn.textContent = "Extracting…";
      try {
        const res = await fetch("/api/subtitles", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: item.url, lang, format: fmt, auto_ok: true }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || "Could not extract subtitles.");
        }
        const blob = await res.blob();
        const cd = res.headers.get("Content-Disposition") || "";
        const match = cd.match(/filename="([^"]+)"/);
        const dlUrl = URL.createObjectURL(blob);
        triggerDownloadUrl(dlUrl, match ? match[1] : `transcript.${fmt}`);
        setTimeout(() => URL.revokeObjectURL(dlUrl), 3000);
        closeModal();
        showToast(`Saved ${fmt.toUpperCase()} captions`);
      } catch (err) {
        showError(err.message);
        closeModal();
      }
    });
  }

  // Presets
  function getAllPresets() {
    return [...BUILTIN_PRESETS, ...state.customPresets];
  }

  function renderPresetOptions() {
    const curVal = el.presetSelect.value;
    const builtins = BUILTIN_PRESETS.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("");
    const customs = state.customPresets.map((p) => `<option value="${p.id}">★ ${escapeHtml(p.name)}</option>`).join("");
    el.presetSelect.innerHTML =
      `<option value="">Custom settings</option>` +
      `<optgroup label="Built-in Presets">${builtins}</optgroup>` +
      (customs ? `<optgroup label="Saved Presets">${customs}</optgroup>` : "");
    if ([...el.presetSelect.options].some((o) => o.value === curVal)) el.presetSelect.value = curVal;
    const selectedCustom = state.customPresets.some((p) => p.id === el.presetSelect.value);
    el.deletePresetBtn.hidden = !selectedCustom;
  }

  function applyPreset(presetId) {
    const preset = getAllPresets().find((p) => p.id === presetId);
    el.deletePresetBtn.hidden = !preset || preset.builtin;
    if (!preset) return;
    const c = preset.config;
    if (c.format) state.format = c.format;
    if (c.audioBitrate) state.audioBitrate = c.audioBitrate;
    if (c.videoQuality) state.videoQuality = c.videoQuality;
    if (c.sampleRate) el.optSampleRate.value = c.sampleRate;
    if (c.channels) el.optChannels.value = c.channels;
    if (c.speed != null) el.optSpeed.value = String(c.speed);
    if (c.normalize != null) el.optNormalize.checked = Boolean(c.normalize);
    if (c.videoCodec) el.optVideoCodec.value = c.videoCodec;
    if (c.fpsCap) el.optFpsCap.value = c.fpsCap;
    if (c.subMode) el.optSubMode.value = c.subMode;
    updateFormatUI();
    updateAdvancedBadge();
    showToast(`Applied "${preset.name}"`);
  }

  function saveCustomPreset() {
    const name = window.prompt("Name for this preset:", `${state.format.toUpperCase()} Custom`);
    if (!name || !name.trim()) return;
    const id = `custom_${Date.now()}`;
    state.customPresets.push({
      id,
      name: name.trim().slice(0, 48),
      builtin: false,
      config: {
        format: state.format,
        audioBitrate: state.audioBitrate,
        videoQuality: state.videoQuality,
        sampleRate: el.optSampleRate.value,
        channels: el.optChannels.value,
        speed: Number(el.optSpeed.value),
        normalize: el.optNormalize.checked,
        videoCodec: el.optVideoCodec.value,
        fpsCap: el.optFpsCap.value,
        subMode: el.optSubMode.value,
      },
    });
    saveJson(STORAGE_KEYS.presets, state.customPresets);
    renderPresetOptions();
    el.presetSelect.value = id;
    el.deletePresetBtn.hidden = false;
    showToast(`Saved preset "${name.trim()}"`);
  }

  function setInputMode(mode) {
    state.inputMode = mode;
    const isBatch = mode === "batch";
    el.tabSingleBtn.classList.toggle("is-active", !isBatch);
    el.tabSingleBtn.setAttribute("aria-selected", String(!isBatch));
    el.tabBatchBtn.classList.toggle("is-active", isBatch);
    el.tabBatchBtn.setAttribute("aria-selected", String(isBatch));
    el.inspectForm.hidden = isBatch;
    el.batchForm.hidden = !isBatch;
  }

  function syncUrlButtons() {
    el.clearUrlBtn.hidden = el.urlInput.value.trim().length === 0;
  }

  function syncBatchCount() {
    const count = el.batchUrlsInput.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).length;
    el.batchCount.textContent = `${count} URL${count === 1 ? "" : "s"}${count > 20 ? " (max 20)" : ""}`;
  }

  function getSelectedSponsorBlock() {
    return [...el.sponsorblockChips.querySelectorAll("input:checked")].map((cb) => cb.value);
  }

  function collectProcessingOptions() {
    return {
      sample_rate: el.optSampleRate.value,
      channels: el.optChannels.value,
      video_codec: el.optVideoCodec.value,
      fps_cap: el.optFpsCap.value,
      normalize_audio: el.optNormalize.checked,
      speed: Number(el.optSpeed.value) || 1.0,
      fade_in: Math.max(0, Math.min(30, Number(el.optFadeIn.value) || 0)),
      fade_out: Math.max(0, Math.min(30, Number(el.optFadeOut.value) || 0)),
      trim_start: el.optTrimStart.value.trim() || null,
      trim_end: el.optTrimEnd.value.trim() || null,
      subtitle_mode: el.optSubMode.value,
      subtitle_lang: el.optSubLang.value,
      sponsorblock_categories: getSelectedSponsorBlock(),
      split_chapters: el.optSplitChapters.checked,
      filename_template: el.optFilenameTemplate.value,
      zip_compression: el.optZipCompression.value,
      metadata_overrides: {
        artist: el.optMetaArtist.value.trim() || null,
        album: el.optMetaAlbum.value.trim() || null,
        year: el.optMetaYear.value.trim() || null,
        genre: el.optMetaGenre.value.trim() || null,
      },
    };
  }

  function updateFilenamePreview() {
    const sample = (state.inspected && state.inspected.items[0]) || {
      index: 1,
      id: "dQw4w9WgXcQ",
      title: "Track Title",
      channel: "Channel Name",
      upload_date: "20261226",
    };
    const tpl = el.optFilenameTemplate.value;
    const idx = String(sample.index).padStart(2, "0");
    const out = tpl
      .replace("{index}", idx)
      .replace("{title}", sample.title.slice(0, 32))
      .replace("{channel}", (sample.channel || "Channel").slice(0, 20))
      .replace("{id}", sample.id)
      .replace("{upload_date}", sample.upload_date || "20261226");
    el.filenamePreview.textContent = `${out}.${state.format}`;
  }

  function updateAdvancedBadge() {
    let active = 0;
    if (el.optSampleRate.value !== "44100") active++;
    if (el.optChannels.value !== "stereo") active++;
    if (el.optSpeed.value !== "1") active++;
    if (Number(el.optFadeIn.value) > 0 || Number(el.optFadeOut.value) > 0) active++;
    if (el.optNormalize.checked) active++;
    if (el.optVideoCodec.value !== "auto") active++;
    if (el.optFpsCap.value !== "best") active++;
    if (el.optTrimStart.value.trim() || el.optTrimEnd.value.trim()) active++;
    if (el.optSplitChapters.checked) active++;
    if (el.optSubMode.value !== "off") active++;
    if (getSelectedSponsorBlock().length > 0) active++;
    if (el.optFilenameTemplate.value !== "{index} - {title}") active++;
    if (el.optZipName.value.trim() || el.optZipCompression.value !== "store") active++;
    if (el.optMetaArtist.value.trim() || el.optMetaAlbum.value.trim() || el.optMetaYear.value.trim() || el.optMetaGenre.value.trim()) active++;

    el.advActiveCount.textContent = String(active);
    el.advActiveCount.hidden = active === 0;
    updateFilenamePreview();
    scheduleEstimate();
  }

  function getFormatSummary() {
    const up = state.format.toUpperCase();
    if (state.format === "wav" || state.format === "flac") {
      return `${up} · Lossless${el.optChannels.value === "mono" ? " Mono" : ""}`;
    }
    if (BITRATE_FORMATS.has(state.format)) {
      return `${up} · ${state.audioBitrate} kbps${el.optChannels.value === "mono" ? " Mono" : ""}`;
    }
    return state.videoQuality === "best" ? `${up} · Best` : `${up} · ${state.videoQuality}p`;
  }

  function updateFormatUI() {
    document.querySelectorAll(".format-option[data-format]").forEach((btn) => {
      const active = btn.dataset.format === state.format;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-checked", String(active));
    });

    if (state.format === "wav" || state.format === "flac") {
      el.qualityLabel.textContent = "Audio profile";
      el.qualitySelect.hidden = true;
      el.wavSpec.hidden = false;
      el.wavSpec.querySelector("span").textContent =
        state.format === "flac" ? "FLAC · Lossless Compressed" : "WAV · Uncompressed PCM";
    } else if (BITRATE_FORMATS.has(state.format)) {
      el.qualityLabel.textContent = "Audio bitrate";
      el.qualitySelect.hidden = false;
      el.wavSpec.hidden = true;
      el.qualitySelect.innerHTML = QUALITY_OPTIONS.audio
        .map((o) => `<option value="${o.value}">${o.label}</option>`)
        .join("");
      el.qualitySelect.value = state.audioBitrate;
    } else {
      el.qualityLabel.textContent = "Video resolution";
      el.qualitySelect.hidden = false;
      el.wavSpec.hidden = true;
      el.qualitySelect.innerHTML = QUALITY_OPTIONS.video
        .map((o) => `<option value="${o.value}">${o.label}</option>`)
        .join("");
      el.qualitySelect.value = state.videoQuality;
    }

    updateFilenamePreview();
    updateSelectionSummary();
    scheduleEstimate();
  }

  function scheduleEstimate() {
    clearTimeout(state.estimateTimer);
    if (!state.inspected) {
      el.estimateTotal.textContent = "—";
      el.estimateRate.textContent = "";
      return;
    }
    state.estimateTimer = setTimeout(async () => {
      const durations = state.inspected.items
        .filter((i) => i.is_available && state.selectedIds.has(i.id))
        .map((i) => i.duration || 0);
      if (durations.length === 0) {
        el.estimateTotal.textContent = "—";
        el.estimateRate.textContent = "";
        return;
      }
      try {
        const res = await fetch("/api/estimate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            durations,
            format: state.format,
            audio_bitrate: state.audioBitrate,
            video_quality: state.videoQuality,
            channels: el.optChannels.value,
            sample_rate: el.optSampleRate.value,
            speed: Number(el.optSpeed.value) || 1.0,
          }),
        });
        if (!res.ok) return;
        const est = await res.json();
        el.estimateTotal.textContent = est.estimated_text;
        el.estimateRate.textContent = est.per_minute_text;
      } catch {
        // Silently skip transient estimate failure
      }
    }, 180);
  }

  function getFilteredItems() {
    if (!state.inspected) return [];
    const q = state.filterText.trim().toLowerCase();
    let list = state.inspected.items.filter((item) => {
      if (q) {
        const hit =
          item.title.toLowerCase().includes(q) ||
          (item.channel && item.channel.toLowerCase().includes(q)) ||
          String(item.index).includes(q);
        if (!hit) return false;
      }
      if (state.durationFilter !== "all" && item.duration != null) {
        if (state.durationFilter === "short" && item.duration >= 240) return false;
        if (state.durationFilter === "medium" && (item.duration < 240 || item.duration > 1200)) return false;
        if (state.durationFilter === "long" && item.duration <= 1200) return false;
      }
      return true;
    });

    list = [...list];
    switch (state.sortBy) {
      case "title-asc": list.sort((a, b) => a.title.localeCompare(b.title)); break;
      case "title-desc": list.sort((a, b) => b.title.localeCompare(a.title)); break;
      case "dur-asc": list.sort((a, b) => (a.duration ?? 1e9) - (b.duration ?? 1e9)); break;
      case "dur-desc": list.sort((a, b) => (b.duration ?? -1) - (a.duration ?? -1)); break;
      case "channel": list.sort((a, b) => (a.channel || "").localeCompare(b.channel || "")); break;
      default: list.sort((a, b) => a.index - b.index);
    }
    return list;
  }

  function updateSelectionSummary() {
    if (!state.inspected) {
      el.actionDock.hidden = true;
      return;
    }
    const available = state.inspected.items.filter((i) => i.is_available);
    const filteredAvail = getFilteredItems().filter((i) => i.is_available);
    const selected = available.filter((i) => state.selectedIds.has(i.id));
    const count = selected.length;
    const totalDur = selected.reduce((s, i) => s + (i.duration || 0), 0);

    const filtSel = filteredAvail.filter((i) => state.selectedIds.has(i.id)).length;
    el.selectAllCheckbox.disabled = filteredAvail.length === 0;
    el.selectAllCheckbox.checked = filteredAvail.length > 0 && filtSel === filteredAvail.length;
    el.selectAllCheckbox.indeterminate = filtSel > 0 && filtSel < filteredAvail.length;

    const durPart = totalDur > 0 ? ` · ${formatDuration(totalDur)}` : "";
    el.selectionStat.textContent = `${count} of ${available.length} selected${durPart}`;

    if (count > 0) {
      el.actionDock.hidden = false;
      el.dockCount.textContent = `${count} ${count === 1 ? "video" : "videos"} selected`;
      el.dockDetail.textContent = `${getFormatSummary()}${count > 1 ? " · ZIP bundle" : " · Direct file"}`;
      el.startDownloadLabel.textContent =
        count === 1 ? `Download ${state.format.toUpperCase()}` : `Download ${count} (${state.format.toUpperCase()})`;
    } else {
      el.actionDock.hidden = true;
    }
    scheduleEstimate();
  }

  function renderTrackList() {
    if (!state.inspected) return;
    const items = getFilteredItems();
    if (items.length === 0) {
      el.trackList.innerHTML = "";
      el.emptyFilter.hidden = false;
      updateSelectionSummary();
      return;
    }
    el.emptyFilter.hidden = true;
    const padWidth = Math.max(String(state.inspected.item_count).length, 2);
    const placeholder =
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 160 90'%3E%3Crect width='160' height='90' fill='%23ebe7de'/%3E%3Cpath d='M70 32l28 13-28 13z' fill='%23b5aea2'/%3E%3C/svg%3E";

    el.trackList.innerHTML = items
      .map((item, visIdx) => {
        const selected = state.selectedIds.has(item.id) && item.is_available;
        const idxText = String(item.index).padStart(padWidth, "0");
        const thumbSrc = item.thumbnail ? escapeHtml(item.thumbnail) : placeholder;
        return `
          <div class="track-row${selected ? " is-selected" : ""}${!item.is_available ? " is-unavailable" : ""}"
               role="listitem" data-id="${escapeHtml(item.id)}" data-vis="${visIdx}" data-available="${item.is_available}">
            <span class="track-index">${idxText}</span>
            <label class="check-inline" aria-label="Select ${escapeHtml(item.title)}">
              <input type="checkbox" class="track-checkbox-input" data-id="${escapeHtml(item.id)}"
                     ${selected ? "checked" : ""} ${!item.is_available ? "disabled" : ""} />
              <span class="check-box" aria-hidden="true"></span>
            </label>
            <div class="track-thumb">
              <img src="${thumbSrc}" alt="" loading="lazy" referrerpolicy="no-referrer" />
            </div>
            <div class="track-info">
              <div class="track-title">${escapeHtml(item.title)}</div>
              <div class="track-sub">
                <span>${escapeHtml(item.channel || state.inspected.uploader || "YouTube")}</span>
                ${!item.is_available ? `<span class="track-unavail-tag">Unavailable</span>` : ""}
              </div>
            </div>
            <span class="track-duration">${escapeHtml(item.duration_text)}</span>
          </div>
        `;
      })
      .join("");

    el.trackList.querySelectorAll(".track-thumb img").forEach((img) => {
      img.addEventListener("error", () => { img.src = placeholder; }, { once: true });
    });

    const handleToggle = (id, visIdx, shiftKey) => {
      if (shiftKey && state.lastClickedIndex !== null) {
        const lo = Math.min(state.lastClickedIndex, visIdx);
        const hi = Math.max(state.lastClickedIndex, visIdx);
        const targetState = !state.selectedIds.has(id);
        for (let k = lo; k <= hi; k++) {
          const it = items[k];
          if (it && it.is_available) {
            if (targetState) state.selectedIds.add(it.id);
            else state.selectedIds.delete(it.id);
          }
        }
        state.lastClickedIndex = visIdx;
        renderTrackList();
        return;
      }
      state.lastClickedIndex = visIdx;
      if (state.selectedIds.has(id)) state.selectedIds.delete(id);
      else state.selectedIds.add(id);
      const row = el.trackList.querySelector(`.track-row[data-id="${CSS.escape(id)}"]`);
      if (row) {
        const checked = state.selectedIds.has(id);
        row.classList.toggle("is-selected", checked);
        const cb = row.querySelector(".track-checkbox-input");
        if (cb) cb.checked = checked;
      }
      updateSelectionSummary();
    };

    el.trackList.querySelectorAll(".track-row").forEach((row) => {
      row.addEventListener("click", (ev) => {
        if (row.dataset.available !== "true") return;
        if (ev.target.closest("label.check-inline")) return;
        handleToggle(row.dataset.id, Number(row.dataset.vis), ev.shiftKey);
      });
    });

    el.trackList.querySelectorAll(".track-checkbox-input").forEach((input) => {
      input.addEventListener("change", (ev) => {
        const row = input.closest(".track-row");
        state.lastClickedIndex = row ? Number(row.dataset.vis) : null;
        if (input.checked) state.selectedIds.add(input.dataset.id);
        else state.selectedIds.delete(input.dataset.id);
        if (row) row.classList.toggle("is-selected", input.checked);
        updateSelectionSummary();
      });
    });

    updateSelectionSummary();
  }

  function renderInspectedSource(data) {
    state.inspected = data;
    state.filterText = "";
    state.durationFilter = "all";
    state.sortBy = "index";
    state.lastClickedIndex = null;
    el.filterInput.value = "";
    el.rangeInput.value = "";
    el.durationFilterSelect.value = "all";
    el.sortSelect.value = "index";
    state.selectedIds = new Set(data.items.filter((i) => i.is_available).map((i) => i.id));

    const isSingle = data.source_type === "video";
    const typeText = data.source_type === "batch" ? "Batch" : isSingle ? "Single video" : "Playlist";
    el.sourceTypeLabel.textContent = typeText;
    el.sourceMetaCount.textContent = `${data.item_count} ${data.item_count === 1 ? "video" : "videos"}`;
    el.sourceMetaDuration.textContent = data.total_duration_text || "—";
    el.sourceLiveBadge.hidden = !(isSingle && data.items[0] && data.items[0].is_live);
    el.sourceTitle.textContent = data.title;
    el.sourceUploader.textContent = data.uploader ? `by ${data.uploader}` : "";
    el.sourceUploader.hidden = !data.uploader;

    const showModeToggle = Boolean(data.has_playlist_context && data.video_id);
    el.modeToggle.hidden = !showModeToggle;
    el.modePlaylistBtn.classList.toggle("is-active", data.source_type === "playlist");
    el.modeVideoBtn.classList.toggle("is-active", isSingle);

    el.openDetailsBtn.hidden = !isSingle;
    el.openSubsBtn.hidden = !isSingle;
    el.downloadThumbBtn.hidden = !(isSingle && data.items[0] && data.items[0].id);

    if (data.errors && data.errors.length > 0) {
      el.batchErrorsNote.textContent = `Skipped ${data.errors.length} link(s): ${data.errors.slice(0, 2).join(" | ")}`;
      el.batchErrorsNote.hidden = false;
    } else {
      el.batchErrorsNote.hidden = true;
    }

    el.selectionToolbar.hidden = isSingle;
    el.playlistTools.hidden = isSingle;

    el.resultsSection.hidden = false;
    updateFilenamePreview();
    renderTrackList();
  }

  function applyRangeSelection() {
    if (!state.inspected) return;
    const raw = el.rangeInput.value.trim();
    if (!raw) return showToast("Enter a range such as 1-5, 8");
    const chosen = new Set();
    for (const part of raw.split(",").map((p) => p.trim()).filter(Boolean)) {
      const rm = part.match(/^(\d+)\s*-\s*(\d+)$/);
      const sm = part.match(/^(\d+)$/);
      if (rm) {
        let a = parseInt(rm[1], 10);
        let b = parseInt(rm[2], 10);
        if (a > b) [a, b] = [b, a];
        for (let n = a; n <= b; n++) chosen.add(n);
      } else if (sm) {
        chosen.add(parseInt(sm[1], 10));
      } else {
        return showToast(`Invalid range: "${part}"`);
      }
    }
    state.selectedIds.clear();
    let matched = 0;
    for (const it of state.inspected.items) {
      if (it.is_available && chosen.has(it.index)) {
        state.selectedIds.add(it.id);
        matched++;
      }
    }
    renderTrackList();
    showToast(`Selected ${matched} ${matched === 1 ? "video" : "videos"}`);
  }

  async function inspectUrl(url, mode = "auto") {
    const trimmed = (url || "").trim();
    if (!trimmed) {
      showError("Please paste a YouTube video or playlist URL.");
      return el.urlInput.focus();
    }
    hideError();
    state.currentUrl = trimmed;
    state.isInspecting = true;
    el.inspectBtn.disabled = true;
    el.inspectBtn.classList.add("is-loading");
    el.loadingSkeleton.hidden = false;
    el.resultsSection.hidden = true;
    el.actionDock.hidden = true;

    try {
      const res = await fetch("/api/inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: trimmed, mode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || "Unable to fetch metadata for that link.");
      renderInspectedSource(data);
      pushHistory({ url: data.webpage_url || trimmed, title: data.title, type: data.source_type, count: data.item_count });
    } catch (err) {
      showError(err.message || "Network error while fetching link.");
      state.inspected = null;
    } finally {
      state.isInspecting = false;
      el.inspectBtn.disabled = false;
      el.inspectBtn.classList.remove("is-loading");
      el.loadingSkeleton.hidden = true;
    }
  }

  async function inspectBatch() {
    const urls = el.batchUrlsInput.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (urls.length === 0) return showError("Paste at least one YouTube URL (one per line).");
    hideError();
    el.inspectBatchBtn.disabled = true;
    el.inspectBatchBtn.classList.add("is-loading");
    el.loadingSkeleton.hidden = false;
    el.resultsSection.hidden = true;
    el.actionDock.hidden = true;

    try {
      const res = await fetch("/api/inspect/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls: urls.slice(0, 20) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || "Could not fetch batch URLs.");
      renderInspectedSource(data);
      showToast(`Fetched ${data.item_count} video${data.item_count === 1 ? "" : "s"}`);
    } catch (err) {
      showError(err.message || "Batch inspect failed.");
    } finally {
      el.inspectBatchBtn.disabled = false;
      el.inspectBatchBtn.classList.remove("is-loading");
      el.loadingSkeleton.hidden = true;
    }
  }

  async function startDownload() {
    if (!state.inspected) return;
    const selectedItems = state.inspected.items.filter((i) => i.is_available && state.selectedIds.has(i.id));
    if (selectedItems.length === 0) return showToast("Select at least one video first.");

    hideError();
    el.startDownloadBtn.disabled = true;

    const customZipName = el.optZipName.value.trim();
    const payload = {
      items: selectedItems.map((i) => ({
        id: i.id, title: i.title, url: i.url, channel: i.channel, upload_date: i.upload_date,
      })),
      format: state.format,
      audio_bitrate: state.audioBitrate,
      video_quality: state.videoQuality,
      embed_metadata: state.embedMetadata,
      embed_thumbnail: state.embedThumbnail,
      bundle_name:
        customZipName ||
        (selectedItems.length === 1
          ? selectedItems[0].title
          : `${state.inspected.title} (${state.format.toUpperCase()})`),
      options: collectProcessingOptions(),
    };

    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const job = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(job.detail || "Could not start download job.");
      if (job.total_items > 1) state.expandedJobIds.add(job.job_id);
      state.prevJobStatuses.set(job.job_id, job.status);
      state.jobs = [job, ...state.jobs.filter((j) => j.job_id !== job.job_id)];
      renderJobs();
      ensurePolling();
      showToast(`Queued ${job.total_items} ${job.total_items === 1 ? "video" : "videos"}`);
      el.queueSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      showError(err.message || "Failed to queue download.");
    } finally {
      el.startDownloadBtn.disabled = false;
    }
  }

  function jobStatusLabel(s) {
    return ({
      queued: "Queued", running: "Downloading", packaging: "Creating ZIP",
      done: "Ready", partial: "Ready (partial)", cancelled: "Cancelled", failed: "Failed",
    })[s] || s;
  }

  function itemStatusText(item) {
    if (item.status === "queued") return "Queued";
    if (item.status === "downloading") {
      const bits = [`${Math.round(item.progress)}%`];
      if (item.speed) bits.push(item.speed);
      if (item.eta) bits.push(`ETA ${item.eta}`);
      return bits.join(" · ");
    }
    if (item.status === "converting") return "Converting…";
    if (item.status === "done") return formatBytes(item.file_size) || "Done";
    if (item.status === "cancelled") return "Cancelled";
    if (item.status === "failed") return "Failed";
    return item.status;
  }

  function renderJobs() {
    el.queueSection.hidden = state.jobs.length === 0;
    const activeCount = state.jobs.filter((j) => ACTIVE_STATUSES.has(j.status)).length;
    el.jumpQueueBtn.hidden = state.jobs.length === 0;
    el.queueCountChip.textContent = String(activeCount > 0 ? activeCount : state.jobs.length);
    el.clearFinishedBtn.hidden = !state.jobs.some((j) => !ACTIVE_STATUSES.has(j.status));

    const filtered = state.jobs.filter((j) => {
      if (state.queueFilter === "active") return ACTIVE_STATUSES.has(j.status);
      if (state.queueFilter === "ready") return j.status === "done" || j.status === "partial";
      if (state.queueFilter === "failed") return j.status === "failed" || j.status === "cancelled";
      return true;
    });

    if (filtered.length === 0) {
      el.jobList.innerHTML = `<div class="empty-filter">No jobs in this filter.</div>`;
      return;
    }

    el.jobList.innerHTML = filtered
      .map((job) => {
        const isActive = ACTIVE_STATUSES.has(job.status);
        const isReady = job.status === "done" || job.status === "partial";
        const hasRetryable = job.items.some((i) => i.status === "failed" || i.status === "cancelled");
        const badgeClass =
          job.status === "done" ? "is-done" :
          job.status === "partial" || job.status === "packaging" ? "is-partial" :
          job.status === "failed" ? "is-failed" : isActive ? "is-running" : "";
        const fillClass = isReady ? "is-done" : job.status === "failed" ? "is-failed" : "";
        const pct = Math.min(100, Math.max(0, job.overall_progress || 0));
        const expanded = state.expandedJobIds.has(job.job_id);
        const optTags = (job.options_summary || []).map((t) => `<span class="job-opt-tag">${escapeHtml(t)}</span>`).join("");

        return `
          <article class="job-card" data-job-id="${escapeHtml(job.job_id)}">
            <div class="job-main">
              <div class="job-top">
                <div class="job-title-wrap">
                  <div class="job-name">${escapeHtml(job.output_file_name || job.bundle_name)}</div>
                  <div class="job-meta">
                    <span class="job-badge ${badgeClass}">${escapeHtml(jobStatusLabel(job.status))}</span>
                    <span class="mono">${escapeHtml(job.quality_label)}</span>
                    <span class="mono">${job.completed_items}/${job.total_items} done${job.output_file_size ? ` · ${formatBytes(job.output_file_size)}` : ""}</span>
                    ${optTags}
                  </div>
                </div>
                <div class="job-actions">
                  ${isReady ? `<a class="btn btn-dark btn-sm" href="/api/jobs/${encodeURIComponent(job.job_id)}/download" download>${job.is_zip ? "Save ZIP" : `Save ${job.format.toUpperCase()}`}</a>` : ""}
                  ${hasRetryable && !isActive ? `<button type="button" class="btn btn-secondary btn-xs" data-action="retry" data-job-id="${escapeHtml(job.job_id)}">Retry failed</button>` : ""}
                  ${isActive ? `<button type="button" class="btn btn-secondary btn-sm" data-action="cancel" data-job-id="${escapeHtml(job.job_id)}">Cancel</button>` : ""}
                  ${!isActive ? `<select class="select-compact" data-export-job="${escapeHtml(job.job_id)}" aria-label="Export job report">
                    <option value="">Report…</option><option value="json">JSON</option><option value="csv">CSV</option><option value="m3u8">M3U8</option>
                  </select>` : ""}
                  ${!isActive ? `<button type="button" class="btn btn-ghost btn-xs" data-action="delete" data-job-id="${escapeHtml(job.job_id)}">Remove</button>` : ""}
                </div>
              </div>
              <div class="progress-track"><div class="progress-fill ${fillClass}" style="width:${pct}%"></div></div>
              ${job.error ? `<div class="job-error-msg">${escapeHtml(job.error)}</div>` : ""}
              <div class="job-foot">
                <button type="button" class="job-items-toggle" data-action="toggle" data-job-id="${escapeHtml(job.job_id)}">${expanded ? "Hide" : "Show"} track details (${job.total_items})</button>
                <span class="mono">${Math.round(pct)}%</span>
              </div>
            </div>
            ${expanded ? `<div class="job-items-list">${job.items.map((item, idx) => `
              <div class="job-item-row" title="${escapeHtml(item.error || item.title)}">
                <span class="job-item-title">${idx + 1}. ${escapeHtml(item.title)}</span>
                <span class="job-item-status ${item.status === "done" ? "is-done" : item.status === "failed" ? "is-failed" : ""}">${escapeHtml(itemStatusText(item))}</span>
                ${item.status === "done" && job.total_items > 1 ? `<a class="job-item-dl" href="/api/jobs/${encodeURIComponent(job.job_id)}/items/${idx}/download" download>Save</a>` : `<span></span>`}
              </div>`).join("")}</div>` : ""}
          </article>`;
      })
      .join("");

    el.jobList.querySelectorAll("button[data-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.jobId;
        const action = btn.dataset.action;
        if (action === "toggle") {
          if (state.expandedJobIds.has(id)) state.expandedJobIds.delete(id);
          else state.expandedJobIds.add(id);
          renderJobs();
        } else if (action === "cancel") {
          await fetch(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" });
          await refreshJobs();
          showToast("Download cancelled");
        } else if (action === "delete") {
          await fetch(`/api/jobs/${encodeURIComponent(id)}`, { method: "DELETE" });
          state.expandedJobIds.delete(id);
          await refreshJobs();
        } else if (action === "retry") {
          const res = await fetch(`/api/jobs/${encodeURIComponent(id)}/retry`, { method: "POST" });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) return showError(data.detail || "Could not retry failed items.");
          state.expandedJobIds.add(data.job_id);
          await refreshJobs();
          ensurePolling();
          showToast("Retrying failed items");
        }
      });
    });

    el.jobList.querySelectorAll("select[data-export-job]").forEach((sel) => {
      sel.addEventListener("change", () => {
        const fmt = sel.value;
        if (!fmt) return;
        triggerDownloadUrl(`/api/jobs/${encodeURIComponent(sel.dataset.exportJob)}/export?format=${encodeURIComponent(fmt)}`);
        sel.value = "";
      });
    });
  }

  async function refreshJobs() {
    try {
      const res = await fetch("/api/jobs");
      if (!res.ok) return;
      const latest = await res.json();
      for (const job of latest) {
        const prev = state.prevJobStatuses.get(job.job_id);
        const nowReady = job.status === "done" || job.status === "partial";
        if (prev && ACTIVE_STATUSES.has(prev) && nowReady) {
          playCompletionChime();
          sendDesktopNotification("Downloadbox — Ready", `${job.output_file_name || job.bundle_name} is ready to save.`);
          if (state.prefs.autoDownload && !state.autoDownloadedIds.has(job.job_id)) {
            state.autoDownloadedIds.add(job.job_id);
            triggerDownloadUrl(`/api/jobs/${encodeURIComponent(job.job_id)}/download`, job.output_file_name || "");
          }
        }
        state.prevJobStatuses.set(job.job_id, job.status);
      }
      state.jobs = latest;
      renderJobs();
      if (!state.jobs.some((j) => ACTIVE_STATUSES.has(j.status)) && state.pollTimer) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
      }
    } catch {
      // Transient polling error
    }
  }

  function ensurePolling() {
    if (!state.pollTimer) state.pollTimer = setInterval(refreshJobs, 1100);
  }

  async function checkHealth() {
    try {
      const res = await fetch("/api/health");
      if (res.status === 404) {
        el.engineStatusDot.className = "status-dot is-ready";
        el.engineStatusText.textContent = "Browser mode · Free";
        el.ffmpegWarning.hidden = true;
        el.footerVersions.textContent = "Client-side: ffmpeg.wasm + JSZip + yt-dlp builder";
        if (window.DownloadboxOffline && typeof window.DownloadboxOffline.activateServerlessMode === "function") {
          window.DownloadboxOffline.activateServerlessMode();
          const p = new URLSearchParams(window.location.search).get("url");
          if (p) window.DownloadboxOffline.setCommandUrl(p);
        }
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.ffmpeg_available) {
        el.engineStatusDot.className = "status-dot is-ready";
        el.engineStatusText.textContent = "Engine ready";
        el.ffmpegWarning.hidden = true;
      } else {
        el.engineStatusDot.className = "status-dot is-warn";
        el.engineStatusText.textContent = "ffmpeg missing";
        el.ffmpegWarning.hidden = false;
      }
      el.footerVersions.textContent = `yt-dlp ${data.yt_dlp_version}${data.ffmpeg_version ? ` · ffmpeg ${data.ffmpeg_version}` : ""}`;
    } catch {
      el.engineStatusDot.className = "status-dot is-warn";
      el.engineStatusText.textContent = "Offline";
    }
  }

  function resetAdvancedOptions() {
    el.optSampleRate.value = "44100";
    el.optChannels.value = "stereo";
    el.optSpeed.value = "1";
    el.optFadeIn.value = "0";
    el.optFadeOut.value = "0";
    el.optNormalize.checked = false;
    el.optVideoCodec.value = "auto";
    el.optFpsCap.value = "best";
    el.optTrimStart.value = "";
    el.optTrimEnd.value = "";
    el.optSplitChapters.checked = false;
    el.optSubMode.value = "off";
    el.optSubLang.value = "en";
    el.sponsorblockChips.querySelectorAll("input").forEach((cb) => { cb.checked = false; });
    el.optFilenameTemplate.value = "{index} - {title}";
    el.optZipName.value = "";
    el.optZipCompression.value = "store";
    el.optMetaArtist.value = "";
    el.optMetaAlbum.value = "";
    el.optMetaYear.value = "";
    el.optMetaGenre.value = "";
    el.presetSelect.value = "";
    el.deletePresetBtn.hidden = true;
    updateAdvancedBadge();
    showToast("Advanced options reset");
  }

  // Event wiring
  el.tabSingleBtn.addEventListener("click", () => setInputMode("single"));
  el.tabBatchBtn.addEventListener("click", () => setInputMode("batch"));
  el.inspectForm.addEventListener("submit", (e) => { e.preventDefault(); inspectUrl(el.urlInput.value, "auto"); });
  el.batchForm.addEventListener("submit", (e) => { e.preventDefault(); inspectBatch(); });
  el.urlInput.addEventListener("input", syncUrlButtons);
  el.urlInput.addEventListener("paste", () => {
    setTimeout(() => {
      syncUrlButtons();
      if (state.prefs.autoFetch && isLikelyYouTubeUrl(el.urlInput.value.trim())) {
        inspectUrl(el.urlInput.value, "auto");
      }
    }, 50);
  });
  el.batchUrlsInput.addEventListener("input", syncBatchCount);
  el.clearBatchBtn.addEventListener("click", () => { el.batchUrlsInput.value = ""; syncBatchCount(); });
  el.clearUrlBtn.addEventListener("click", () => { el.urlInput.value = ""; syncUrlButtons(); hideError(); el.urlInput.focus(); });
  el.pasteBtn.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        el.urlInput.value = text.trim();
        syncUrlButtons();
        if (state.prefs.autoFetch && isLikelyYouTubeUrl(el.urlInput.value)) inspectUrl(el.urlInput.value, "auto");
      }
    } catch {
      showToast("Use Ctrl/Cmd+V to paste");
    }
  });

  // Drag & drop URLs
  [el.inspectForm, el.batchForm].forEach((form) => {
    form.addEventListener("dragover", (e) => { e.preventDefault(); form.classList.add("is-dragover"); });
    form.addEventListener("dragleave", () => form.classList.remove("is-dragover"));
    form.addEventListener("drop", (e) => {
      e.preventDefault();
      form.classList.remove("is-dragover");
      const text = (e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain") || "").trim();
      if (!text) return;
      if (form === el.batchForm) {
        el.batchUrlsInput.value = (el.batchUrlsInput.value ? el.batchUrlsInput.value + "\n" : "") + text;
        syncBatchCount();
      } else {
        el.urlInput.value = text;
        syncUrlButtons();
        if (isLikelyYouTubeUrl(text)) inspectUrl(text, "auto");
      }
    });
  });

  el.errorCloseBtn.addEventListener("click", hideError);
  el.modePlaylistBtn.addEventListener("click", () => state.currentUrl && inspectUrl(state.currentUrl, "playlist"));
  el.modeVideoBtn.addEventListener("click", () => state.currentUrl && inspectUrl(state.currentUrl, "video"));

  el.shareLinkBtn.addEventListener("click", async () => {
    if (!state.inspected) return;
    const shareUrl = `${window.location.origin}/?url=${encodeURIComponent(state.inspected.webpage_url)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast("Shareable link copied");
    } catch {
      window.prompt("Copy this link:", shareUrl);
    }
  });

  el.openDetailsBtn.addEventListener("click", openDetailsModal);
  el.openSubsBtn.addEventListener("click", openTranscriptModal);
  el.downloadThumbBtn.addEventListener("click", () => {
    const vid = state.inspected && state.inspected.items[0] && state.inspected.items[0].id;
    if (vid) triggerDownloadUrl(`/api/thumbnail?video_id=${encodeURIComponent(vid)}&quality=max`);
  });

  el.exportPlaylistSelect.addEventListener("change", async () => {
    const fmt = el.exportPlaylistSelect.value;
    if (!fmt || !state.inspected) return;
    el.exportPlaylistSelect.value = "";
    const res = await fetch("/api/export/playlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: state.inspected.title, format: fmt, items: state.inspected.items }),
    });
    if (!res.ok) return showToast("Export failed");
    const blob = await res.blob();
    const cd = res.headers.get("Content-Disposition") || "";
    const match = cd.match(/filename="([^"]+)"/);
    const url = URL.createObjectURL(blob);
    triggerDownloadUrl(url, match ? match[1] : `playlist.${fmt}`);
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    showToast(`Exported ${fmt.toUpperCase()}`);
  });

  document.querySelectorAll(".format-option[data-format]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.format = btn.dataset.format;
      el.presetSelect.value = "";
      el.deletePresetBtn.hidden = true;
      updateFormatUI();
    });
  });

  el.qualitySelect.addEventListener("change", () => {
    if (BITRATE_FORMATS.has(state.format)) state.audioBitrate = el.qualitySelect.value;
    else state.videoQuality = el.qualitySelect.value;
    updateSelectionSummary();
  });

  el.presetSelect.addEventListener("change", () => applyPreset(el.presetSelect.value));
  el.savePresetBtn.addEventListener("click", saveCustomPreset);
  el.deletePresetBtn.addEventListener("click", () => {
    const id = el.presetSelect.value;
    state.customPresets = state.customPresets.filter((p) => p.id !== id);
    saveJson(STORAGE_KEYS.presets, state.customPresets);
    renderPresetOptions();
    showToast("Preset deleted");
  });

  el.embedMetaCheckbox.addEventListener("change", () => { state.embedMetadata = el.embedMetaCheckbox.checked; });
  el.embedThumbCheckbox.addEventListener("change", () => { state.embedThumbnail = el.embedThumbCheckbox.checked; });
  el.autoFetchCheckbox.addEventListener("change", () => { state.prefs.autoFetch = el.autoFetchCheckbox.checked; saveJson(STORAGE_KEYS.prefs, state.prefs); });
  el.autoDownloadCheckbox.addEventListener("change", () => { state.prefs.autoDownload = el.autoDownloadCheckbox.checked; saveJson(STORAGE_KEYS.prefs, state.prefs); });
  el.optSoundChime.addEventListener("change", () => { state.prefs.soundChime = el.optSoundChime.checked; saveJson(STORAGE_KEYS.prefs, state.prefs); });
  el.optDesktopNotify.addEventListener("change", async () => {
    if (el.optDesktopNotify.checked && "Notification" in window && Notification.permission === "default") {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") el.optDesktopNotify.checked = false;
    }
    state.prefs.desktopNotify = el.optDesktopNotify.checked;
    saveJson(STORAGE_KEYS.prefs, state.prefs);
  });

  el.toggleAdvancedBtn.addEventListener("click", () => {
    const open = el.advancedDrawer.hidden;
    el.advancedDrawer.hidden = !open;
    el.toggleAdvancedBtn.setAttribute("aria-expanded", String(open));
  });
  el.resetAdvancedBtn.addEventListener("click", resetAdvancedOptions);

  [
    el.optSampleRate, el.optChannels, el.optSpeed, el.optFadeIn, el.optFadeOut,
    el.optNormalize, el.optVideoCodec, el.optFpsCap, el.optTrimStart, el.optTrimEnd,
    el.optSplitChapters, el.optSubMode, el.optSubLang, el.optFilenameTemplate,
    el.optZipName, el.optZipCompression, el.optMetaArtist, el.optMetaAlbum,
    el.optMetaYear, el.optMetaGenre,
  ].forEach((input) => {
    input.addEventListener("input", updateAdvancedBadge);
    input.addEventListener("change", updateAdvancedBadge);
  });
  el.sponsorblockChips.querySelectorAll("input").forEach((cb) => cb.addEventListener("change", updateAdvancedBadge));

  // Selection toolbar
  el.selectAllCheckbox.addEventListener("change", () => {
    if (!state.inspected) return;
    const filtered = getFilteredItems().filter((i) => i.is_available);
    if (el.selectAllCheckbox.checked) filtered.forEach((i) => state.selectedIds.add(i.id));
    else filtered.forEach((i) => state.selectedIds.delete(i.id));
    renderTrackList();
  });
  el.invertSelectionBtn.addEventListener("click", () => {
    if (!state.inspected) return;
    state.inspected.items.filter((i) => i.is_available).forEach((i) => {
      if (state.selectedIds.has(i.id)) state.selectedIds.delete(i.id);
      else state.selectedIds.add(i.id);
    });
    renderTrackList();
  });
  el.durationFilterSelect.addEventListener("change", () => { state.durationFilter = el.durationFilterSelect.value; renderTrackList(); });
  el.sortSelect.addEventListener("change", () => { state.sortBy = el.sortSelect.value; renderTrackList(); });
  el.filterInput.addEventListener("input", () => { state.filterText = el.filterInput.value; renderTrackList(); });
  el.resetFilterBtn.addEventListener("click", () => {
    state.filterText = ""; state.durationFilter = "all"; state.sortBy = "index";
    el.filterInput.value = ""; el.durationFilterSelect.value = "all"; el.sortSelect.value = "index";
    renderTrackList();
  });
  el.applyRangeBtn.addEventListener("click", applyRangeSelection);
  el.rangeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); applyRangeSelection(); } });
  el.dockClearBtn.addEventListener("click", () => { state.selectedIds.clear(); renderTrackList(); });
  el.startDownloadBtn.addEventListener("click", startDownload);

  // Queue filter tabs
  el.queueFilterTabs.querySelectorAll(".qtab").forEach((tab) => {
    tab.addEventListener("click", () => {
      state.queueFilter = tab.dataset.filter;
      el.queueFilterTabs.querySelectorAll(".qtab").forEach((t) => t.classList.toggle("is-active", t === tab));
      renderJobs();
    });
  });
  el.jumpQueueBtn.addEventListener("click", () => el.queueSection.scrollIntoView({ behavior: "smooth", block: "start" }));
  el.clearFinishedBtn.addEventListener("click", async () => {
    const fin = state.jobs.filter((j) => !ACTIVE_STATUSES.has(j.status));
    await Promise.all(fin.map((j) => fetch(`/api/jobs/${encodeURIComponent(j.job_id)}`, { method: "DELETE" })));
    await refreshJobs();
  });

  // Modals & header buttons
  el.openStatsBtn.addEventListener("click", openStatsModal);
  el.openHistoryBtn.addEventListener("click", openHistoryModal);
  el.openShortcutsBtn.addEventListener("click", openShortcutsModal);
  el.openGuideBtn.addEventListener("click", openGuideModal);
  el.themeToggleBtn.addEventListener("click", toggleTheme);
  el.modalCloseBtn.addEventListener("click", closeModal);
  el.modalBackdrop.addEventListener("click", (e) => { if (e.target === el.modalBackdrop) closeModal(); });

  // Global keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    const inField = ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName);
    if (e.key === "Escape" && !el.modalBackdrop.hidden) return closeModal();
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && state.inspected && state.selectedIds.size > 0) {
      e.preventDefault();
      return startDownload();
    }
    if (inField) return;
    if (e.key === "/" && !el.resultsSection.hidden && !el.playlistTools.hidden) {
      e.preventDefault(); el.filterInput.focus();
    } else if (e.key === "?") {
      e.preventDefault(); openShortcutsModal();
    } else if (e.key.toLowerCase() === "d") {
      toggleTheme();
    } else if (e.key.toLowerCase() === "a" && state.inspected && !el.selectionToolbar.hidden) {
      e.preventDefault();
      el.selectAllCheckbox.checked = !el.selectAllCheckbox.checked;
      el.selectAllCheckbox.dispatchEvent(new Event("change"));
    } else if (e.key.toLowerCase() === "i" && state.inspected && !el.selectionToolbar.hidden) {
      e.preventDefault(); el.invertSelectionBtn.click();
    }
  });

  // Init state from storage
  const savedTheme = localStorage.getItem(STORAGE_KEYS.theme);
  const sysDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(savedTheme || (sysDark ? "dark" : "light"));

  state.history = loadJson(STORAGE_KEYS.history, []);
  state.customPresets = loadJson(STORAGE_KEYS.presets, []);
  state.prefs = { ...state.prefs, ...loadJson(STORAGE_KEYS.prefs, {}) };
  el.autoFetchCheckbox.checked = state.prefs.autoFetch;
  el.autoDownloadCheckbox.checked = state.prefs.autoDownload;
  el.optSoundChime.checked = state.prefs.soundChime;
  el.optDesktopNotify.checked = state.prefs.desktopNotify;

  renderPresetOptions();
  updateFormatUI();
  updateAdvancedBadge();
  syncUrlButtons();
  checkHealth();
  refreshJobs().then(() => { if (state.jobs.some((j) => ACTIVE_STATUSES.has(j.status))) ensurePolling(); });

  // Deep link support (?url=...)
  const params = new URLSearchParams(window.location.search);
  const sharedUrl = params.get("url");
  if (sharedUrl && isLikelyYouTubeUrl(sharedUrl)) {
    el.urlInput.value = sharedUrl;
    syncUrlButtons();
    inspectUrl(sharedUrl, "auto");
  }

  // Register PWA service worker
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
})();
