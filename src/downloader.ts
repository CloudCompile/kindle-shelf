import { App, normalizePath, requestUrl, TFile } from "obsidian";
import { Book, Series, bookPath, bookUrl, megabytes } from "./catalog";

export interface Progress {
  done: number;
  total: number;
  bytes: number;
  label: string;
}

/**
 * Pulls books from the library server into the vault. The vault is the point:
 * when it is the Kindle's own storage, opened over the cable, the write lands in
 * `documents/` and the books appear in the device's library with no other app.
 */
export class Downloader {
  private cancelled = false;

  constructor(
    private app: App,
    private baseUrl: string,
    private folder: string,
    private onProgress: (progress: Progress) => void,
    private onLine: (line: string) => void
  ) {}

  cancel(): void {
    this.cancelled = true;
  }

  /** Sizes of the books already sitting in the destination folder. */
  async existing(): Promise<Map<string, number>> {
    const seen = new Map<string, number>();
    const prefix = this.folder.replace(/^\/+|\/+$/g, "");
    const files = this.app.vault.getFiles();
    for (const file of files) {
      if (prefix && !file.path.startsWith(`${prefix}/`)) continue;
      seen.set(normalizePath(file.path), file.stat.size);
    }
    return seen;
  }

  async run(items: { series: Series; book: Book }[]): Promise<void> {
    this.cancelled = false;
    await this.ensureFolder();
    let done = 0;
    let bytes = 0;
    const total = items.length;
    this.onProgress({ done, total, bytes, label: "starting" });
    for (const item of items) {
      if (this.cancelled) break;
      const path = bookPath(this.folder, item.book.name);
      this.onProgress({ done, total, bytes, label: item.book.name });
      try {
        const buffer = await this.fetchBook(bookUrl(this.baseUrl, item.series.key, item.book.name));
        await this.write(path, buffer);
        done++;
        bytes += buffer.byteLength;
        this.onLine(`saved ${path} (${megabytes(buffer.byteLength)})`);
      } catch (error) {
        this.onLine(`failed ${item.book.name}: ${String((error as Error).message).slice(0, 120)}`);
      }
      this.onProgress({ done, total, bytes, label: item.book.name });
    }
    this.onProgress({ done, total, bytes, label: this.cancelled ? "stopped" : "finished" });
  }

  private async fetchBook(url: string): Promise<ArrayBuffer> {
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const response = await requestUrl({ url, method: "GET", throw: false });
        if (response.status >= 400) throw new Error(`HTTP ${response.status}`);
        if (!response.arrayBuffer || response.arrayBuffer.byteLength < 1024) throw new Error("empty response");
        return response.arrayBuffer;
      } catch (error) {
        lastError = error as Error;
        if (this.cancelled) break;
        await new Promise((resolve) => window.setTimeout(resolve, 700 * attempt));
      }
    }
    throw lastError ?? new Error("download failed");
  }

  /** Removes books from the device, for the ones already read. */
  async delete(paths: string[]): Promise<number> {
    let removed = 0;
    for (const path of paths) {
      const target = normalizePath(path);
      try {
        if (await this.app.vault.adapter.exists(target)) {
          await this.app.vault.adapter.remove(target);
          removed++;
        }
      } catch (error) {
        this.onLine(`could not delete ${target}: ${String((error as Error).message).slice(0, 100)}`);
      }
    }
    return removed;
  }

  private async write(path: string, buffer: ArrayBuffer): Promise<void> {
    const target = normalizePath(path);
    const existing = this.app.vault.getAbstractFileByPath(target);
    if (existing instanceof TFile) {
      await this.app.vault.adapter.writeBinary(target, buffer);
      return;
    }
    await this.app.vault.adapter.writeBinary(target, buffer);
  }

  private async ensureFolder(): Promise<void> {
    const folder = normalizePath(this.folder.replace(/^\/+|\/+$/g, ""));
    if (!folder || folder === "/") return;
    const parts = folder.split("/");
    let at = "";
    for (const part of parts) {
      at = at ? `${at}/${part}` : part;
      if (!(await this.app.vault.adapter.exists(at))) await this.app.vault.adapter.mkdir(at);
    }
  }
}
