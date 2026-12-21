# 0.6.0

- Downloads run in parallel: up to five ranged blocks of a book are in flight at once and the file is
  still assembled in order, so a book no longer spends its life waiting on one round trip at a time.
  Books are pulled three at a time as well, which is where sending a whole series gets its speed.
- Memory stays bounded — five blocks, not a whole book — and the phone keeps to one book and three
  blocks so the RAM that used to close Obsidian is unchanged.

# 0.4.1

- Fixes the shelf refusing to open: a failure while drawing used to leave the tab blank or make the
  ribbon do nothing. Opening now falls back from `getLeaf("tab")` to a plain leaf and then to the
  sidebar, and any error while drawing is written into the pane with the message, so a problem is
  readable on the phone instead of silent.

# 0.4.0

- The shelf opens as its own tab in the main workspace instead of the sidebar, so a series list has room.
- Rebuilt UI: search across English and romaji titles, filter chips for All / Not on device / On device,
  a progress bar with the byte count, per-series send and select buttons, and a footer status line that
  says what is missing rather than making you count.
- Every series carries its English title, with the romaji original underneath, from the library's own
  `titles.json`.
- Books remember which series are expanded, and every toggle re-renders the counters in place.

# 0.3.0

- Downloads arrive in 4 MiB ranges instead of one response per book. Holding a whole book in the
  WebView is what closed Obsidian on a phone with nothing in its log; now the largest thing in memory
  is one block, and a dropped block costs that block rather than the book.
- On Android and iOS the blocks are appended through Capacitor's Filesystem plugin, because the mobile
  adapter rewrites the entire file on every append and a 40 MB book copied again per block is the same
  memory spike in a different place. Everywhere else the adapter is used as before.
- A book that fails mid-way is removed rather than left half-written, and the failure names the reason.
- The finished size is checked against the bytes received before the book counts as saved.

# 0.2.1

- The catalog is fetched with Obsidian's `requestUrl` instead of the webview's `fetch`, which is bound by
  CORS: on Android that surfaced as a bare "Failed to fetch" before the shelf ever loaded.
- The error line now names what actually went wrong, including whether the library answered with a status
  the plugin did not expect.

# 0.2.0

- Books already on the device carry an "on device" marker in the shelf, so the list says what is where.
- **Delete selected** removes the ticked books from the device after a confirmation that names the count
  and the space freed. The library keeps its copies, so anything deleted can be sent again.
- Selections are shared between sending and deleting: tick the volumes you have finished and delete them,
  tick the next series and send it.

# 0.1.0

First release.

- A shelf view that lists every series and book the library server offers, with book counts and sizes.
- Downloads into a vault-relative folder (`documents` by default) with four retries per book and a
  progress line, so the plugin can write straight into a Kindle opened as a vault.
- Skips books already on the device when the size matches, so "Download missing" is safe to re-run.
- "Send series" per row, tick-and-download for a selection, and a "Stop" that finishes the current book.
- Settings for the library URL and destination folder.
