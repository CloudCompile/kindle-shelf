import { App, ItemView, Modal, Notice, Setting, WorkspaceLeaf } from "obsidian";
import type KindleShelfPlugin from "./main";
import { crumb } from "./main";
import { Book, Series, bookPath, megabytes, pathsFor, pending, sizeOf } from "./catalog";
import { Downloader } from "./downloader";
import { nativeFilesystem, vaultRootPath } from "./nativeFs";

export const VIEW_TYPE = "kindle-shelf";

type Filter = "all" | "missing" | "here";

export class ShelfView extends ItemView {
  private known = new Map<string, number>();
  static announced = false;
  private scanned = false;
  private scanning = false;
  private chosen = new Set<string>();
  /**
   * Series with their book list showing.
   *
   * Not `open`: a view has an `open()` method on its prototype, and an instance
   * field of that name shadows it, which makes Obsidian's own leaf fail with
   * "e.open is not a function" and leave an empty pane behind.
   */
  private expanded = new Set<string>();
  private filter: Filter = "all";
  private search = "";
  private status = "";
  private log: string[] = [];
  private progress = { done: 0, total: 0, bytes: 0, label: "" };
  private running = false;
  private downloader: Downloader | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: KindleShelfPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Kindle Shelf";
  }

  getIcon(): string {
    return "book-open";
  }

  async onOpen(): Promise<void> {
    this.addAction("refresh-cw", "Refresh from the library", () => void this.refresh());
    // A notice is the one place a message always lands, whatever the pane is
    // doing, so it also says which build is running.
    if (!ShelfView.announced) {
      ShelfView.announced = true;
      new Notice(`Kindle Shelf ${this.plugin.manifest.version} opened`);
    }
    this.paint(`Kindle Shelf ${this.plugin.manifest.version} is loading…`);
    await crumb(this.app, "view onOpen");
    await this.render();
    await crumb(this.app, `view drawn, ${this.containerEl.querySelectorAll(".ks-card").length} cards`);
  }

  /** Plain text straight into the pane, independent of the stylesheet. */
  private paint(text: string): void {
    const target = (this.contentEl ?? this.containerEl) as HTMLElement;
    const line = target.createDiv({ text });
    line.setCssStyles({ padding: "18px 20px", opacity: "0.75" });
    window.setTimeout(() => line.remove(), 4000);
  }

  /** A failure to draw is shown in the pane, never swallowed into a blank tab. */
  private failure(error: unknown): void {
    console.error("[kindle-shelf] render failed", error);
    let host: HTMLElement | null = null;
    try {
      host = this.host();
    } catch {
      host = this.containerEl;
    }
    host.setCssStyles({ padding: "16px 20px" });
    host.createEl("h3", { text: "Kindle Shelf could not draw itself" });
    host.createEl("pre", { text: String((error as Error)?.message ?? error).slice(0, 600), cls: "ks-error" });
    host.createEl("p", { text: "Open the developer console for the full trace, then press Refresh here." });
  }

  /**
   * The pane's content element.
   *
   * `contentEl` is the documented handle, but it is missing on older builds, and
   * a leaf constructed outside the workspace has no second child at all, so the
   * fallbacks run most-specific first and never return undefined.
   */
  private host(): HTMLElement {
    const container = (this.contentEl ??
      (this.containerEl.children[1] as HTMLElement | undefined) ??
      this.containerEl) as HTMLElement;
    container.empty();
    container.addClass("ks");
    return container;
  }

  private folder(): string {
    return this.plugin.settings.folder.replace(/^\/+|\/+$/g, "");
  }

  private onDevice(book: Book): boolean {
    return this.known.has(bookPath(this.folder(), book.name));
  }

  private visible(): Series[] {
    const needle = this.search.trim().toLowerCase();
    return this.plugin.catalog.series.filter((series) => {
      if (needle && !`${series.title} ${series.romaji ?? ""}`.toLowerCase().includes(needle)) return false;
      if (this.filter === "missing" && series.books.every((book) => this.onDevice(book))) return false;
      if (this.filter === "here" && !series.books.some((book) => this.onDevice(book))) return false;
      return true;
    });
  }

  async render(): Promise<void> {
    try {
      await this.draw();
    } catch (error) {
      await crumb(this.app, `draw failed: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      this.failure(error);
    }
  }

  private async draw(): Promise<void> {
    const host = this.host();
    if (!this.scanned) void this.scan();

    const head = host.createDiv({ cls: "ks-head" });
    const left = head.createDiv({ cls: "ks-headline" });
    left.createDiv({ cls: "ks-title", text: "Kindle Shelf" });
    const root = vaultRootPath(this.app.vault.adapter);
    const native = nativeFilesystem();
    const where = `${this.plugin.settings.folder || "vault root"}${native && root ? " · fast writer" : ""}`;
    left.createDiv({ cls: "ks-sub", text: `${where} · kindle-shelf ${this.plugin.manifest.version}` });

    const controls = head.createDiv({ cls: "ks-controls" });
    const search = controls.createEl("input", { type: "search", placeholder: "Search series", cls: "ks-search" });
    search.value = this.search;
    search.oninput = () => {
      this.search = search.value;
      void this.render();
      const again = this.containerEl.querySelector(".ks-search") as HTMLInputElement | null;
      if (again) {
        again.focus();
        again.setSelectionRange(again.value.length, again.value.length);
      }
    };

    const filters = controls.createDiv({ cls: "ks-filters" });
    for (const [key, label] of [
      ["all", "All"],
      ["missing", "Not on device"],
      ["here", "On device"],
    ] as [Filter, string][]) {
      const chip = filters.createEl("button", { text: label, cls: `ks-chip${this.filter === key ? " is-on" : ""}` });
      chip.onclick = () => {
        this.filter = key;
        void this.render();
      };
    }

    const actions = host.createDiv({ cls: "ks-actions" });
    const missing = pending(this.plugin.catalog, this.known, this.plugin.settings.folder);
    const missingBytes = sizeOf(missing);
    const sendAll = actions.createEl("button", {
      text: missing.length ? `Send everything missing (${missing.length})` : "Everything is on the device",
      cls: "mod-cta",
    });
    sendAll.disabled = !missing.length || this.running;
    sendAll.onclick = () => void this.download(missing);

    const selectMissing = actions.createEl("button", { text: "Select all missing" });
    selectMissing.onclick = () => {
      for (const item of missing) this.chosen.add(`${item.series.key}/${item.book.name}`);
      void this.render();
    };

    const sendChosen = actions.createEl("button", { text: `Download selected (${this.chosen.size})` });
    sendChosen.disabled = !this.chosen.size || this.running;
    sendChosen.onclick = () => void this.downloadSelected();

    const verify = actions.createEl("button", { text: "Verify device" });
    verify.onclick = () => void this.verify();

    const removeChosen = actions.createEl("button", { text: `Delete selected (${this.chosen.size})`, cls: "mod-warning" });
    removeChosen.disabled = !this.chosen.size || this.running;
    removeChosen.onclick = () => void this.deleteSelected();

    if (this.chosen.size) {
      const clear = actions.createEl("button", { text: "Clear selection" });
      clear.onclick = () => {
        this.chosen.clear();
        void this.render();
      };
    }
    if (this.running) {
      const stop = actions.createEl("button", { text: "Stop", cls: "mod-warning" });
      stop.onclick = () => {
        this.downloader?.cancel();
        this.status = "stopping after this book";
        void this.render();
      };
    }

    const bar = host.createDiv({ cls: "ks-progress" });
    const track = bar.createDiv({ cls: "ks-track" });
    const fill = track.createDiv({ cls: "ks-fill" });
    const share = this.progress.total ? this.progress.done / this.progress.total : 0;
    fill.style.width = `${Math.round(share * 100)}%`;
    bar.createDiv({
      cls: "ks-status",
      text:
        this.status ||
        (this.scanned
          ? `${missing.length} of ${this.plugin.catalog.series.reduce((n, s) => n + s.books.length, 0)} books missing · ${megabytes(missingBytes)} to send`
          : "looking through the device for books you already have…"),
    });

    if (!this.plugin.catalog.series.length) {
      host.createDiv({ cls: "ks-empty", text: "Nothing loaded yet. Press Refresh." });
      return;
    }

    const list = host.createDiv({ cls: "ks-list" });
    const shown = this.visible();
    if (!shown.length) list.createDiv({ cls: "ks-empty", text: "No series match that." });

    for (const series of shown) {
      const here = series.books.filter((book) => this.onDevice(book)).length;
      const pendingHere = series.books.filter((book) => !this.onDevice(book));
      const card = list.createDiv({ cls: "ks-card" });

      const row = card.createDiv({ cls: "ks-row" });
      const toggle = row.createDiv({ cls: "ks-toggle" });
      toggle.setText(this.expanded.has(series.key) ? "▾" : "▸");
      toggle.onclick = () => {
        if (this.expanded.has(series.key)) this.expanded.delete(series.key);
        else this.expanded.add(series.key);
        void this.render();
      };

      const name = row.createDiv({ cls: "ks-names" });
      name.createDiv({ cls: "ks-name", text: series.title });
      if (series.romaji) name.createDiv({ cls: "ks-romaji", text: series.romaji });

      const meta = row.createDiv({ cls: "ks-meta" });
      meta.createSpan({ text: `${here}/${series.books.length}` });
      meta.createSpan({ text: megabytes(series.books.reduce((n, book) => n + book.size, 0)) });

      const send = row.createEl("button", { cls: "ks-send", text: pendingHere.length ? `Send ${pendingHere.length}` : "Sent" });
      send.disabled = !pendingHere.length || this.running;
      send.onclick = () => void this.download(pendingHere.map((book) => ({ series, book })));

      const resend = row.createEl("button", { cls: "ks-pick", text: "↻", attr: { "aria-label": `Send ${series.title} again, overwriting what is there` } });
      resend.disabled = this.running;
      resend.onclick = () => void this.download(series.books.map((book) => ({ series, book })), true);

      const pick = row.createEl("button", { cls: "ks-pick", text: this.chosen.has(`${series.key}/all`) ? "Unselect" : "Select" });
      pick.onclick = () => {
        const all = series.books.every((book) => this.chosen.has(`${series.key}/${book.name}`));
        for (const book of series.books) {
          const id = `${series.key}/${book.name}`;
          if (all) this.chosen.delete(id);
          else this.chosen.add(id);
        }
        void this.render();
      };

      if (!this.expanded.has(series.key)) continue;

      const books = card.createDiv({ cls: "ks-books" });
      for (const book of series.books) {
        const line = books.createDiv({ cls: "ks-book" });
        const box = line.createEl("input", { type: "checkbox" });
        const id = `${series.key}/${book.name}`;
        box.checked = this.chosen.has(id);
        box.onchange = () => {
          if (box.checked) this.chosen.add(id);
          else this.chosen.delete(id);
          void this.render();
        };
        line.createSpan({ cls: "ks-book-name", text: book.name.replace(/\.mobi$/i, "") });
        if (this.onDevice(book)) line.createSpan({ cls: "ks-have", text: "on device" });
        line.createSpan({ cls: "ks-book-size", text: megabytes(book.size) });
      }
    }

    if (this.log.length) {
      const box = host.createDiv({ cls: "ks-log" });
      for (const line of this.log.slice(-30)) box.createDiv({ text: line });
    }
  }

  async refresh(): Promise<void> {
    this.status = "asking the library for its catalog…";
    await this.render();
    try {
      this.plugin.catalog = await this.plugin.fetchCatalog();
      const books = this.plugin.catalog.series.reduce((n, s) => n + s.books.length, 0);
      this.status = `${this.plugin.catalog.series.length} series · ${books} books`;
    } catch (error) {
      this.status = `could not reach the library: ${String((error as Error).message).slice(0, 160)}`;
    }
    await this.render();
  }

  /**
   * Counts what is already on the device off the draw path.
   *
   * Walking a vault that now holds a few hundred books is slow enough on a
   * phone — or over the Kindle's MTP mount — that awaiting it here made the tab
   * look like it had failed to open. The pane draws at once and fills the counts
   * in when the walk comes back.
   */
  private async scan(): Promise<void> {
    if (this.scanning) return;
    this.scanning = true;
    try {
      this.known = await this.plugin.existingSizes();
      this.scanned = true;
    } catch (error) {
      console.error("[kindle-shelf] could not scan the vault", error);
    } finally {
      this.scanning = false;
    }
    if (!this.running) await this.render();
  }

  private selectedItems(): { series: Series; book: Book }[] {
    const items: { series: Series; book: Book }[] = [];
    for (const series of this.plugin.catalog.series) {
      for (const book of series.books) {
        if (this.chosen.has(`${series.key}/${book.name}`)) items.push({ series, book });
      }
    }
    return items;
  }

  private makeDownloader(): Downloader {
    return new Downloader(
      this.app,
      this.plugin.settings.baseUrl,
      this.plugin.settings.folder,
      (progress) => {
        this.progress = progress;
        const fill = this.containerEl.querySelector(".ks-fill") as HTMLElement | null;
        if (fill) fill.style.width = `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%`;
        const line = this.containerEl.querySelector(".ks-status") as HTMLElement | null;
        if (line) line.textContent = `${progress.done}/${progress.total} · ${megabytes(progress.bytes)} · ${progress.label}`;
      },
      (line) => {
        this.log.push(line);
        void crumb(this.app, line);
      }
    );
  }

  async downloadSelected(): Promise<void> {
    const items = this.selectedItems();
    if (!items.length) {
      this.status = "nothing selected";
      await this.render();
      return;
    }
    await this.download(items);
  }

  /**
   * Compares what is on the device with what the library says it should be.
   *
   * A phone that saved a book in pieces leaves a file that looks present and
   * opens with pages missing, so the size is the one thing worth checking.
   */
  async verify(): Promise<void> {
    try {
      this.known = await this.plugin.existingSizes();
      this.scanned = true;
    } catch (error) {
      this.status = `could not read the vault: ${String((error as Error)?.message ?? error).slice(0, 120)}`;
      await this.render();
      return;
    }
    const short: string[] = [];
    const absent: string[] = [];
    for (const series of this.plugin.catalog.series) {
      for (const book of series.books) {
        const path = bookPath(this.folder(), book.name);
        const have = this.known.get(path);
        if (have === undefined) absent.push(book.name);
        else if (book.size > 0 && have !== book.size) short.push(`${book.name} (${have} vs ${book.size})`);
      }
    }
    this.log = [];
    for (const line of short.slice(0, 20)) this.log.push(`incomplete: ${line}`);
    for (const line of absent.slice(0, 20)) this.log.push(`missing: ${line}`);
    this.status = short.length
      ? `${short.length} books are incomplete on this device — press ↻ on those series`
      : absent.length
        ? `all ${this.known.size} books on this device are whole; ${absent.length} are not here yet`
        : `every book on this device matches the library`;
    await crumb(this.app, `verify: ${short.length} incomplete, ${absent.length} absent`);
    await this.render();
  }

  async download(items: { series: Series; book: Book }[], force = false): Promise<void> {
    if (!items.length) {
      this.status = "everything in the library is already on this device";
      await this.render();
      return;
    }
    if (this.running) return;
    this.running = true;
    this.log = [];
    this.status = `sending ${items.length} books`;
    await this.render();
    this.downloader = this.makeDownloader();
    const started = Date.now();
    const folder = this.plugin.settings.folder || "the vault root";
    await crumb(this.app, `sending ${items.length} books into ${folder}`);
    try {
      await this.downloader.run(items);
      this.status = `${this.progress.done}/${this.progress.total} books, ${megabytes(this.progress.bytes)} in ${((Date.now() - started) / 60000).toFixed(1)} min`;
      await crumb(this.app, `sent ${this.progress.done}/${this.progress.total} books, ${megabytes(this.progress.bytes)}`);
    } catch (error) {
      // A failure here used to vanish: the button did nothing and the pane said
      // nothing, which reads as the download never starting at all.
      const message = String((error as Error)?.message ?? error).slice(0, 200);
      this.status = `could not write to ${folder}: ${message}`;
      this.log.push(`could not write to ${folder}: ${message}`);
      await crumb(this.app, `download failed: ${message}`);
    } finally {
      this.running = false;
      this.scanned = false;
      void this.scan();
    }
    this.chosen.clear();
    await this.render();
  }

  async deleteSelected(): Promise<void> {
    const items = this.selectedItems();
    const here = items.filter((item) => this.onDevice(item.book));
    if (!here.length) {
      this.status = `${items.length} selected, none of them are on this device`;
      await this.render();
      return;
    }
    const bytes = here.reduce((n, item) => n + item.book.size, 0);
    new ConfirmDelete(this.app, here.length, megabytes(bytes), async () => {
      const downloader = this.makeDownloader();
      const removed = await downloader.delete(pathsFor(here, this.plugin.settings.folder));
      this.status = `deleted ${removed} book${removed === 1 ? "" : "s"}`;
      this.chosen.clear();
      await this.render();
    }).open();
  }
}

/** Deleting books is irreversible, so it always asks first. */
class ConfirmDelete extends Modal {
  constructor(
    app: App,
    private count: number,
    private size: string,
    private onYes: () => Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: `Delete ${this.count} book${this.count === 1 ? "" : "s"}?` });
    contentEl.createEl("p", {
      text: `${this.size} will be removed from this device. The library keeps its copies, so they can be sent again later.`,
    });
    new Setting(contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) =>
        button
          .setButtonText("Delete")
          .setWarning()
          .onClick(async () => {
            this.close();
            await this.onYes();
          })
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
