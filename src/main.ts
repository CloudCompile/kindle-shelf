import { App, Notice, Plugin, PluginSettingTab, Setting, WorkspaceLeaf, requestUrl } from "obsidian";
import { Catalog, bookPath, catalogUrl, parseCatalog } from "./catalog";
import { Downloader } from "./downloader";
import { VIEW_TYPE, ShelfView } from "./view";


/**
 * A line in a file at the vault root.
 *
 * The shelf is used on a phone, where there is no developer console to read and
 * a blank pane says nothing at all. Writing where the app is in its own startup
 * makes the next report actionable instead of a guess.
 */
const LOG_PATH = "kindle-shelf-log.txt";

export async function crumb(app: App, line: string): Promise<void> {
  try {
    const adapter = app.vault.adapter;
    const stamp = new Date().toISOString().slice(11, 19);
    const existing = (await adapter.exists(LOG_PATH)) ? await adapter.read(LOG_PATH) : "";
    const kept = existing.split("\n").slice(-120).join("\n");
    await adapter.write(LOG_PATH, `${kept}${kept && !kept.endsWith("\n") ? "\n" : ""}${stamp} ${line}\n`);
  } catch {
    /* a log that cannot be written is not a reason to stop opening */
  }
}

export interface ShelfSettings {
  baseUrl: string;
  folder: string;
}

const DEFAULTS: ShelfSettings = {
  baseUrl: "https://kindle.cjhauser.me/library",
  folder: "documents",
};

export default class KindleShelfPlugin extends Plugin {
  settings: ShelfSettings = { ...DEFAULTS };
  catalog: Catalog = { series: [] };

  async onload(): Promise<void> {
    await crumb(this.app, `onload start, app ${this.manifest.version}`);
    await this.loadSettings();
    await crumb(this.app, `settings: base=${this.settings.baseUrl} folder=${this.settings.folder}`);

    this.registerView(VIEW_TYPE, (leaf: WorkspaceLeaf) => new ShelfView(leaf, this));

    this.addRibbonIcon("book-open", "Kindle Shelf", () => void this.activate());
    this.addCommand({ id: "open-shelf", name: "Open the shelf", callback: () => void this.activate() });
    this.addCommand({ id: "send-missing", name: "Send every book this device is missing", callback: () => void this.sendMissing() });
    this.addSettingTab(new ShelfSettingTab(this.app, this));

    await crumb(this.app, "registered view, ribbon and commands");
    this.app.workspace.onLayoutReady(() => {
      void crumb(this.app, "layout ready").then(() =>
        this.activate().catch(async (error) => {
          console.error("[kindle-shelf] startup open failed", error);
          await crumb(this.app, `startup open failed: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        })
      );
    });
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }

  /**
   * Opens as its own tab in the main area, not in the sidebar.
   *
   * `getLeaf("tab")` only exists in newer releases, so the older workspace gets
   * a plain new leaf — and any failure here is reported instead of leaving the
   * ribbon doing nothing at all.
   */
  async activate(): Promise<void> {
    try {
      await crumb(this.app, "activate");
      const leaf = await this.openLeaf();
      if (!leaf) {
        await crumb(this.app, "no leaf could hold the view");
        new Notice("Kindle Shelf could not open a pane.");
        return;
      }
      await crumb(this.app, `leaf ready, view ${leaf.view?.getViewType?.() ?? "none"}`);
      await this.app.workspace.revealLeaf(leaf);
      const view = leaf.view;
      if (view instanceof ShelfView) {
        if (!this.catalog.series.length) await view.refresh();
        else await view.render();
      }
    } catch (error) {
      console.error("[kindle-shelf] could not open", error);
      new Notice(`Kindle Shelf could not open: ${String((error as Error).message).slice(0, 160)}`);
    }
  }

  /**
   * A leaf holding the shelf, revealed and drawn.
   *
   * A remembered leaf can be detached, hidden in a dropped pane, or still be
   * holding some other view, and any of those reads as "the plugin does
   * nothing" when the ribbon is pressed. So the set-view call is retried on a
   * brand-new main-area leaf before giving up.
   */
  private async openLeaf(): Promise<WorkspaceLeaf | null> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE);
    for (const candidate of [existing[0] ?? null, this.newLeaf()]) {
      if (!candidate) continue;
      try {
        await candidate.setViewState({ type: VIEW_TYPE, active: true });
      } catch (error) {
        console.error("[kindle-shelf] setViewState failed", error);
        continue;
      }
      if (candidate.view instanceof ShelfView) return candidate;
    }
    return null;
  }

  private newLeaf(): WorkspaceLeaf | null {
    try {
      return this.app.workspace.getLeaf("tab");
    } catch {
      try {
        return this.app.workspace.getLeaf(true);
      } catch {
        return null;
      }
    }
  }

  /**
   * Obsidian's requestUrl, not fetch: the webview's fetch is bound by CORS and
   * the library server sends no cross-origin headers, which shows up as the
   * vague "Failed to fetch".
   */
  async fetchCatalog(): Promise<Catalog> {
    let response;
    try {
      response = await requestUrl({ url: catalogUrl(this.settings.baseUrl), method: "GET", throw: false });
    } catch (error) {
      throw new Error(`${(error as Error).message || "request failed"} — is the phone on the same network as the library?`);
    }
    if (response.status >= 400) throw new Error(`the library answered ${response.status}`);
    return parseCatalog(response.json, this.settings.baseUrl);
  }

  async existingSizes(): Promise<Map<string, number>> {
    const downloader = new Downloader(this.app, this.settings.baseUrl, this.settings.folder, () => {}, () => {});
    return downloader.existing();
  }

  /** Writes whatever is missing without opening the view first. */
  async sendMissing(): Promise<void> {
    const catalog = await this.fetchCatalog();
    this.catalog = catalog;
    const sizes = await this.existingSizes();
    const folder = this.settings.folder;
    const { pending } = await import("./catalog");
    const items = pending(catalog, sizes, folder);
    if (!items.length) {
      new Notice("Every book in the library is already on this device.");
      return;
    }
    const downloader = new Downloader(this.app, this.settings.baseUrl, folder, () => {}, (line) => console.log("[kindle-shelf]", line));
    await downloader.run(items);
  }

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<ShelfSettings> | null;
    this.settings = { ...DEFAULTS, ...(stored ?? {}) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}

export function describeTarget(folder: string): string {
  return bookPath(folder, "A Book.mobi");
}

class ShelfSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: KindleShelfPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Kindle Shelf" });
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Open the Kindle's own storage as a vault (Vault switcher → Open folder as vault → pick the KINDLE drive), then send books into its documents folder.",
    });

    new Setting(containerEl)
      .setName("Library URL")
      .setDesc("Where the books come from.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULTS.baseUrl)
          .setValue(this.plugin.settings.baseUrl)
          .onChange(async (value) => {
            this.plugin.settings.baseUrl = value.trim() || DEFAULTS.baseUrl;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Folder on the device")
      .setDesc('Where the .mobi files go, relative to the vault. On a Kindle that is "documents".')
      .addText((text) =>
        text
          .setPlaceholder(DEFAULTS.folder)
          .setValue(this.plugin.settings.folder)
          .onChange(async (value) => {
            this.plugin.settings.folder = value.trim() || DEFAULTS.folder;
            await this.plugin.saveSettings();
            const leaf = this.plugin.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
            if (leaf?.view instanceof ShelfView) await leaf.view.render();
          })
      );
  }
}
