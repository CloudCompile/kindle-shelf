# Kindle Shelf

An Obsidian plugin that downloads a manga library onto a device **without a browser and without a file manager**.

The trick is the vault itself. If the Kindle's own storage is opened as an Obsidian vault, then
`vault.adapter.writeBinary("documents/…")` writes straight into the Kindle's `documents` folder — which is
exactly where a sideloaded `.mobi` has to sit for the book to appear in the device's library. Nothing
in between needs file-picker access, and nothing goes through Amazon's cloud, so no other device on
the account ever sees these books.

## Install

This plugin is not in the community list. Install it with **BRAT** (Beta Reviewers Auto-update Tester):

1. In Obsidian, install *BRAT* from Community plugins.
2. Command palette → **BRAT: Add a beta plugin for testing** → paste `CloudCompile/kindle-shelf`.
3. Enable **Kindle Shelf** in Community plugins.
4. Set the library URL in settings (default `https://kindle.cjhauser.me/library`).

Updating later is BRAT's *Check for updates*.

## Use

1. Plug the Kindle into the phone with the cord and unlock it (USB drive mode / "Allow").
2. Vault switcher → **Open folder as vault** → pick the **KINDLE** volume. Obsidian asks for access
   once; grant it.
3. Open the **Kindle Shelf** ribbon icon (book) in the right sidebar.
4. **Refresh**, then either **Send series** on one row or tick books and **Download selected**.
   **Download missing** sends everything the device doesn't already have.

The books land in `<vault>/documents/`, which is `documents/` on the Kindle. Unplug and they show up
in the library.

### If the Kindle never appears in the folder picker

That means Android mounted it as an MTP media device rather than plain USB storage, and no app can
open an MTP tree as a vault. In that case: download into a vault on the phone instead (set the folder
to something like `kindle-inbox`), then move the files across with any file manager that can write to
USB OTG — Files by Google, Material Files, or USB Media Explorer.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| Library URL | `https://kindle.cjhauser.me/library` | The shelf server. Its `/catalog` endpoint lists series and books. |
| Folder on the device | `documents` | Vault-relative destination. `documents` is the Kindle's own folder. |

## Server contract

The plugin expects one JSON document:

```
GET <library>/catalog
{
  "base": "/library",
  "series": [
    { "key": "neko-to-koi", "title": "Tonari no Neko to Koi Shirazu",
      "books": [{ "name": "Tonari no Neko to Koi Shirazu - v01.mobi", "size": 380208434 }] }
  ]
}
```

and one file per book:

```
GET <library>/book/<key>/<url-encoded name>
```

Both are plain `GET`s with range support, so a dropped connection resumes rather than restarts.

## Development

```bash
npm install
npm test          # node:test over the pure helpers
npm run build     # tsc --noEmit, then esbuild → main.js
```

Releases carry `main.js`, `manifest.json` and `styles.css`; `manifest.json` version, `package.json`
version and the git tag must agree.
