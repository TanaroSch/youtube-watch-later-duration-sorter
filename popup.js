const DAY_MS = 24 * 60 * 60 * 1000;
const AGE_SETTINGS_KEY = "wlSorterAgeFilter";
const KEEP_FOCUS_KEY = "wlSorterKeepFocus";
const FOCUS_KEY_PREFIX = "wlFocus:";

let planSortType = "strict";
let selectedCount = 0;
let busyOperation = null;
let removeArmed = false;
let removeArmTimer = null;

function disarmRemoveButton() {
  removeArmed = false;
  if (removeArmTimer) {
    clearTimeout(removeArmTimer);
    removeArmTimer = null;
  }
}

function updateSelectionUI() {
  const countEl = document.getElementById("selectionCount");
  const removeBtn = document.getElementById("removeSelectedBtn");
  const clearBtn = document.getElementById("clearSelectionBtn");

  if (countEl) {
    countEl.innerText = `${selectedCount} selected.`;
  }
  if (removeBtn) {
    if (busyOperation === "remove") {
      removeBtn.disabled = false;
      removeBtn.innerText = "Cancel removal";
    } else {
      removeBtn.disabled = Boolean(busyOperation) || selectedCount === 0;
      removeBtn.innerText = removeArmed
        ? `Confirm remove (${selectedCount})`
        : selectedCount > 0
          ? `Remove selected (${selectedCount})`
          : "Remove selected";
    }
  }
  if (clearBtn) {
    clearBtn.disabled = Boolean(busyOperation) || selectedCount === 0;
  }
}

function setSortingState(isSorting, operation = isSorting ? "sort" : null) {
  busyOperation = isSorting ? operation : null;
  for (const id of ["sortBtn", "smartSortBtn", "recentSortBtn"]) {
    const button = document.getElementById(id);
    if (button) button.disabled = isSorting;
  }
  updateSelectionUI();
}

function localDateString(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function readAgeSettings() {
  return {
    mode: document.querySelector("input[name='ageMode']:checked")?.value || "days",
    days: Math.max(1, Number(document.getElementById("ageDays").value) || 7),
    date: document.getElementById("ageDate").value
  };
}

function loadAgeSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(AGE_SETTINGS_KEY)) || {};
  } catch {
    saved = {};
  }

  const mode = saved.mode === "date" ? "date" : "days";
  document.querySelector(`input[name='ageMode'][value='${mode}']`).checked = true;
  document.getElementById("ageDays").value = saved.days || 7;
  document.getElementById("ageDate").value = saved.date || localDateString(new Date(Date.now() - 7 * DAY_MS));
}

function saveAgeSettings() {
  try {
    localStorage.setItem(AGE_SETTINGS_KEY, JSON.stringify(readAgeSettings()));
  } catch {
    // Settings are a convenience; sorting works without them.
  }
}

function keepFocus() {
  return document.getElementById("keepFocus").checked;
}

function loadKeepFocus() {
  let saved = null;
  try {
    saved = localStorage.getItem(KEEP_FOCUS_KEY);
  } catch {
    saved = null;
  }
  document.getElementById("keepFocus").checked = saved !== "false";
}

function saveKeepFocus() {
  try {
    localStorage.setItem(KEEP_FOCUS_KEY, String(keepFocus()));
  } catch {
    // Settings are a convenience; sorting works without them.
  }
}

async function focusKeys() {
  const items = await chrome.storage.sync.get(null);
  return Object.keys(items).filter((key) => key.startsWith(FOCUS_KEY_PREFIX));
}

async function showFocusCount() {
  const count = (await focusKeys()).length;
  document.getElementById("focusCount").innerText = `${count} marked.`;
  document.getElementById("clearFocusBtn").disabled = count === 0;
}

// Two clicks clear the marks; confirm() is unreliable in extension popups.
let clearArmed = false;
async function clearFocusMarks() {
  const button = document.getElementById("clearFocusBtn");
  if (!clearArmed) {
    clearArmed = true;
    button.innerText = "Click again to clear all marks";
    setTimeout(() => {
      clearArmed = false;
      button.innerText = "Clear all focus marks";
    }, 4000);
    return;
  }
  clearArmed = false;
  button.innerText = "Clear all focus marks";
  await chrome.storage.sync.remove(await focusKeys());
}

