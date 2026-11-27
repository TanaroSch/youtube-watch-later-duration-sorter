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
  ]
};

function normalizeText(value) {
  return (value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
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

function sendStatus(message, completed = false) {
  chrome.runtime.sendMessage({
    action: "UPDATE_STATUS",
    message,
    completed
  });
  console.log(`[WL Sorter] ${message}`);
}

function sendPlan(plan, sortType) {
  chrome.runtime.sendMessage({
    action: "UPDATE_PLAN",
    sortType,
    plan: summarizePlan(plan)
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
    focusCount: plan.focusCount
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

function isWatchLaterPage() {
  return location.pathname === "/playlist" && new URLSearchParams(location.search).get("list") === "WL";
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
  `;
  document.head.appendChild(style);
}

// Adds a pin toggle to every loaded Watch Later row. YouTube recycles row
// elements, so the button's video id and state are refreshed on every pass.
function decorateRows() {
  if (!isWatchLaterPage()) return;
  injectFocusStyles();

  for (const row of getVideoRows()) {
    const titleEl = row.querySelector("#video-title");
    const videoId = getVideoIdFromHref(titleEl?.getAttribute("href") || titleEl?.href);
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
  }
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
    const text = normalizeText(`${el.textContent || ""} ${el.getAttribute("aria-label") || ""}`);
    return labels.some((label) => text.includes(label));
  });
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
  sendStatus("Starting scrape...");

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
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "SORT_WATCH_LATER") {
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
new MutationObserver(scheduleDecorate).observe(document.documentElement, { childList: true, subtree: true });
})();
