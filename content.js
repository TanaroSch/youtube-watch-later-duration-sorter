(() => {
if (globalThis.__WL_SORTER_CONTENT_LOADED__) {
  return;
}
globalThis.__WL_SORTER_CONTENT_LOADED__ = true;

// YouTube Watch Later Sorter - menu based persistent reorder.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Focus videos: marked per row, stored as one chrome.storage.sync item per
// video ("wlFocus:<videoId>" -> marked-at timestamp) to stay under the
// per-item quota. They are kept at the bottom instead of being sorted.
const FOCUS_KEY_PREFIX = "wlFocus:";
const focusVideoIds = new Set();

const focusLoaded = (async () => {
  try {
    const items = await chrome.storage.sync.get(null);
    for (const key of Object.keys(items)) {
      if (key.startsWith(FOCUS_KEY_PREFIX)) focusVideoIds.add(key.slice(FOCUS_KEY_PREFIX.length));
    }
  } catch (error) {
    console.warn("[WL Sorter] Focus marks unavailable:", error);
  }
})();

const ACTION_LABELS = {
  top: [
    "move to top",
    "move to the top",
    "an den anfang verschieben",
    "an den playlistanfang verschieben",
    "an erste stelle verschieben",
    "nach ganz oben verschieben",
    "ganz nach oben",
    "nach oben verschieben"
  ],
  bottom: [
    "move to bottom",
    "move to the bottom",
    "ans ende verschieben",
    "an das ende verschieben",
    "an letzte stelle verschieben",
    "nach ganz unten verschieben",
    "ganz nach unten",
    "nach unten verschieben"
  ],
  remove: [
    "remove from watch later",
    "remove from playlist",
    "aus später ansehen entfernen",
    "von später ansehen entfernen",
    "aus playlist entfernen",
    "aus der playlist entfernen"
  ]
};

function normalizeText(value) {
  return (value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeLabel(value) {
  return normalizeText((value || "").replace(/[„“”"'‚‘’]/g, ""));
}

function parseDuration(timeStr) {
  if (!timeStr) return 0;
  if (timeStr.toUpperCase().includes("SHORT")) return 60;

  const parts = timeStr.replace(/\s+/g, "").split(":").map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

const AGE_UNITS_MS = {
  second: 1000,
  minute: 60 * 1000,
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
  year: 365 * 24 * 60 * 60 * 1000
};

const GERMAN_AGE_UNITS = {
  sekunde: "second",
  minute: "minute",
  stunde: "hour",
  tag: "day",
  woche: "week",
  monat: "month",
  jahr: "year"
};

const COMPACT_AGE_UNITS = {
  s: "second",
  sek: "second",
  m: "minute",
  min: "minute",
  h: "hour",
  std: "hour",
  d: "day",
  t: "day",
  w: "week",
  wo: "week",
  mo: "month",
  mon: "month",
  y: "year",
  j: "year"
};

// Parses YouTube's relative upload date ("3 days ago", "vor 3 Tagen") into an
// age in milliseconds. Returns null when no upload date is recognizable.
function parseUploadAge(text) {
  const value = normalizeText(text);

  const english = value.match(/\b(\d+|an?)\s+(second|minute|hour|day|week|month|year)s?\s+ago\b/);
  if (english) {
    const amount = /^\d+$/.test(english[1]) ? Number(english[1]) : 1;
    return amount * AGE_UNITS_MS[english[2]];
  }

  const german = value.match(/\bvor\s+(\d+|einer|einem|eine)\s+(sekunde|minute|stunde|tag|woche|monat|jahr)\w*/);
  if (german) {
    const amount = /^\d+$/.test(german[1]) ? Number(german[1]) : 1;
    return amount * AGE_UNITS_MS[GERMAN_AGE_UNITS[german[2]]];
  }

  // Compact labels YouTube uses since autumn 2026: "2w ago", "3d ago", "1mo ago".
  const englishShort = value.match(/\b(\d+)\s?(s|min|m|h|d|w|mo|y)\s+ago\b/);
  if (englishShort) {
    return Number(englishShort[1]) * AGE_UNITS_MS[COMPACT_AGE_UNITS[englishShort[2]]];
  }

  // German counterpart, assumed shape: "vor 2 Wo.", "vor 3 T.", "vor 5 Std.".
  const germanShort = value.match(/\bvor\s+(\d+)\s?(sek|min|std|t|wo|mon|j)\b/);
  if (germanShort) {
    return Number(germanShort[1]) * AGE_UNITS_MS[COMPACT_AGE_UNITS[germanShort[2]]];
  }

  return null;
}

function extractUploadAgeText(item) {
  const candidates = [
    ...Array.from(item.querySelectorAll("#video-info span, #metadata-line span")).map((el) => el.textContent),
    item.querySelector("#video-info")?.textContent,
    item.querySelector("#metadata")?.textContent
  ];

  for (const text of candidates) {
    if (parseUploadAge(text) !== null) return normalizeText(text);
  }
  return "";
}

function sendRuntimeMessage(payload) {
  try {
    const result = chrome.runtime.sendMessage(payload);
    if (result && typeof result.catch === "function") {
      result.catch(() => {});
    }
  } catch {
    // Popup may be closed when operating from the on-page bar.
  }
}

function sendStatus(message, completed = false) {
  sendRuntimeMessage({
    action: "UPDATE_STATUS",
    message,
    completed
  });
  console.log(`[WL Sorter] ${message}`);
}

function sendPlan(plan, sortType) {
  sendRuntimeMessage({
    action: "UPDATE_PLAN",
    sortType,
    plan: summarizePlan(plan)
  });
}

function sendSelection() {
  sendRuntimeMessage({
    action: "UPDATE_SELECTION",
    count: selectedVideoIds.size,
    busy: isBusy,
    operation: activeOperation
  });
}

function summarizePlan(plan) {
  return {
    totalVideos: plan.totalVideos,
    backboneSize: plan.maxLen,
    movesRequired: plan.movesRequired,
    topMoves: plan.topMoves,
    bottomMoves: plan.bottomMoves,
    zeroDurationCount: plan.zeroDurationCount,
    recentCount: plan.recentCount,
    unknownDateCount: plan.unknownDateCount,
    focusCount: plan.focusCount,
    moreToLoad: Boolean(playlistContinuation())
  };
}

function getVideoIdFromHref(href) {
  if (!href) return null;
  try {
    return new URLSearchParams(new URL(href, window.location.href).search).get("v");
  } catch {
    return null;
  }
}

function getRowVideoId(row) {
  const titleEl = row?.querySelector("#video-title");
  return getVideoIdFromHref(titleEl?.getAttribute("href") || titleEl?.href);
}

function isWatchLaterPage() {
  return location.pathname === "/playlist" && new URLSearchParams(location.search).get("list") === "WL";
}

// Multi-select state for bulk removal from Watch Later (in-memory per tab).
const selectedVideoIds = new Set();
let lastSelectedVideoId = null;
let isBusy = false;
let activeOperation = null;
let cancelRequested = false;
let removeConfirmArmed = false;
let removeConfirmTimer = null;
let bulkNoticeText = "";
let bulkNoticeTimer = null;
let removeProgressText = "";

function disarmRemoveConfirm() {
  removeConfirmArmed = false;
  if (removeConfirmTimer) {
    clearTimeout(removeConfirmTimer);
    removeConfirmTimer = null;
  }
}

function showBulkNotice(message) {
  bulkNoticeText = message;
  if (bulkNoticeTimer) clearTimeout(bulkNoticeTimer);
  bulkNoticeTimer = setTimeout(() => {
    bulkNoticeTimer = null;
    bulkNoticeText = "";
    updateBulkBar();
  }, 3500);
  updateBulkBar();
}

function clearSelection() {
  if (isBusy) return;
  selectedVideoIds.clear();
  lastSelectedVideoId = null;
  disarmRemoveConfirm();
  decorateRows();
  sendSelection();
}

function applySelectionToggle(videoId, checked, shiftKey) {
  if (!videoId) return;

  if (shiftKey && lastSelectedVideoId) {
    const ids = getVideoRows().map(getRowVideoId).filter(Boolean);
    const fromIndex = ids.indexOf(lastSelectedVideoId);
    const toIndex = ids.indexOf(videoId);
    if (fromIndex !== -1 && toIndex !== -1) {
      const start = Math.min(fromIndex, toIndex);
      const end = Math.max(fromIndex, toIndex);
      for (let i = start; i <= end; i++) {
        if (checked) selectedVideoIds.add(ids[i]);
        else selectedVideoIds.delete(ids[i]);
      }
    } else if (checked) {
      selectedVideoIds.add(videoId);
    } else {
      selectedVideoIds.delete(videoId);
    }
  } else if (checked) {
    selectedVideoIds.add(videoId);
  } else {
    selectedVideoIds.delete(videoId);
  }

  lastSelectedVideoId = videoId;
  disarmRemoveConfirm();
  if (bulkNoticeTimer) {
    clearTimeout(bulkNoticeTimer);
    bulkNoticeTimer = null;
    bulkNoticeText = "";
  }
  decorateRows();
  sendSelection();
}

function handleCheckboxClick(event, checkbox) {
  event.stopPropagation();
  if (isBusy) {
    event.preventDefault();
    return;
  }
  applySelectionToggle(checkbox.dataset.videoId, checkbox.checked, event.shiftKey);
}

function handleSelectZoneClick(event, checkbox) {
  if (event.target === checkbox) return;
  event.preventDefault();
  event.stopPropagation();
  if (isBusy) return;
  const nextChecked = !checkbox.checked;
  checkbox.checked = nextChecked;
  applySelectionToggle(checkbox.dataset.videoId, nextChecked, event.shiftKey);
}

function ensureBulkBar() {
  let bar = document.getElementById("wl-sorter-bulk-bar");
  if (bar) return bar;

  bar = document.createElement("div");
  bar.id = "wl-sorter-bulk-bar";
  bar.className = "wl-sorter-bulk-bar";
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "Watch Later bulk actions");

  const info = document.createElement("span");
  info.className = "wl-sorter-bulk-info";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "wl-sorter-bulk-btn wl-sorter-bulk-clear";
  clearBtn.textContent = "Clear";
  clearBtn.addEventListener("click", clearSelection);

  const removeBtn = document.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = "wl-sorter-bulk-btn wl-sorter-bulk-remove";
  removeBtn.addEventListener("click", () => {
    if (isBusy || selectedVideoIds.size === 0) return;
    if (!removeConfirmArmed) {
      removeConfirmArmed = true;
      updateBulkBar();
      removeConfirmTimer = setTimeout(() => {
        removeConfirmArmed = false;
        removeConfirmTimer = null;
        updateBulkBar();
      }, 4000);
      return;
    }
    disarmRemoveConfirm();
    removeSelectedVideos();
  });

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "wl-sorter-bulk-btn wl-sorter-bulk-cancel";
  cancelBtn.textContent = "Cancel";
  cancelBtn.addEventListener("click", () => {
    if (activeOperation !== "remove") return;
    cancelRequested = true;
    updateBulkBar("Cancelling...");
  });

  bar.append(info, clearBtn, removeBtn, cancelBtn);
  document.body.appendChild(bar);
  return bar;
}

// Only write when the text differs: every textContent write is a DOM mutation
// that would wake our own MutationObserver and redraw the bar forever.
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function updateBulkBar(progressText = null) {
  if (progressText) removeProgressText = progressText;
  const existing = document.getElementById("wl-sorter-bulk-bar");
  const shouldShow =
    isWatchLaterPage() &&
    (selectedVideoIds.size > 0 || activeOperation === "remove" || Boolean(bulkNoticeText));

  if (!shouldShow) {
    if (existing) existing.hidden = true;
    return;
  }

  const bar = ensureBulkBar();
  bar.hidden = false;

  const info = bar.querySelector(".wl-sorter-bulk-info");
  const clearBtn = bar.querySelector(".wl-sorter-bulk-clear");
  const removeBtn = bar.querySelector(".wl-sorter-bulk-remove");
  const cancelBtn = bar.querySelector(".wl-sorter-bulk-cancel");

  const removing = activeOperation === "remove";
  const count = selectedVideoIds.size;

  if (removing) {
    setText(info, removeProgressText || `Removing ${count} selected...`);
  } else if (count > 0) {
    setText(info, `${count} selected`);
  } else {
    setText(info, bulkNoticeText);
  }

  clearBtn.hidden = removing || count === 0;
  clearBtn.disabled = isBusy;

  removeBtn.hidden = removing || count === 0;
  removeBtn.disabled = isBusy;
  setText(removeBtn, removeConfirmArmed
    ? `Confirm remove (${count})`
    : `Remove from Watch Later (${count})`);

  cancelBtn.hidden = !removing;
  cancelBtn.disabled = cancelRequested;
}

function isFocusVideo(video) {
  return focusVideoIds.has(video.videoId);
}

async function toggleFocus(videoId) {
  const key = FOCUS_KEY_PREFIX + videoId;
  try {
    if (focusVideoIds.has(videoId)) {
      await chrome.storage.sync.remove(key);
    } else {
      await chrome.storage.sync.set({ [key]: Date.now() });
    }
  } catch (error) {
    console.warn("[WL Sorter] Could not save focus mark:", error);
    alert(`WL Sorter: could not save focus mark. ${error.message}`);
  }
}

function injectFocusStyles() {
  if (document.getElementById("wl-sorter-focus-styles")) return;
  const style = document.createElement("style");
  style.id = "wl-sorter-focus-styles";
  style.textContent = `
    .wl-sorter-select-zone {
      align-self: stretch;
      flex: none;
      display: flex;
      align-items: center;
      justify-content: center;
      min-width: 56px;
      min-height: 64px;
      padding: 0 18px;
      margin: 0 2px;
      box-sizing: border-box;
      border-radius: 8px;
      cursor: pointer;
      user-select: none;
      -webkit-user-select: none;
      transition: background-color 0.12s ease;
    }
    ytd-playlist-video-renderer:hover .wl-sorter-select-zone,
    body.wl-sorter-has-selection .wl-sorter-select-zone {
      background: rgba(127, 127, 127, 0.08);
    }
    ytd-playlist-video-renderer .wl-sorter-select-zone:hover,
    body.wl-sorter-has-selection .wl-sorter-select-zone:hover {
      background: rgba(127, 127, 127, 0.2);
    }
    ytd-playlist-video-renderer.wl-sorter-selected .wl-sorter-select-zone {
      background: rgba(204, 0, 0, 0.12);
    }
    ytd-playlist-video-renderer.wl-sorter-selected .wl-sorter-select-zone:hover {
      background: rgba(204, 0, 0, 0.22);
    }
    ytd-playlist-video-renderer .wl-sorter-select-zone.wl-sorter-disabled,
    ytd-playlist-video-renderer .wl-sorter-select-zone.wl-sorter-disabled:hover {
      cursor: not-allowed;
      background: transparent;
    }
    .wl-sorter-select-cb {
      flex: none;
      width: 20px;
      height: 20px;
      margin: 0;
      cursor: pointer;
      accent-color: #cc0000;
      opacity: 0.35;
    }
    ytd-playlist-video-renderer:hover .wl-sorter-select-cb,
    body.wl-sorter-has-selection .wl-sorter-select-cb,
    .wl-sorter-select-cb:checked,
    .wl-sorter-select-cb:focus-visible { opacity: 1; }
    .wl-sorter-select-cb:disabled { cursor: not-allowed; opacity: 0.4; }
    .wl-sorter-focus-btn {
      align-self: center;
      flex: none;
      margin: 0 4px;
      padding: 4px 6px;
      background: none;
      border: none;
      border-radius: 50%;
      cursor: pointer;
      font-size: 16px;
      line-height: 1;
      opacity: 0.25;
      filter: grayscale(1);
    }
    ytd-playlist-video-renderer:hover .wl-sorter-focus-btn { opacity: 0.7; }
    .wl-sorter-focus-btn:hover { background: rgba(127, 127, 127, 0.2); }
    .wl-sorter-focus-btn[aria-pressed="true"] { opacity: 1; filter: none; }
    ytd-playlist-video-renderer.wl-sorter-focus { box-shadow: inset 3px 0 0 #c87533; }
    ytd-playlist-video-renderer.wl-sorter-selected {
      background: rgba(204, 0, 0, 0.12);
      box-shadow: inset 3px 0 0 #cc0000;
    }
    ytd-playlist-video-renderer.wl-sorter-focus.wl-sorter-selected {
      box-shadow: inset 3px 0 0 #cc0000, inset 6px 0 0 #c87533;
    }
    .wl-sorter-bulk-bar {
      position: fixed;
      right: 24px;
      bottom: 24px;
      z-index: 9999;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 14px;
      background: #212121;
      color: #fff;
      border: 1px solid #3f3f3f;
      border-radius: 10px;
      box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45);
      font-family: Roboto, Arial, sans-serif;
      font-size: 13px;
      max-width: calc(100vw - 48px);
    }
    .wl-sorter-bulk-bar[hidden] { display: none; }
    .wl-sorter-bulk-info {
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 320px;
    }
    .wl-sorter-bulk-btn {
      padding: 6px 12px;
      border: none;
      border-radius: 6px;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      color: #fff;
      white-space: nowrap;
    }
    .wl-sorter-bulk-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .wl-sorter-bulk-clear,
    .wl-sorter-bulk-cancel { background: #3a3a3a; }
    .wl-sorter-bulk-clear:hover:not(:disabled),
    .wl-sorter-bulk-cancel:hover:not(:disabled) { background: #525252; }
    .wl-sorter-bulk-remove { background: #cc0000; }
    .wl-sorter-bulk-remove:hover:not(:disabled) { background: #e60000; }
  `;
  document.head.appendChild(style);
}

// Adds a selection checkbox and pin toggle to every loaded Watch Later row.
// YouTube recycles row elements, so video ids and states are refreshed on every pass.
function decorateRows() {
  if (!isWatchLaterPage()) {
    if (selectedVideoIds.size > 0 && activeOperation !== "remove") {
      selectedVideoIds.clear();
      lastSelectedVideoId = null;
      disarmRemoveConfirm();
      sendSelection();
    }
    document.body?.classList.remove("wl-sorter-has-selection");
    updateBulkBar();
    return;
  }
  injectFocusStyles();

  for (const row of getVideoRows()) {
    const videoId = getRowVideoId(row);
    if (!videoId) continue;

    let button = row.querySelector(".wl-sorter-focus-btn");
    if (!button) {
      const menu = row.querySelector("#menu");
      if (!menu) continue;
      button = document.createElement("button");
      button.type = "button";
      button.className = "wl-sorter-focus-btn";
      button.textContent = "\u{1F4CC}";
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleFocus(button.dataset.videoId);
      });
      menu.before(button);
    }

    let zone = row.querySelector(".wl-sorter-select-zone");
    let checkbox = zone?.querySelector(".wl-sorter-select-cb") || null;
    if (!zone) {
      zone = document.createElement("div");
      zone.className = "wl-sorter-select-zone";
      zone.title = "Select for bulk removal (Shift+Click for range)";

      checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "wl-sorter-select-cb";
      checkbox.setAttribute("aria-label", "Select video for bulk removal");
      checkbox.title = "Select for bulk removal (Shift+Click for range)";
      checkbox.addEventListener("click", (event) => handleCheckboxClick(event, checkbox));

      zone.addEventListener("mousedown", (event) => {
        if (event.shiftKey) event.preventDefault();
      });
      zone.addEventListener("click", (event) => handleSelectZoneClick(event, checkbox));

      zone.append(checkbox);
      button.before(zone);
    }

    const focused = focusVideoIds.has(videoId);
    const pressed = String(focused);
    if (button.dataset.videoId !== videoId) button.dataset.videoId = videoId;
    if (button.getAttribute("aria-pressed") !== pressed) {
      button.setAttribute("aria-pressed", pressed);
      button.title = focused
        ? "Focus video: kept at the bottom when sorting. Click to unmark."
        : "Mark as focus video (kept at the bottom when sorting)";
    }
    row.classList.toggle("wl-sorter-focus", focused);

    const selected = selectedVideoIds.has(videoId);
    if (checkbox.dataset.videoId !== videoId) checkbox.dataset.videoId = videoId;
    if (checkbox.checked !== selected) checkbox.checked = selected;
    if (checkbox.disabled !== isBusy) checkbox.disabled = isBusy;
    zone.classList.toggle("wl-sorter-disabled", isBusy);
    row.classList.toggle("wl-sorter-selected", selected);
  }

  document.body?.classList.toggle("wl-sorter-has-selection", selectedVideoIds.size > 0);
  updateBulkBar();
}

let decorateTimer = null;
function scheduleDecorate() {
  if (decorateTimer) return;
  decorateTimer = setTimeout(() => {
    decorateTimer = null;
    decorateRows();
  }, 300);
}

function getVideoRows() {
  return Array.from(document.querySelectorAll("ytd-playlist-video-renderer"));
}

// YouTube renders playlists in pages of 100 rows and appends a continuation
// spinner after the last loaded row; the next page only loads when it scrolls
// into view. Rows that are not loaded cannot be sorted, so this returns the
// spinner that belongs to the playlist (null once every row is loaded).
function playlistContinuation() {
  const list = getVideoRows()[0]?.parentElement;
  return list?.querySelector(":scope > ytd-continuation-item-renderer") || null;
}

// Scrolls the playlist until no continuation is left, so the sort sees every
// video. Stops when the row count stays the same for stallMs.
async function loadAllRows({ stallMs = 8000, timeoutMs = 120000 } = {}) {
  if (!playlistContinuation()) return { count: getVideoRows().length, complete: true };

  const startScroll = window.scrollY;
  const deadline = Date.now() + timeoutMs;
  let lastCount = -1;
  let lastGrowth = Date.now();

  while (Date.now() < deadline) {
    const continuation = playlistContinuation();
    if (!continuation) break;

    const count = getVideoRows().length;
    if (count !== lastCount) {
      lastCount = count;
      lastGrowth = Date.now();
      sendStatus(`Loading the full playlist... ${count} videos so far`);
    } else if (Date.now() - lastGrowth > stallMs) {
      break;
    }

    continuation.scrollIntoView({ block: "end" });
    await sleep(400);
  }

  window.scrollTo(0, startScroll);
  return { count: getVideoRows().length, complete: !playlistContinuation() };
}

function pickDurationText(...values) {
  for (const value of values) {
    const text = (value || "").replace(/\s+/g, " ").trim();
    // Lookarounds instead of \b: YouTube's badge text can run straight into
    // neighbouring text ("1:05:23Now playing"), where \b made the regex fall
    // back to "1:05" and sort hour-long videos among one-minute ones.
    const match = text.match(/(?<![\d:])(?:\d{1,2}:)?\d{1,2}:\d{2}(?![\d:])/);
    if (match) return match[0];
    if (/short/i.test(text)) return "SHORT";
  }
  return "0:00";
}

function extractDurationText(item) {
  const overlays = Array.from(
    item.querySelectorAll([
      "ytd-thumbnail-overlay-time-status-renderer",
      ".ytd-thumbnail-overlay-time-status-renderer",
      "yt-thumbnail-overlay-badge-view-model",
      "yt-thumbnail-badge-view-model",
      "badge-shape"
    ].join(","))
  );
  const overlayTexts = overlays.flatMap((el) => [
    el.getAttribute("aria-label"),
    el.textContent,
    el.innerText
  ]);
  const labelledTexts = Array.from(item.querySelectorAll("[aria-label]")).flatMap((el) => [
    el.getAttribute("aria-label"),
    el.textContent,
    el.innerText
  ]);

  return pickDurationText(...overlayTexts, ...labelledTexts, item.textContent);
}

function collectVideos() {
  const seenVideoIds = new Map();

  return getVideoRows()
    .map((item, index) => {
      const titleEl = item.querySelector("#video-title");
      const title = titleEl?.title || titleEl?.textContent?.trim() || "Unknown";
      const durationStr = extractDurationText(item);
      const uploadAgeText = extractUploadAgeText(item);
      const uploadAge = parseUploadAge(uploadAgeText);
      const videoId = getVideoIdFromHref(titleEl?.getAttribute("href") || titleEl?.href);
      const duplicateIndex = seenVideoIds.get(videoId) || 0;
      seenVideoIds.set(videoId, duplicateIndex + 1);

      return {
        title,
        videoId,
        key: `${videoId}:${duplicateIndex}`,
        originalIndex: index,
        durationStr,
        duration: parseDuration(durationStr),
        uploadAgeText,
        uploadedAt: uploadAge === null ? null : Date.now() - uploadAge
      };
    })
    .filter((video) => video.videoId);
}

function isRecent(video, cutoff) {
  return video.uploadedAt !== null && video.uploadedAt >= cutoff;
}

// Focus videos (when kept) go to the bottom in their current relative order;
// only the remaining videos are sorted.
function buildTargetOrderWithFocus(videos, sortType, cutoff, keepFocus) {
  if (!keepFocus) return buildTargetOrder(videos, sortType, cutoff);
  const sortable = videos.filter((video) => !isFocusVideo(video));
  const focused = videos.filter(isFocusVideo);
  return [...buildTargetOrder(sortable, sortType, cutoff), ...focused];
}

function buildTargetOrder(videos, sortType, cutoff) {
  if (sortType === "recent") {
    // Recent uploads go to the top (shortest first, newest first on ties);
    // everything else keeps its current relative order below them.
    const recentVideos = videos
      .filter((video) => isRecent(video, cutoff))
      .sort((a, b) => a.duration - b.duration || b.uploadedAt - a.uploadedAt);
    const olderVideos = videos.filter((video) => !isRecent(video, cutoff));
    return [...recentVideos, ...olderVideos];
  }

  if (sortType !== "smart") {
    return [...videos].sort((a, b) => a.duration - b.duration);
  }

  let maxDuration = -1;
  let splitIndex = -1;

  for (let i = 0; i < videos.length; i++) {
    if (videos[i].duration >= maxDuration) {
      maxDuration = videos[i].duration;
      splitIndex = i;
    }
  }

  const oldVideos = videos.slice(0, splitIndex + 1);
  const newVideos = videos.slice(splitIndex + 1).sort((a, b) => a.duration - b.duration);
  const targetOrder = [];
  let oldIndex = 0;
  let newIndex = 0;

  while (oldIndex < oldVideos.length || newIndex < newVideos.length) {
    if (oldIndex >= oldVideos.length) {
      targetOrder.push(newVideos[newIndex++]);
    } else if (newIndex >= newVideos.length) {
      targetOrder.push(oldVideos[oldIndex++]);
    } else if (newVideos[newIndex].duration < oldVideos[oldIndex].duration) {
      targetOrder.push(newVideos[newIndex++]);
    } else {
      targetOrder.push(oldVideos[oldIndex++]);
    }
  }

  return targetOrder;
}

function findBackbone(videos, sortedVideos) {
  const currentIdToIndex = new Map();
  videos.forEach((video, index) => currentIdToIndex.set(video.key, index));

  const sortedIndicesInCurrent = sortedVideos.map((video) => currentIdToIndex.get(video.key));
  let maxLen = 0;
  let bestStart = 0;
  let bestEnd = -1;
  let currentStart = 0;

  for (let i = 0; i < sortedIndicesInCurrent.length; i++) {
    if (i > 0 && sortedIndicesInCurrent[i] <= sortedIndicesInCurrent[i - 1]) {
      const len = i - currentStart;
      if (isBetterBackbone(len, currentStart, i - 1, maxLen, bestStart, bestEnd, sortedVideos.length)) {
        maxLen = len;
        bestStart = currentStart;
        bestEnd = i - 1;
      }
      currentStart = i;
    }
  }

  const finalLen = sortedIndicesInCurrent.length - currentStart;
  if (isBetterBackbone(finalLen, currentStart, sortedIndicesInCurrent.length - 1, maxLen, bestStart, bestEnd, sortedVideos.length)) {
    maxLen = sortedIndicesInCurrent.length - currentStart;
    bestStart = currentStart;
    bestEnd = sortedIndicesInCurrent.length - 1;
  }

  return { maxLen, bestStart, bestEnd };
}

function isBetterBackbone(len, start, end, bestLen, bestStart, bestEnd, total) {
  if (len > bestLen) return true;
  if (len < bestLen) return false;

  // Same move count: prefer fewer top moves. This keeps the older behavior of
  // preserving the earliest possible already-correct block.
  const topMoves = start;
  const bestTopMoves = bestStart;
  if (topMoves !== bestTopMoves) return topMoves < bestTopMoves;

  const bottomMoves = total - end - 1;
  const bestBottomMoves = total - bestEnd - 1;
  return bottomMoves < bestBottomMoves;
}

function createSortPlan(sortType, cutoff, keepFocus) {
  const videos = collectVideos();
  if (videos.length === 0) {
    return { videos, sortedVideos: [], totalVideos: 0, maxLen: 0, bestStart: 0, bestEnd: -1, movesRequired: 0, topMoves: 0, bottomMoves: 0, zeroDurationCount: 0, recentCount: 0, unknownDateCount: 0, focusCount: 0 };
  }

  const focusCount = keepFocus ? videos.filter(isFocusVideo).length : 0;
  const sortedVideos = buildTargetOrderWithFocus(videos, sortType, cutoff, keepFocus);
  const { maxLen, bestStart, bestEnd } = findBackbone(videos, sortedVideos);
  const topMoves = bestStart;
  const bottomMoves = sortedVideos.length - bestEnd - 1;
  const zeroDurationCount = videos.filter((video) => video.duration === 0).length;
  const recentCount = sortType === "recent"
    ? videos.filter((video) => isRecent(video, cutoff) && !(keepFocus && isFocusVideo(video))).length
    : 0;
  const unknownDateCount = videos.filter((video) => video.uploadedAt === null).length;

  return {
    videos,
    sortedVideos,
    totalVideos: sortedVideos.length,
    maxLen,
    bestStart,
    bestEnd,
    movesRequired: sortedVideos.length - maxLen,
    topMoves,
    bottomMoves,
    zeroDurationCount,
    recentCount,
    unknownDateCount,
    focusCount
  };
}

function findVideoRenderer(video) {
  const links = Array.from(
    document.querySelectorAll(`ytd-playlist-video-renderer a[href*="${CSS.escape(video.videoId)}"]`)
  );
  return links[0]?.closest("ytd-playlist-video-renderer") || null;
}

function findMenuButton(renderer) {
  return (
    renderer.querySelector("#menu button[aria-label]") ||
    renderer.querySelector("#button button[aria-label]") ||
    renderer.querySelector("button.dropdown-trigger") ||
    renderer.querySelector("#menu button") ||
    renderer.querySelector("yt-icon-button button")
  );
}

function visibleMenuItems() {
  const selectors = [
    "ytd-menu-service-item-renderer",
    "ytd-menu-navigation-item-renderer",
    "tp-yt-paper-item",
    "yt-list-item-view-model",
    "[role='menuitem']"
  ];

  return Array.from(document.querySelectorAll(selectors.join(","))).filter((el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
}

function findActionButton(actionKey) {
  const labels = ACTION_LABELS[actionKey];
  const items = visibleMenuItems();

  return items.find((el) => {
    const text = normalizeLabel(`${el.textContent || ""} ${el.getAttribute("aria-label") || ""}`);
    return labels.some((label) => text.includes(label));
  });
}

async function waitForActionButton(actionKey, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  await sleep(150);
  while (Date.now() < deadline) {
    const btn = findActionButton(actionKey);
    if (btn) return btn;
    await sleep(60);
  }
  return findActionButton(actionKey);
}

async function waitForRowRemoval(renderer, videoId, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!renderer.isConnected || getRowVideoId(renderer) !== videoId) {
      await sleep(250);
      return true;
    }
    await sleep(80);
  }
  return !renderer.isConnected || getRowVideoId(renderer) !== videoId;
}

async function removeVideo(video) {
  const renderer = findVideoRenderer(video);
  if (!renderer) {
    console.warn("[WL Sorter] DOM item lost:", video.title);
    return false;
  }

  if (typeof renderer.scrollIntoView === "function") {
    renderer.scrollIntoView({ block: "center" });
    await sleep(100);
  }

  const menuBtn = findMenuButton(renderer);
  if (!menuBtn) {
    console.warn("[WL Sorter] Menu button not found for:", video.title);
    return false;
  }

  menuBtn.click();
  const actionBtn = await waitForActionButton("remove");
  if (!actionBtn) {
    const available = visibleMenuItems()
      .map((el) => normalizeText(el.textContent))
      .filter(Boolean);
    console.warn("[WL Sorter] Remove action not found for:", video.title, available);
    await closeOpenMenu();
    return false;
  }

  actionBtn.click();
  const removed = await waitForRowRemoval(renderer, video.videoId);
  if (!removed) {
    console.warn("[WL Sorter] Row still present after clicking remove:", video.title);
  }
  return removed;
}

async function removeSelectedVideos() {
  if (isBusy) return;

  const targets = collectVideos().filter((video) => selectedVideoIds.has(video.videoId));
  if (targets.length === 0) {
    sendStatus("No selected videos found in the loaded playlist.", true);
    return;
  }

  isBusy = true;
  activeOperation = "remove";
  cancelRequested = false;
  removeProgressText = "";
  disarmRemoveConfirm();
  decorateRows();
  sendSelection();

  let removed = 0;
  let failed = 0;
  let leftPage = false;

  try {
    for (let i = 0; i < targets.length; i++) {
      if (cancelRequested) break;
      // YouTube navigates without reloading; never click "remove" in another playlist.
      if (!isWatchLaterPage()) {
        leftPage = true;
        break;
      }
      const video = targets[i];
      const progress = `Removing (${i + 1}/${targets.length}): ${video.title}`;
      updateBulkBar(progress);
      sendStatus(progress);

      const ok = await removeVideo(video);
      if (ok) {
        removed++;
        selectedVideoIds.delete(video.videoId);
        if (focusVideoIds.has(video.videoId)) {
          try {
            await chrome.storage.sync.remove(FOCUS_KEY_PREFIX + video.videoId);
          } catch (error) {
            console.warn("[WL Sorter] Could not clear focus mark after removal:", error);
          }
        }
      } else {
        failed++;
      }
    }
  } finally {
    const wasCancelled = cancelRequested || leftPage;
    isBusy = false;
    activeOperation = null;
    cancelRequested = false;
    lastSelectedVideoId = null;

    let summary;
    if (wasCancelled) {
      summary = `Cancelled after removing ${removed}/${targets.length} videos.${failed ? ` (${failed} failed)` : ""}`;
    } else if (failed) {
      summary = `Removed ${removed}/${targets.length} videos (${failed} failed). Check console.`;
    } else {
      summary = `Removed ${removed} video${removed === 1 ? "" : "s"} from Watch Later.`;
    }

    decorateRows();
    if (selectedVideoIds.size === 0) showBulkNotice(summary);
    sendSelection();
    sendStatus(summary, true);
  }
}

async function closeOpenMenu() {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  document.body.click();
  await sleep(250);
}

async function moveVideo(video, actionKey) {
  const renderer = findVideoRenderer(video);
  if (!renderer) {
    console.warn("DOM item lost:", video.title);
    return false;
  }

  const menuBtn = findMenuButton(renderer);
  if (!menuBtn) {
    console.warn("Menu button not found for:", video.title);
    return false;
  }

  menuBtn.click();
  await sleep(700);

  const actionBtn = findActionButton(actionKey);
  if (!actionBtn) {
    const available = visibleMenuItems()
      .map((el) => normalizeText(el.textContent))
      .filter(Boolean);
    console.warn(`Move action '${actionKey}' not found for:`, video.title, available);
    await closeOpenMenu();
    return false;
  }

  actionBtn.click();
  await sleep(1500);
  return true;
}

async function sortWatchLater(sortType, cutoff, keepFocus) {
  if (isBusy) {
    sendStatus("Another operation is already running.");
    return;
  }

  isBusy = true;
  activeOperation = "sort";
  decorateRows();
  sendSelection();

  try {
    sendStatus("Starting scrape...");

    const loaded = await loadAllRows();
    if (!loaded.complete) {
      sendStatus(`Could not load the whole playlist (stuck at ${loaded.count} videos). Scroll to the end and retry.`, true);
      return;
    }

    await focusLoaded;
    const plan = createSortPlan(sortType, cutoff, keepFocus);
    if (plan.videos.length === 0) {
      sendStatus("No videos found. Scroll down and retry.", true);
      return;
    }

    sendPlan(plan, sortType);
    if (sortType === "smart") {
      sendStatus("Smart Sort: preserving the already sorted older block and merging new videos by duration.");
    }

    if (sortType === "recent" && plan.unknownDateCount === plan.totalVideos) {
      sendStatus("Could not read upload dates. Scroll/reload the playlist and try again.", true);
      return;
    }

    if (sortType === "recent") {
      sendStatus(`Recent to Top: ${plan.recentCount} videos uploaded since ${new Date(cutoff).toLocaleString()}.`);
    } else if (plan.zeroDurationCount === plan.totalVideos) {
      sendStatus("Could not read video durations. Scroll/reload the playlist and try again.", true);
      return;
    }

    if (plan.focusCount) {
      sendStatus(`Keeping ${plan.focusCount} focus videos at the bottom.`);
    }

    sendStatus(`Found ${plan.totalVideos} videos. Fastest plan: ${plan.movesRequired} moves (${plan.topMoves} top, ${plan.bottomMoves} bottom), backbone ${plan.maxLen}/${plan.totalVideos}.`);

    if (plan.movesRequired === 0) {
      sendStatus("Already sorted. No moves required.", true);
      return;
    }

    let moved = 0;
    let failed = 0;

    for (let i = plan.bestStart - 1; i >= 0; i--) {
      const video = plan.sortedVideos[i];
      sendStatus(`Moving to top (${++moved}/${plan.movesRequired}): ${video.durationStr} - ${video.title}`);
      if (!(await moveVideo(video, "top"))) failed++;
    }

    for (let i = plan.bestEnd + 1; i < plan.sortedVideos.length; i++) {
      const video = plan.sortedVideos[i];
      sendStatus(`Moving to bottom (${++moved}/${plan.movesRequired}): ${video.durationStr} - ${video.title}`);
      if (!(await moveVideo(video, "bottom"))) failed++;
    }

    const suffix = failed ? ` Finished with ${failed} failed moves. Check console.` : "Sorting complete.";
    sendStatus(suffix, true);
  } finally {
    isBusy = false;
    activeOperation = null;
    decorateRows();
    sendSelection();
  }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "SORT_WATCH_LATER") {
    if (isBusy) {
      sendResponse({ status: "busy" });
      return;
    }
    sortWatchLater(request.sortType, request.cutoff, request.keepFocus);
    sendResponse({ status: "started" });
  }
  if (request.action === "ANALYZE_WATCH_LATER") {
    focusLoaded.then(() => {
      const plan = createSortPlan(request.sortType, request.cutoff, request.keepFocus);
      sendResponse({ status: "ok", plan: summarizePlan(plan) });
    });
    return true;
  }
  if (request.action === "GET_SELECTION") {
    sendResponse({
      status: "ok",
      count: selectedVideoIds.size,
      busy: isBusy,
      operation: activeOperation
    });
  }
  if (request.action === "CLEAR_SELECTION") {
    clearSelection();
    sendResponse({ status: "ok", count: selectedVideoIds.size });
  }
  if (request.action === "REMOVE_SELECTED") {
    if (isBusy) {
      sendResponse({ status: "busy" });
      return;
    }
    if (selectedVideoIds.size === 0) {
      sendResponse({ status: "empty" });
      return;
    }
    removeSelectedVideos();
    sendResponse({ status: "started" });
  }
  if (request.action === "CANCEL_OPERATION") {
    if (activeOperation === "remove") {
      cancelRequested = true;
      updateBulkBar("Cancelling...");
      sendResponse({ status: "cancelling" });
    } else {
      sendResponse({ status: "idle" });
    }
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync") return;
  for (const [key, change] of Object.entries(changes)) {
    if (!key.startsWith(FOCUS_KEY_PREFIX)) continue;
    const videoId = key.slice(FOCUS_KEY_PREFIX.length);
    if (change.newValue === undefined) focusVideoIds.delete(videoId);
    else focusVideoIds.add(videoId);
  }
  decorateRows();
});

focusLoaded.then(decorateRows);
window.addEventListener("yt-navigate-finish", scheduleDecorate);
new MutationObserver(scheduleDecorate).observe(document.documentElement, { childList: true, subtree: true });
})();
