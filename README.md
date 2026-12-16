# YouTube Watch Later Sorter

Sort your YouTube **Watch Later** playlist by video duration.

This is a small Chrome/Edge extension that automates YouTube's own playlist menu actions. It does not use a backend server and does not collect data.

## What It Does

- Sorts loaded Watch Later videos from shortest to longest.
- Supports a **Strict Sort** mode for the full loaded list.
- Supports a **Smart Sort** mode that keeps an already sorted older block and merges newer videos into it.
- Supports a **Recent to Top** mode that moves only recently uploaded videos to the top (shortest first) and leaves all older videos in their current order, regardless of their duration. "Recent" defaults to younger than 7 days; set any number of days or a fixed date in the popup.
- Supports **multi-select bulk removal**: select multiple videos via the full-height checkbox area on each playlist row (Shift+Click selects a range) and remove them all in one step via the floating bar at the bottom right (or from the popup), with two-click confirmation and a Cancel button during removal.
- Supports **focus videos**: mark single videos with the 📌 button on their playlist row. While **Keep focus videos at the bottom** is checked, every sort mode leaves them out of the sorting and keeps them at the end of the playlist in their current order. Marks are stored in Chrome sync storage, so they follow your browser profile across devices.
- Computes the fastest available plan using YouTube's `Move to top` and `Move to bottom` menu actions.
- Shows the planned number of moves before sorting.
- Supports English and German YouTube menu labels.

## Installation

1. Download or clone this repository.
2. Open `chrome://extensions` or `edge://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select this project folder.
6. Open `https://www.youtube.com/playlist?list=WL`.

After updating the extension, reload it on the extensions page. If a YouTube tab was already open, reload that tab too.

## Usage

1. Open your Watch Later playlist.
2. Click the extension icon.
3. Review the move plan.
4. Optionally mark videos you want to watch with focus via 📌 on their row; they are kept at the bottom.
5. Optionally select multiple videos via the full-height checkbox area on their row (Shift+Click for a range) and click **Remove from Watch Later** in the floating bar (or **Remove selected** in the popup) to delete them in one step.
6. Click **Strict Sort (All)**, **Smart Sort (New Only)**, or **Recent to Top**. Before sorting, the extension scrolls the playlist until every video is loaded (YouTube loads 100 at a time).

The extension performs the same kind of menu operations a user would do manually, so large playlists can take a while.

## Sorting Strategy

YouTube exposes convenient menu actions for moving an item to the top or bottom of the playlist. The extension minimizes the number of these actions.

It finds the longest contiguous segment of the target sorted order that is already in the correct relative order in the current playlist. That segment stays untouched. Items before it are moved to the top in reverse order, and items after it are moved to the bottom in forward order.

## Limitations

- Sorting loads the whole playlist first. If YouTube stops loading more rows, the sort aborts instead of sorting only part of the list. The popup plan only covers the rows loaded so far.
- YouTube changes its DOM and menu labels regularly, so this can break.
- Watch Later is a system-managed playlist; the official YouTube Data API is not a reliable fit for reordering it.
- This extension currently targets Chrome-compatible Manifest V3 browsers.
- Recent to Top uses the upload date, not the date a video was added to Watch Later: YouTube does not expose the added date. The upload date is only shown relative ("3 days ago", "vor 3 Tagen"), so it is approximate — "1 month ago" is treated as 30 days. Videos without a readable upload date stay in place.
- Focus marks are not removed automatically when you watch or remove a video, because the extension only sees loaded rows. Use **Clear all focus marks** in the popup now and then. Chrome sync storage allows at most 512 items, which caps the number of marks at a few hundred.
- Sorting depends on readable video duration badges. If YouTube has not loaded durations yet, reload or scroll the playlist and retry.

## Privacy

- No server.
- No analytics.
- No tracking.
- No data collection.
- Runs only on `https://www.youtube.com/*`.

The extension needs `activeTab` and `scripting` so the popup can talk to, or reload into, the currently open YouTube Watch Later tab after an extension reload.

## Development

There is no build step.

Useful checks:

```bash
node --check content.js
node --check popup.js
node -e "JSON.parse(require('fs').readFileSync('manifest.json', 'utf8')); console.log('manifest ok')"
```

## License

MIT
