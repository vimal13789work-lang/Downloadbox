(() => {
  "use strict";

  const QUALITY_OPTIONS = {
    mp3: [
      { value: "320", label: "320 kbps · High" },
      { value: "192", label: "192 kbps · Standard" },
      { value: "128", label: "128 kbps · Compact" },
    ],
    mp4: [
      { value: "best", label: "Best available" },
      { value: "1080", label: "1080p · Full HD" },
      { value: "720", label: "720p · HD" },
      { value: "480", label: "480p · SD" },
      { value: "360", label: "360p · Compact" },
    ],
  };

  const ACTIVE_STATUSES = new Set(["queued", "running", "packaging"]);

  const state = {
    currentUrl: "",
    inspected: null, // InspectResponse
    selectedIds: new Set(),
    filterText: "",
    format: "mp3",
    audioBitrate: "192",
    videoQuality: "720",
    embedMetadata: true,
    jobs: [],
    expandedJobIds: new Set(),
    pollTimer: null,
    isInspecting: false,
  };

  const $ = (id) => document.getElementById(id);

  const el = {
    engineStatusDot: $("engine-status-dot"),
    engineStatusText: $("engine-status-text"),
    footerVersions: $("footer-versions"),
    ffmpegWarning: $("ffmpeg-warning"),
    jumpQueueBtn: $("jump-queue-btn"),
    queueCountChip: $("queue-count-chip"),

    inspectForm: $("inspect-form"),
    urlInput: $("url-input"),
    pasteBtn: $("paste-url-btn"),
    clearUrlBtn: $("clear-url-btn"),
    inspectBtn: $("inspect-btn"),

    errorBanner: $("error-banner"),
    errorText: $("error-text"),
    errorCloseBtn: $("error-close-btn"),

    loadingSkeleton: $("loading-skeleton"),
    resultsSection: $("results-section"),

    sourceTypeLabel: $("source-type-label"),
    sourceMetaCount: $("source-meta-count"),
    sourceMetaDuration: $("source-meta-duration"),
    sourceTitle: $("source-title"),
    sourceUploader: $("source-uploader"),
    modeToggle: $("mode-toggle"),
    modePlaylistBtn: $("mode-playlist-btn"),
    modeVideoBtn: $("mode-video-btn"),

    formatSelector: $("format-selector"),
    qualityLabel: $("quality-label"),
    qualitySelect: $("quality-select"),
    wavSpec: $("wav-spec"),
    embedMetaCheckbox: $("embed-metadata-checkbox"),
    embedMetaLabel: $("embed-metadata-label"),

    selectionToolbar: $("selection-toolbar"),
    selectAllCheckbox: $("select-all-checkbox"),
    selectionStat: $("selection-stat"),
    playlistTools: $("playlist-tools"),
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
    jobList: $("job-list"),
    clearFinishedBtn: $("clear-finished-btn"),

    toast: $("toast"),
  };

  let toastTimer = null;

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 2600);
  }

  function showError(message) {
    el.errorText.textContent = message;
    el.errorBanner.hidden = false;
  }

  function hideError() {
    el.errorBanner.hidden = true;
    el.errorText.textContent = "";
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
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 ** 3)).toFixed(2)} GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 ** 2)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getFormatSummary() {
    if (state.format === "mp3") return `MP3 · ${state.audioBitrate} kbps`;
    if (state.format === "wav") return "WAV · PCM Lossless";
    return state.videoQuality === "best" ? "MP4 · Best available" : `MP4 · ${state.videoQuality}p`;
  }

  function getFilteredItems() {
    if (!state.inspected) return [];
    const q = state.filterText.trim().toLowerCase();
    if (!q) return state.inspected.items;
    return state.inspected.items.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.channel && item.channel.toLowerCase().includes(q)) ||
        String(item.index).includes(q)
    );
  }

  function syncUrlButtons() {
    const hasText = el.urlInput.value.trim().length > 0;
    el.clearUrlBtn.hidden = !hasText;
  }

  function updateFormatUI() {
    const buttons = el.formatSelector.querySelectorAll(".format-option");
    buttons.forEach((btn) => {
      const active = btn.dataset.format === state.format;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-checked", String(active));
    });

    if (state.format === "wav") {
      el.qualityLabel.textContent = "Audio profile";
      el.qualitySelect.hidden = true;
      el.wavSpec.hidden = false;
      el.embedMetaLabel.textContent = "Embed track metadata";
    } else if (state.format === "mp3") {
      el.qualityLabel.textContent = "Audio bitrate";
      el.qualitySelect.hidden = false;
      el.wavSpec.hidden = true;
      el.qualitySelect.innerHTML = QUALITY_OPTIONS.mp3
        .map((o) => `<option value="${o.value}">${o.label}</option>`)
        .join("");
      el.qualitySelect.value = state.audioBitrate;
      el.embedMetaLabel.textContent = "Embed metadata & cover";
    } else {
      el.qualityLabel.textContent = "Video resolution";
      el.qualitySelect.hidden = false;
      el.wavSpec.hidden = true;
      el.qualitySelect.innerHTML = QUALITY_OPTIONS.mp4
        .map((o) => `<option value="${o.value}">${o.label}</option>`)
        .join("");
      el.qualitySelect.value = state.videoQuality;
      el.embedMetaLabel.textContent = "Embed video metadata";
    }

    updateSelectionSummary();
  }

  function updateSelectionSummary() {
    if (!state.inspected) {
      el.actionDock.hidden = true;
      return;
    }

    const availableItems = state.inspected.items.filter((i) => i.is_available);
    const filteredAvailable = getFilteredItems().filter((i) => i.is_available);
    const selectedItems = availableItems.filter((i) => state.selectedIds.has(i.id));
    const selectedCount = selectedItems.length;
    const totalDuration = selectedItems.reduce((sum, item) => sum + (item.duration || 0), 0);

    // Master checkbox state reflects currently filtered available items
    const filteredSelectedCount = filteredAvailable.filter((i) => state.selectedIds.has(i.id)).length;
    if (filteredAvailable.length === 0) {
      el.selectAllCheckbox.checked = false;
      el.selectAllCheckbox.indeterminate = false;
      el.selectAllCheckbox.disabled = true;
    } else {
      el.selectAllCheckbox.disabled = false;
      el.selectAllCheckbox.checked = filteredSelectedCount === filteredAvailable.length;
      el.selectAllCheckbox.indeterminate =
        filteredSelectedCount > 0 && filteredSelectedCount < filteredAvailable.length;
    }

    const durPart = totalDuration > 0 ? ` · ${formatDuration(totalDuration)}` : "";
    el.selectionStat.textContent = `${selectedCount} of ${availableItems.length} selected${durPart}`;

    if (selectedCount > 0) {
      el.actionDock.hidden = false;
      const noun = selectedCount === 1 ? "video" : "videos";
      el.dockCount.textContent = `${selectedCount} ${noun} selected`;
      const bundleHint = selectedCount > 1 ? " · ZIP bundle" : " · Direct file";
      el.dockDetail.textContent = `${getFormatSummary()}${bundleHint}`;
      el.startDownloadLabel.textContent =
        selectedCount === 1
          ? `Download ${state.format.toUpperCase()}`
          : `Download ${selectedCount} (${state.format.toUpperCase()})`;
    } else {
      el.actionDock.hidden = true;
    }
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
    const padWidth = String(state.inspected.item_count).length;

    const thumbPlaceholder =
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 160 90'%3E%3Crect width='160' height='90' fill='%23ebe7de'/%3E%3Cpath d='M70 32l28 13-28 13z' fill='%23b5aea2'/%3E%3C/svg%3E";

    el.trackList.innerHTML = items
      .map((item) => {
        const selected = state.selectedIds.has(item.id) && item.is_available;
        const idxText = String(item.index).padStart(Math.max(padWidth, 2), "0");
        const thumbSrc = item.thumbnail ? escapeHtml(item.thumbnail) : thumbPlaceholder;
        const rowClass = `track-row${selected ? " is-selected" : ""}${!item.is_available ? " is-unavailable" : ""}`;
        const unavailBadge = !item.is_available
          ? `<span class="track-unavail-tag">Unavailable</span>`
          : "";
        return `
          <div class="${rowClass}" role="listitem" data-id="${escapeHtml(item.id)}" data-available="${item.is_available}">
            <span class="track-index">${idxText}</span>
            <label class="check-inline" aria-label="Select ${escapeHtml(item.title)}">
              <input
                type="checkbox"
                class="track-checkbox-input"
                data-id="${escapeHtml(item.id)}"
                ${selected ? "checked" : ""}
                ${!item.is_available ? "disabled" : ""}
              />
              <span class="check-box" aria-hidden="true"></span>
            </label>
            <div class="track-thumb">
              <img src="${thumbSrc}" alt="" loading="lazy" referrerpolicy="no-referrer" />
            </div>
            <div class="track-info">
              <div class="track-title">${escapeHtml(item.title)}</div>
              <div class="track-sub">
                <span>${escapeHtml(item.channel || state.inspected.uploader || "YouTube")}</span>
                ${unavailBadge}
              </div>
            </div>
            <span class="track-duration">${escapeHtml(item.duration_text)}</span>
          </div>
        `;
      })
      .join("");

    // Bind row clicks and fallback broken thumbnails
    el.trackList.querySelectorAll(".track-thumb img").forEach((img) => {
      img.addEventListener(
        "error",
        () => {
          img.src = thumbPlaceholder;
        },
        { once: true }
      );
    });

    el.trackList.querySelectorAll(".track-row").forEach((row) => {
      row.addEventListener("click", (ev) => {
        if (row.dataset.available !== "true") return;
        const id = row.dataset.id;
        // Let native checkbox change handle itself when label/input clicked
        if (ev.target.closest("label.check-inline")) return;
        toggleItemSelection(id);
      });
    });

    el.trackList.querySelectorAll(".track-checkbox-input").forEach((input) => {
      input.addEventListener("change", () => {
        const id = input.dataset.id;
        if (input.checked) state.selectedIds.add(id);
        else state.selectedIds.delete(id);
        const row = input.closest(".track-row");
        if (row) row.classList.toggle("is-selected", input.checked);
        updateSelectionSummary();
      });
    });

    updateSelectionSummary();
  }

  function toggleItemSelection(id) {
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
  }

  function renderInspectedSource(data) {
    state.inspected = data;
    state.filterText = "";
    el.filterInput.value = "";
    el.rangeInput.value = "";
    state.selectedIds = new Set(data.items.filter((i) => i.is_available).map((i) => i.id));

    const isPlaylist = data.source_type === "playlist";
    el.sourceTypeLabel.textContent = isPlaylist ? "Playlist" : "Single video";
    el.sourceMetaCount.textContent = `${data.item_count} ${data.item_count === 1 ? "video" : "videos"}`;
    el.sourceMetaDuration.textContent = data.total_duration_text || "—";
    el.sourceTitle.textContent = data.title;
    el.sourceUploader.textContent = data.uploader ? `by ${data.uploader}` : "";
    el.sourceUploader.hidden = !data.uploader;

    if (data.has_playlist_context && data.video_id) {
      el.modeToggle.hidden = false;
      el.modePlaylistBtn.classList.toggle("is-active", isPlaylist);
      el.modeVideoBtn.classList.toggle("is-active", !isPlaylist);
    } else {
      el.modeToggle.hidden = true;
    }

    el.playlistTools.hidden = !isPlaylist;
    el.selectionToolbar.hidden = !isPlaylist;

    el.resultsSection.hidden = false;
    renderTrackList();
  }

  function applyRangeSelection() {
    if (!state.inspected) return;
    const raw = el.rangeInput.value.trim();
    if (!raw) {
      showToast("Enter a range such as 1-5, 8");
      return;
    }
    const chosen = new Set();
    const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      const rangeMatch = part.match(/^(\d+)\s*-\s*(\d+)$/);
      const singleMatch = part.match(/^(\d+)$/);
      if (rangeMatch) {
        let start = parseInt(rangeMatch[1], 10);
        let end = parseInt(rangeMatch[2], 10);
        if (start > end) [start, end] = [end, start];
        for (let n = start; n <= end; n++) chosen.add(n);
      } else if (singleMatch) {
        chosen.add(parseInt(singleMatch[1], 10));
      } else {
        showToast(`Invalid range token: "${part}"`);
        return;
      }
    }

    state.selectedIds.clear();
    let matched = 0;
    for (const item of state.inspected.items) {
      if (item.is_available && chosen.has(item.index)) {
        state.selectedIds.add(item.id);
        matched++;
      }
    }
    renderTrackList();
    showToast(matched > 0 ? `Selected ${matched} ${matched === 1 ? "video" : "videos"}` : "No available videos in that range");
  }

  async function inspectUrl(url, mode = "auto") {
    const trimmed = (url || "").trim();
    if (!trimmed) {
      showError("Please paste a YouTube video or playlist URL.");
      el.urlInput.focus();
      return;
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
      if (!res.ok) {
        throw new Error(data.detail || "Unable to fetch metadata for that link.");
      }
      renderInspectedSource(data);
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

  async function startDownload() {
    if (!state.inspected) return;
    const selectedItems = state.inspected.items.filter(
      (item) => item.is_available && state.selectedIds.has(item.id)
    );
    if (selectedItems.length === 0) {
      showToast("Select at least one video first.");
      return;
    }

    hideError();
    el.startDownloadBtn.disabled = true;

    const payload = {
      items: selectedItems.map((i) => ({ id: i.id, title: i.title, url: i.url })),
      format: state.format,
      audio_bitrate: state.audioBitrate,
      video_quality: state.videoQuality,
      embed_metadata: state.embedMetadata,
      bundle_name:
        selectedItems.length === 1
          ? selectedItems[0].title
          : `${state.inspected.title} (${state.format.toUpperCase()})`,
    };

    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const job = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(job.detail || "Could not start download job.");
      }
      if (job.total_items > 1) {
        state.expandedJobIds.add(job.job_id);
      }
      state.jobs = [job, ...state.jobs.filter((j) => j.job_id !== job.job_id)];
      renderJobs();
      ensurePolling();
      showToast(`Queued ${job.total_items} ${job.total_items === 1 ? "video" : "videos"} (${state.format.toUpperCase()})`);
      el.queueSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      showError(err.message || "Failed to queue download.");
    } finally {
      el.startDownloadBtn.disabled = false;
    }
  }

  function jobStatusLabel(status) {
    switch (status) {
      case "queued": return "Queued";
      case "running": return "Downloading";
      case "packaging": return "Creating ZIP";
      case "done": return "Ready";
      case "partial": return "Ready (partial)";
      case "cancelled": return "Cancelled";
      case "failed": return "Failed";
      default: return status;
    }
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
    if (item.status === "failed") return item.error ? `Failed` : "Failed";
    return item.status;
  }

  function renderJobs() {
    const jobs = state.jobs;
    el.queueSection.hidden = jobs.length === 0;

    const activeCount = jobs.filter((j) => ACTIVE_STATUSES.has(j.status)).length;
    el.jumpQueueBtn.hidden = jobs.length === 0;
    el.queueCountChip.textContent = String(activeCount > 0 ? activeCount : jobs.length);

    const hasFinished = jobs.some((j) => !ACTIVE_STATUSES.has(j.status));
    el.clearFinishedBtn.hidden = !hasFinished;

    el.jobList.innerHTML = jobs
      .map((job) => {
        const isActive = ACTIVE_STATUSES.has(job.status);
        const isReady = job.status === "done" || job.status === "partial";
        const badgeClass =
          job.status === "done"
            ? "is-done"
            : job.status === "partial" || job.status === "packaging"
              ? "is-partial"
              : job.status === "failed"
                ? "is-failed"
                : isActive
                  ? "is-running"
                  : "";
        const fillClass =
          isReady ? "is-done" : job.status === "failed" ? "is-failed" : "";
        const sizeText = job.output_file_size ? ` · ${formatBytes(job.output_file_size)}` : "";
        const expanded = state.expandedJobIds.has(job.job_id);
        const pct = Math.min(100, Math.max(0, job.overall_progress || 0));

        const primaryAction = isReady
          ? `<a class="btn btn-dark btn-sm" href="/api/jobs/${encodeURIComponent(job.job_id)}/download" download>
               ${job.is_zip ? "Save ZIP" : `Save ${job.format.toUpperCase()}`}
             </a>`
          : isActive
            ? `<button type="button" class="btn btn-secondary btn-sm" data-action="cancel" data-job-id="${escapeHtml(job.job_id)}">Cancel</button>`
            : "";

        const removeAction = !isActive
          ? `<button type="button" class="btn btn-ghost btn-xs" data-action="delete" data-job-id="${escapeHtml(job.job_id)}" aria-label="Remove job">Remove</button>`
          : "";

        const itemsHtml =
          expanded && job.items.length > 0
            ? `<div class="job-items-list">
                ${job.items
                  .map(
                    (item, idx) => `
                  <div class="job-item-row" title="${escapeHtml(item.error || item.title)}">
                    <span class="job-item-title">${idx + 1}. ${escapeHtml(item.title)}</span>
                    <span class="job-item-status ${item.status === "done" ? "is-done" : item.status === "failed" ? "is-failed" : ""}">
                      ${escapeHtml(itemStatusText(item))}
                    </span>
                    ${
                      item.status === "done" && job.total_items > 1
                        ? `<a class="job-item-dl" href="/api/jobs/${encodeURIComponent(job.job_id)}/items/${idx}/download" download>Save</a>`
                        : `<span></span>`
                    }
                  </div>
                `
                  )
                  .join("")}
               </div>`
            : "";

        const errorLine = job.error
          ? `<div class="job-error-msg">${escapeHtml(job.error)}</div>`
          : job.failed_items > 0 && isReady
            ? `<div class="job-error-msg">${job.failed_items} unavailable ${job.failed_items === 1 ? "video was" : "videos were"} skipped.</div>`
            : "";

        return `
          <article class="job-card" data-job-id="${escapeHtml(job.job_id)}">
            <div class="job-main">
              <div class="job-top">
                <div class="job-title-wrap">
                  <div class="job-name">${escapeHtml(job.output_file_name || job.bundle_name)}</div>
                  <div class="job-meta">
                    <span class="job-badge ${badgeClass}">${escapeHtml(jobStatusLabel(job.status))}</span>
                    <span class="mono">${escapeHtml(job.quality_label)}</span>
                    <span class="mono">${job.completed_items}/${job.total_items} done${sizeText}</span>
                  </div>
                </div>
                <div class="job-actions">
                  ${primaryAction}
                  ${removeAction}
                </div>
              </div>
              <div class="progress-track" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100">
                <div class="progress-fill ${fillClass}" style="width: ${pct}%"></div>
              </div>
              ${errorLine}
              <div class="job-foot">
                <button type="button" class="job-items-toggle" data-action="toggle" data-job-id="${escapeHtml(job.job_id)}">
                  ${expanded ? "Hide" : "Show"} track details (${job.total_items})
                </button>
                <span class="mono">${Math.round(pct)}%</span>
              </div>
            </div>
            ${itemsHtml}
          </article>
        `;
      })
      .join("");

    el.jobList.querySelectorAll("button[data-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const jobId = btn.dataset.jobId;
        const action = btn.dataset.action;
        if (action === "toggle") {
          if (state.expandedJobIds.has(jobId)) state.expandedJobIds.delete(jobId);
          else state.expandedJobIds.add(jobId);
          renderJobs();
        } else if (action === "cancel") {
          await fetch(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });
          await refreshJobs();
          showToast("Download cancelled");
        } else if (action === "delete") {
          await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });
          state.expandedJobIds.delete(jobId);
          await refreshJobs();
        }
      });
    });
  }

  async function refreshJobs() {
    try {
      const res = await fetch("/api/jobs");
      if (!res.ok) return;
      state.jobs = await res.json();
      renderJobs();
      const hasActive = state.jobs.some((j) => ACTIVE_STATUSES.has(j.status));
      if (!hasActive && state.pollTimer) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
      }
    } catch {
      // Transient polling failures are ignored cleanly
    }
  }

  function ensurePolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(refreshJobs, 1100);
  }

  async function checkHealth() {
    try {
      const res = await fetch("/api/health");
      if (!res.ok) throw new Error("Health check failed");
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
      const ffVer = data.ffmpeg_version ? ` · ffmpeg ${data.ffmpeg_version}` : "";
      el.footerVersions.textContent = `yt-dlp ${data.yt_dlp_version}${ffVer}`;
    } catch {
      el.engineStatusDot.className = "status-dot is-warn";
      el.engineStatusText.textContent = "Server offline";
    }
  }

  // Event Bindings
  el.inspectForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    inspectUrl(el.urlInput.value, "auto");
  });

  el.urlInput.addEventListener("input", syncUrlButtons);

  el.clearUrlBtn.addEventListener("click", () => {
    el.urlInput.value = "";
    syncUrlButtons();
    hideError();
    el.urlInput.focus();
  });

  el.pasteBtn.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        el.urlInput.value = text.trim();
        syncUrlButtons();
        el.urlInput.focus();
        showToast("Link pasted");
      }
    } catch {
      showToast("Clipboard access denied — paste with Ctrl/Cmd+V");
    }
  });

  el.errorCloseBtn.addEventListener("click", hideError);

  el.modePlaylistBtn.addEventListener("click", () => {
    if (state.currentUrl) inspectUrl(state.currentUrl, "playlist");
  });

  el.modeVideoBtn.addEventListener("click", () => {
    if (state.currentUrl) inspectUrl(state.currentUrl, "video");
  });

  el.formatSelector.querySelectorAll(".format-option").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.format = btn.dataset.format;
      updateFormatUI();
    });
  });

  el.qualitySelect.addEventListener("change", () => {
    if (state.format === "mp3") state.audioBitrate = el.qualitySelect.value;
    else if (state.format === "mp4") state.videoQuality = el.qualitySelect.value;
    updateSelectionSummary();
  });

  el.embedMetaCheckbox.addEventListener("change", () => {
    state.embedMetadata = el.embedMetaCheckbox.checked;
  });

  el.selectAllCheckbox.addEventListener("change", () => {
    if (!state.inspected) return;
    const filteredAvailable = getFilteredItems().filter((i) => i.is_available);
    if (el.selectAllCheckbox.checked) {
      filteredAvailable.forEach((i) => state.selectedIds.add(i.id));
    } else {
      filteredAvailable.forEach((i) => state.selectedIds.delete(i.id));
    }
    renderTrackList();
  });

  el.filterInput.addEventListener("input", () => {
    state.filterText = el.filterInput.value;
    renderTrackList();
  });

  el.resetFilterBtn.addEventListener("click", () => {
    state.filterText = "";
    el.filterInput.value = "";
    renderTrackList();
  });

  el.applyRangeBtn.addEventListener("click", applyRangeSelection);
  el.rangeInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      applyRangeSelection();
    }
  });

  el.dockClearBtn.addEventListener("click", () => {
    state.selectedIds.clear();
    renderTrackList();
  });

  el.startDownloadBtn.addEventListener("click", startDownload);

  el.jumpQueueBtn.addEventListener("click", () => {
    el.queueSection.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  el.clearFinishedBtn.addEventListener("click", async () => {
    const finished = state.jobs.filter((j) => !ACTIVE_STATUSES.has(j.status));
    await Promise.all(
      finished.map((j) => fetch(`/api/jobs/${encodeURIComponent(j.job_id)}`, { method: "DELETE" }))
    );
    await refreshJobs();
  });

  // Keyboard shortcut: "/" focuses filter when playlist is visible
  document.addEventListener("keydown", (ev) => {
    if (
      ev.key === "/" &&
      !el.resultsSection.hidden &&
      !el.playlistTools.hidden &&
      document.activeElement.tagName !== "INPUT" &&
      document.activeElement.tagName !== "SELECT" &&
      document.activeElement.tagName !== "TEXTAREA"
    ) {
      ev.preventDefault();
      el.filterInput.focus();
    }
  });

  // Init
  updateFormatUI();
  syncUrlButtons();
  checkHealth();
  refreshJobs().then(() => {
    if (state.jobs.some((j) => ACTIVE_STATUSES.has(j.status))) {
      ensurePolling();
    }
  });
})();
