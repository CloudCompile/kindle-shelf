import { ItemView, WorkspaceLeaf, setIcon } from "obsidian";
import type KindleShelfPlugin from "./main";
import { Book, Series, megabytes, pending, sizeOf } from "./catalog";
import { Downloader } from "./downloader";

export const VIEW_TYPE = "kindle-shelf";

export class ShelfView extends ItemView {
  private status = "";
  private log: string[] = [];
  private progress = { done: 0, total: 0, bytes: 0, label: "" };
  private chosen = new Set<string>();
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
    await this.render();
  }

  private host(): HTMLElement {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass("kindle-shelf");
    return container;
  }

  async render(): Promise<void> {
    const host = this.host();
    const bar = host.createDiv({ cls: "ks-bar" });
    const title = bar.createDiv({ cls: "ks-title" });
    title.createSpan({ text: "Kindle Shelf" });
    title.createSpan({ text: this.plugin.settings.baseUrl, cls: "ks-url" });

    const actions = bar.createDiv({ cls: "ks-actions" });
    const refresh = actions.createEl("button", { text: "Refresh" });
    refresh.onclick = () => void this.refresh();
    const missing = actions.createEl("button", { text: "Download missing" });
    missing.onclick = () => void this.download(pending(this.plugin.catalog, this.known, this.plugin.settings.folder));
    const chosen = actions.createEl("button", { text: "Download selected" });
    chosen.onclick = () => void this.downloadSelected();
    const clear = actions.createEl("button", { text: "Clear selection" });
    clear.onclick = () => {
      this.chosen.clear();
      void this.render();
    };
    if (this.running) {
      const stop = actions.createEl("button", { text: "Stop" });
      stop.onclick = () => {
        this.downloader?.cancel();
        this.running = false;
        this.status = "stopping after this book";
        void this.render();
      };
    }

    if (this.status) host.createDiv({ cls: "ks-status", text: this.status });

    if (!this.plugin.catalog.series.length) {
      host.createDiv({ cls: "ks-empty", text: "Nothing loaded yet. Press Refresh." });
      return;
    }

    const sizes = this.known = await this.plugin.existingSizes();
    const folder = this.plugin.settings.folder.replace(/^\/+|\/+$/g, "");
    const list = host.createDiv({ cls: "ks-list" });
    for (const series of this.plugin.catalog.series) {
      const card = list.createDiv({ cls: "ks-series" });
      const head = card.createDiv({ cls: "ks-head" });
      const have = series.books.filter((book) => sizes.has(`${folder ? folder + "/" : ""}${book.name.replace(/[\\/:*?"<>|]/g, "-").trim()}`)).length;
      const label = head.createSpan({ cls: "ks-name", text: series.title });
      head.createSpan({ cls: "ks-count", text: `${have}/${series.books.length} on device` });
      const pick = head.createEl("button", { text: "Send series" });
      pick.onclick = () =>
        void this.download(
          pending({ series: [series] }, new Map(), this.plugin.settings.folder).map((item) => ({ series, book: item.book }))
        );

      const books = card.createDiv({ cls: "ks-books" });
      for (const book of series.books) {
        const row = books.createDiv({ cls: "ks-book" });
        const box = row.createEl("input", { type: "checkbox" });
        const id = `${series.key}/${book.name}`;
        box.checked = this.chosen.has(id);
        box.onchange = () => {
          if (box.checked) this.chosen.add(id);
          else this.chosen.delete(id);
        };
        row.createSpan({ text: book.name, cls: "ks-book-name" });
        row.createSpan({ text: megabytes(book.size), cls: "ks-book-size" });
      }
    }

    if (this.log.length) {
      const logBox = host.createDiv({ cls: "ks-log" });
      for (const line of this.log.slice(-40)) logBox.createDiv({ text: line });
    }
  }

  private known = new Map<string, number>();

  async refresh(): Promise<void> {
    this.status = "asking the library for its catalog…";
    await this.render();
    try {
      this.plugin.catalog = await this.plugin.fetchCatalog();
      this.known = await this.plugin.existingSizes();
      this.status = `${this.plugin.catalog.series.length} series, ${sizeOf(this.plugin.catalog.series.flatMap((s: Series) => s.books.map((book: Book) => ({ book }))))} in total`;
    } catch (error) {
      this.status = `could not reach the library: ${String((error as Error).message).slice(0, 160)}`;
    }
    await this.render();
  }

  async downloadSelected(): Promise<void> {
    const items: { series: Series; book: Book }[] = [];
    for (const series of this.plugin.catalog.series) {
      for (const book of series.books) {
        if (this.chosen.has(`${series.key}/${book.name}`)) items.push({ series, book });
      }
    }
    if (!items.length) {
      this.status = "nothing selected";
      await this.render();
      return;
    }
    await this.download(items);
  }

  async download(items: { series: Series; book: Book }[]): Promise<void> {
    if (!items.length) {
      this.status = "everything in the library is already on this device";
      await this.render();
      return;
    }
    if (this.running) return;
    this.running = true;
    this.log = [];
    this.downloader = new Downloader(
      this.app,
      this.plugin.settings.baseUrl,
      this.plugin.settings.folder,
      (progress) => {
        this.progress = progress;
        this.status = `${progress.done}/${progress.total} books · ${megabytes(progress.bytes)} · ${progress.label}`;
        const bar = this.containerEl.querySelector(".ks-status");
        if (bar) bar.textContent = this.status;
      },
      (line) => {
        this.log.push(line);
      }
    );
    const started = Date.now();
    await this.downloader.run(items);
    this.running = false;
    const minutes = ((Date.now() - started) / 60000).toFixed(1);
    this.status = `${this.progress.done}/${this.progress.total} books, ${megabytes(this.progress.bytes)} in ${minutes} min`;
    this.known = await this.plugin.existingSizes();
    this.chosen.clear();
    await this.render();
  }

  /** Settings changed under us; redraw. */
  async refreshSettings(): Promise<void> {
    this.known = await this.plugin.existingSizes();
    await this.render();
  }

  statusIcon(button: HTMLElement): void {
    setIcon(button, "download");
  }
}
