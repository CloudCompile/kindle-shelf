// Talking to the library server, and the pure bits worth testing on their own.

export interface Book {
  name: string;
  size: number;
}

export interface Series {
  key: string;
  title: string;
  romaji: string | null;
  books: Book[];
}

export interface Catalog {
  series: Series[];
}

/** The server answers with a base path ("/library") plus the series list. */
export function parseCatalog(raw: unknown, baseUrl: string): Catalog {
  if (!raw || typeof raw !== "object") throw new Error("the library sent no catalog");
  const payload = raw as { series?: unknown };
  if (!Array.isArray(payload.series)) throw new Error("the library sent no series list");
  const series: Series[] = [];
  for (const item of payload.series) {
    const entry = item as { key?: unknown; title?: unknown; romaji?: unknown; books?: unknown };
    if (typeof entry.key !== "string" || typeof entry.title !== "string" || !Array.isArray(entry.books)) continue;
    const books: Book[] = [];
    for (const book of entry.books) {
      const one = book as { name?: unknown; size?: unknown };
      if (typeof one.name !== "string") continue;
      books.push({ name: one.name, size: typeof one.size === "number" ? one.size : 0 });
    }
    if (books.length) {
      series.push({
        key: entry.key,
        title: entry.title,
        romaji: typeof entry.romaji === "string" && entry.romaji !== entry.title ? entry.romaji : null,
        books,
      });
    }
  }
  if (!series.length) throw new Error(`no series at ${baseUrl}`);
  return { series };
}

export function catalogUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/catalog`;
}

export function bookUrl(baseUrl: string, seriesKey: string, name: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/book/${encodeURIComponent(seriesKey)}/${encodeURIComponent(name)}`;
}

/** A vault path for one book, keeping the name the Kindle expects to show. */
export function bookPath(folder: string, name: string): string {
  const clean = name.replace(/[\\/:*?"<>|]/g, "-").trim();
  const prefix = folder.replace(/^\/+|\/+$/g, "");
  return prefix ? `${prefix}/${clean}` : clean;
}

export function megabytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

/** Books already on the device at the same size are left alone. */
export function pending(catalog: Catalog, existing: Map<string, number>, folder: string): { series: Series; book: Book }[] {
  const out: { series: Series; book: Book }[] = [];
  for (const series of catalog.series) {
    for (const book of series.books) {
      const path = bookPath(folder, book.name);
      const have = existing.get(path);
      if (have !== undefined && (book.size === 0 || have === book.size)) continue;
      out.push({ series, book });
    }
  }
  return out;
}

/** Sends one series, or everything the device doesn't have yet. */
export function sizeOf(items: { book: Book }[]): number {
  return items.reduce((total, item) => total + item.book.size, 0);
}

/** The vault paths for a selection, for deleting what the device already has. */
export function pathsFor(items: { book: Book }[], folder: string): string[] {
  return items.map((item) => bookPath(folder, item.book.name));
}