// Upload timestamp (ms) a video must be at or after to count as recent.
function recentCutoff() {
  const { mode, days, date } = readAgeSettings();
  if (mode === "date" && date) {
    const [year, month, day] = date.split("-").map(Number);
    return new Date(year, month - 1, day).getTime();
  }
  return Date.now() - days * DAY_MS;
}

function setStatus(message) {
  document.getElementById("status").innerText = message;
}

function setPlan(plan, sortType) {
  const el = document.getElementById("plan");
  if (!plan || !plan.totalVideos) {
    el.innerText = "Plan: no loaded videos found. Scroll the playlist and retry.";
    return;
  }

  const label = { smart: "Smart", recent: "Recent to Top" }[sortType] || "Strict";
  let warning = plan.zeroDurationCount === plan.totalVideos
    ? " Durations were not detected; reload/scroll the playlist."
    : "";
  let recentInfo = "";
  if (sortType === "recent") {
    recentInfo = ` ${plan.recentCount} recent videos.`;
    warning = plan.unknownDateCount === plan.totalVideos
      ? " Upload dates were not detected; reload/scroll the playlist."
      : plan.unknownDateCount
        ? ` ${plan.unknownDateCount} without readable upload date stay in place.`
        : "";
  }
  const focusInfo = plan.focusCount ? ` ${plan.focusCount} focus videos stay at the bottom.` : "";
  const loadInfo = plan.moreToLoad
    ? ` Only ${plan.totalVideos} videos loaded so far; sorting loads the rest first and plans again.`
    : "";
  el.innerText = `${label} fastest plan: ${plan.movesRequired} moves (${plan.topMoves} top, ${plan.bottomMoves} bottom). Keep ${plan.backboneSize}/${plan.totalVideos} in place.${recentInfo}${focusInfo}${warning}${loadInfo}`;
}

async function activeWatchLaterTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url?.includes("youtube.com/playlist") || !tab.url.includes("list=WL")) return null;
  return tab;
}

function isMissingContentScriptError(error) {
  return /receiving end does not exist|could not establish connection/i.test(error?.message || "");
}

async function sendToContent(tab, message) {
  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (error) {
    if (!isMissingContentScriptError(error)) throw error;

    setStatus("Loading sorter into this YouTube tab...");
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"]
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    return chrome.tabs.sendMessage(tab.id, message);
  }
}

async function analyze(sortType = planSortType, { keepStatus = false } = {}) {
  planSortType = sortType;
  const tab = await activeWatchLaterTab();
  if (!tab) {
    setPlan(null, sortType);
    if (!keepStatus) setStatus("Open YouTube Watch Later first.");
    return;
  }

  try {
    const response = await sendToContent(tab, {
      action: "ANALYZE_WATCH_LATER",
      sortType,
      cutoff: recentCutoff(),
      keepFocus: keepFocus()
    });
    setPlan(response?.plan, sortType);
    if (!keepStatus) setStatus("Ready");
  } catch (e) {
    setPlan(null, sortType);
    if (!keepStatus) setStatus(`Refresh the YouTube tab and retry. ${e.message}`);
  }
}

async function initiateSort(sortType) {
  const tab = await activeWatchLaterTab();

  if (!tab) {
    setStatus("Open YouTube Watch Later first.");
    return;
  }

  setSortingState(true);
  setStatus("Sorting...");

  try {
    const response = await sendToContent(tab, {
      action: "SORT_WATCH_LATER",
      sortType,
      cutoff: recentCutoff(),
      keepFocus: keepFocus()
    });

    if (!response) setStatus("Refresh the YouTube tab and try again.");
  } catch (e) {
    setStatus(`Error: ${e.message}`);
    setSortingState(false);
    console.error(e);
  }
}

