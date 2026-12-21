import { App, normalizePath, requestUrl, TFile } from "obsidian";
import { Book, Series, bookPath, bookUrl, megabytes } from "./catalog";
import { nativeFilesystem, toBase64, toFileUri, vaultRootPath } from "./nativeFs";

export interface Progress {
  done: number;
  total: number;
  bytes: number;
  label: string;
}

/**
 * How much of a book is asked for at once.
 *
 * The WebView is the wrong place to hold a whole book: a 40 MB `requestUrl`
 * response is what closes Obsidian on a phone with nothing in the log. One
 * block in memory, then written before the next is asked for, keeps the peak
 * allocation at this number and makes a dropped block cost one block.
 */
const BLOCK_BYTES = 4 * 1024 * 1024;

/**
 * How many blocks of one book are asked for at the same time.
 *
 * A single sequential stream spends most of its life waiting: on the round
 * trip, on the server, on the next request. The server answers ranged requests
 * independently, so overlapping them multiplies throughput on a high-latency
 * link, and the block being written is always the lowest unfinished one, which
 * keeps the peak allocation at this many blocks rather than a whole book.
 */
const LANE_BLOCKS_DESKTOP = 5;
const LANE_BLOCKS_MOBILE = 3;

/** Books pulled at once. The phone keeps to one: three of them is 40 MB in RAM. */
const LANE_BOOKS_DESKTOP = 3;
const LANE_BOOKS_MOBILE = 1;

/** The platform bridge takes base64, so writes are sliced smaller still. */
const WRITE_SLICE_BYTES = 1024 * 1024;

/**
 * Pulls books from the library server into the vault, a block at a time.
 */
export class Downloader {
  private cancelled = false;
  private announced = false;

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
    for (const file of this.app.vault.getFiles()) {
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
    const queue = [...items];
    const mobile = Boolean(nativeFilesystem());
    const lanes = Math.max(1, Math.min(mobile ? LANE_BOOKS_MOBILE : LANE_BOOKS_DESKTOP, queue.length));
    const lane = async (): Promise<void> => {
      for (;;) {
        if (this.cancelled) return;
        const item = queue.shift();
        if (!item) return;
        const path = bookPath(this.folder, item.book.name);
        this.onProgress({ done, total, bytes, label: item.book.name });
        try {
          const wrote = await this.saveOne(item.series, item.book, path);
          done++;
          bytes += wrote;
          this.onLine(`saved ${path} (${megabytes(wrote)})`);
        } catch (error) {
          this.onLine(`failed ${item.book.name}: ${String((error as Error).message).slice(0, 140)}`);
        }
        this.onProgress({ done, total, bytes, label: item.book.name });
      }
    };
    await Promise.all(Array.from({ length: lanes }, () => lane()));
    this.onProgress({ done, total, bytes, label: this.cancelled ? "stopped" : "finished" });
  }

  /** Removes books from the device, for the ones already read or copied. */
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

  /** One book: ranged blocks in, appended to the vault (or through the platform). */
  private async saveOne(series: Series, book: Book, path: string): Promise<number> {
    const target = normalizePath(path);
    const url = bookUrl(this.baseUrl, series.key, book.name);
    const writer = await this.openWriter(target);
    let received = 0;
    try {
      if (book.size === 0) {
        // No size to divide up, so the file is read until the server stops.
        for (;;) {
          if (this.cancelled) throw new Error("stopped");
          const block = await this.readBlock(url, received, received + BLOCK_BYTES - 1);
          if (!block.byteLength) break;
          await writer.write(block);
          received += block.byteLength;
        }
      } else {
        const lanes = nativeFilesystem() ? LANE_BLOCKS_MOBILE : LANE_BLOCKS_DESKTOP;
        const count = Math.ceil(book.size / BLOCK_BYTES);
        const inFlight = new Map<number, Promise<Uint8Array>>();
        let started = 0;
        // Awaiting the lowest unfinished block keeps the writes in order while
        // every other lane keeps its request open, so the file is assembled
        // exactly as a single stream would have written it.
        while (received < book.size) {
          if (this.cancelled) throw new Error("stopped");
          while (inFlight.size < lanes && started < count) {
            const index = started++;
            const start = index * BLOCK_BYTES;
            const end = Math.min(start + BLOCK_BYTES, book.size) - 1;
            inFlight.set(index, this.readBlock(url, start, end));
          }
          const next = Math.floor(received / BLOCK_BYTES);
          const pending = inFlight.get(next);
          if (!pending) {
            if (!inFlight.size) break;
            continue;
          }
          inFlight.delete(next);
          const block = await pending;
          if (!block.byteLength) break;
          await writer.write(block);
          received += block.byteLength;
        }
      }
      // A short file is worse than no file: the text arrives and the pages after
      // it do not, so the book opens with pictures missing and looks corrupted.
      if (book.size > 0 && received !== book.size) {
        throw new Error(`only ${received} of ${book.size} bytes arrived`);
      }
      await writer.close(received);
    } catch (error) {
      await writer.abort();
      throw error;
    }
    return received;
  }

