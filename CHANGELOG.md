# 0.1.0

First release.

- A shelf view that lists every series and book the library server offers, with book counts and sizes.
- Downloads into a vault-relative folder (`documents` by default) with four retries per book and a
  progress line, so the plugin can write straight into a Kindle opened as a vault.
- Skips books already on the device when the size matches, so "Download missing" is safe to re-run.
- "Send series" per row, tick-and-download for a selection, and a "Stop" that finishes the current book.
- Settings for the library URL and destination folder.
