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