async function refreshSelection() {
  const tab = await activeWatchLaterTab();
  if (!tab) {
    selectedCount = 0;
    busyOperation = null;
    disarmRemoveButton();
    updateSelectionUI();
    return;
  }

  try {
    const response = await sendToContent(tab, { action: "GET_SELECTION" });
    selectedCount = response?.count || 0;
    setSortingState(Boolean(response?.busy), response?.operation || null);
  } catch {
    selectedCount = 0;
    updateSelectionUI();
  }
}

async function handleRemoveSelectedClick() {
  const tab = await activeWatchLaterTab();
  if (!tab) {
    setStatus("Open YouTube Watch Later first.");
    return;
  }

  if (busyOperation === "remove") {
    try {
      await sendToContent(tab, { action: "CANCEL_OPERATION" });
      setStatus("Cancelling...");
    } catch (e) {
      setStatus(`Error: ${e.message}`);
    }
    return;
  }

  if (selectedCount === 0) return;

  if (!removeArmed) {
    removeArmed = true;
    updateSelectionUI();
    removeArmTimer = setTimeout(() => {
      disarmRemoveButton();
      updateSelectionUI();
    }, 4000);
    return;
  }

  disarmRemoveButton();
  setSortingState(true, "remove");
  setStatus("Removing selected videos...");

  try {
    const response = await sendToContent(tab, { action: "REMOVE_SELECTED" });
    if (!response) {
      setStatus("Refresh the YouTube tab and try again.");
      setSortingState(false);
    } else if (response.status === "busy") {
      setStatus("Another operation is already running.");
    } else if (response.status === "empty") {
      setStatus("No videos selected.");
      setSortingState(false);
    }
  } catch (e) {
    setStatus(`Error: ${e.message}`);
    setSortingState(false);
    console.error(e);
  }
}

async function handleClearSelectionClick() {
  const tab = await activeWatchLaterTab();
  if (!tab) return;
  disarmRemoveButton();
  try {
    const response = await sendToContent(tab, { action: "CLEAR_SELECTION" });
    selectedCount = response?.count || 0;
    updateSelectionUI();
  } catch (e) {
    setStatus(`Error: ${e.message}`);
  }
}

document.getElementById("sortBtn").addEventListener("click", () => initiateSort("strict"));
document.getElementById("smartSortBtn").addEventListener("click", () => initiateSort("smart"));
document.getElementById("recentSortBtn").addEventListener("click", () => initiateSort("recent"));
document.getElementById("removeSelectedBtn").addEventListener("click", handleRemoveSelectedClick);
document.getElementById("clearSelectionBtn").addEventListener("click", handleClearSelectionClick);

document.getElementById("clearFocusBtn").addEventListener("click", clearFocusMarks);
document.getElementById("keepFocus").addEventListener("change", () => {
  saveKeepFocus();
  analyze();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" || !Object.keys(changes).some((key) => key.startsWith(FOCUS_KEY_PREFIX))) return;
  showFocusCount();
  analyze();
});

for (const el of document.querySelectorAll("input[name='ageMode'], #ageDays, #ageDate")) {
  el.addEventListener("change", () => {
    saveAgeSettings();
    analyze("recent");
  });
}

chrome.runtime.onMessage.addListener((request) => {
  if (request.action === "UPDATE_PLAN") {
    setPlan(request.plan, request.sortType);
    return;
  }

  if (request.action === "UPDATE_SELECTION") {
    selectedCount = request.count || 0;
    if (selectedCount === 0) disarmRemoveButton();
    setSortingState(Boolean(request.busy), request.operation || null);
    return;
  }

  if (request.action === "UPDATE_STATUS") {
    setStatus(request.message);
    if (request.completed) {
      setSortingState(false);
      document.getElementById("sortBtn").innerText = "Strict Sort (All) \u2191";
      document.getElementById("smartSortBtn").innerText = "Smart Sort (New Only) \u2191";
      document.getElementById("recentSortBtn").innerText = "Recent to Top \u2191";
      analyze(planSortType, { keepStatus: true });
    }
  }
});

loadAgeSettings();
loadKeepFocus();
showFocusCount();
analyze("strict");
refreshSelection();