  /** One range of a book, with a retry so a dropped block is not a dropped book. */
  private async readBlock(url: string, start: number, end: number): Promise<Uint8Array> {
    const wanted = end - start + 1;
    let lastError = "";
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const response = await requestUrl({
          url,
          method: "GET",
          headers: { Range: `bytes=${start}-${end}` },
          throw: false,
        });
        if (response.status === 416) return new Uint8Array(0);
        if (response.status >= 400) {
          lastError = `HTTP ${response.status}`;
        } else if (!response.arrayBuffer || response.arrayBuffer.byteLength === 0) {
          lastError = "empty response";
        } else if (Number.isFinite(wanted) && response.arrayBuffer.byteLength < wanted) {
          // A connection that dies mid-block arrives as a short body, not as an
          // error. Asking again for the same range is the whole recovery.
          lastError = `short block (${response.arrayBuffer.byteLength}/${wanted})`;
        } else {
          return new Uint8Array(response.arrayBuffer);
        }
      } catch (error) {
        lastError = String((error as Error).message || error);
      }
      if (this.cancelled) break;
      await new Promise((resolve) => window.setTimeout(resolve, 600 * attempt));
    }
    throw new Error(lastError || "could not read that block");
  }

  private async openWriter(path: string): Promise<BookWriter> {
    const adapter = this.app.vault.adapter;
    if (await adapter.exists(path)) await adapter.remove(path);

    const filesystem = nativeFilesystem();
    const root = filesystem ? vaultRootPath(adapter) : null;
    if (!this.announced) {
      this.announced = true;
      this.onLine(filesystem && root ? "writing through the platform file API" : "writing through the vault adapter");
    }
    if (filesystem && root) {
      return new NativeWriter(filesystem, adapter, root, path);
    }
    return new AdapterWriter(adapter, path);
  }

  private async ensureFolder(): Promise<void> {
    const folder = normalizePath(this.folder.replace(/^\/+|\/+$/g, ""));
    if (!folder || folder === "/") return;
    if (!(await this.app.vault.adapter.exists(folder))) this.onLine(`creating ${folder}`);
    let at = "";
    for (const part of folder.split("/")) {
      at = at ? `${at}/${part}` : part;
      if (!(await this.app.vault.adapter.exists(at))) await this.app.vault.adapter.mkdir(at);
    }
  }
}

interface BookWriter {
  write(block: Uint8Array): Promise<void>;
  close(bytes: number): Promise<void>;
  abort(): Promise<void>;
}

/** Android/iOS: one chunk in, one chunk appended — no whole-file copy per write. */
class NativeWriter implements BookWriter {
  private queue: Promise<void> = Promise.resolve();
  private failed = false;
  private written = 0;

  constructor(
    private filesystem: { appendFile(options: { path: string; data: string }): Promise<void>; stat(options: { path: string }): Promise<{ size: number }> },
    private adapter: { remove(path: string): Promise<void> },
    root: string,
    private path: string
  ) {
    this.uri = toFileUri(`${root}/${path}`);
  }

  private uri: string;

  write(block: Uint8Array): Promise<void> {
    const next = this.queue.then(async () => {
      if (this.failed) return;
      try {
        for (let at = 0; at < block.byteLength; at += WRITE_SLICE_BYTES) {
          const slice = block.subarray(at, Math.min(at + WRITE_SLICE_BYTES, block.byteLength));
          await this.filesystem.appendFile({ path: this.uri, data: toBase64(slice) });
          this.written += slice.byteLength;
        }
      } catch (error) {
        this.failed = true;
        throw new Error(`the platform would not write the book: ${String((error as Error).message).slice(0, 100)}`);
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  async close(bytes: number): Promise<void> {
    await this.queue;
    if (this.failed) throw new Error("the book could not be written");
    try {
      const stat = await this.filesystem.stat({ path: this.uri });
      if (stat.size < bytes) throw new Error(`the file is ${stat.size} bytes but ${bytes} arrived`);
    } catch (error) {
      if (String((error as Error).message).includes("but")) throw error;
    }
  }

  async abort(): Promise<void> {
    await this.queue.catch(() => undefined);
    try {
      await this.adapter.remove(this.path);
    } catch {
      /* It may never have been created. */
    }
  }
}

/** Everywhere else: the vault adapter, one write to create then one per block. */
class AdapterWriter implements BookWriter {
  private queue: Promise<void> = Promise.resolve();
  private failed = false;
  private created = false;

  constructor(
    private adapter: {
      writeBinary(path: string, data: ArrayBuffer): Promise<void>;
      appendBinary(path: string, data: ArrayBuffer): Promise<void>;
      remove(path: string): Promise<void>;
    },
    private path: string
  ) {}

  write(block: Uint8Array): Promise<void> {
    const next = this.queue.then(async () => {
      if (this.failed) return;
      try {
        const buffer = block.buffer.slice(block.byteOffset, block.byteOffset + block.byteLength) as ArrayBuffer;
        if (!this.created) {
          this.created = true;
          await this.adapter.writeBinary(this.path, buffer);
        } else {
          await this.adapter.appendBinary(this.path, buffer);
        }
      } catch (error) {
        this.failed = true;
        throw new Error(`the vault would not write the book: ${String((error as Error).message).slice(0, 100)}`);
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  async close(): Promise<void> {
    await this.queue;
    if (this.failed) throw new Error("the book could not be written");
  }

  async abort(): Promise<void> {
    await this.queue.catch(() => undefined);
    if (!this.created) return;
    try {
      await this.adapter.remove(this.path);
    } catch {
      /* Already gone. */
    }
  }
}

export type { Series, Book };
