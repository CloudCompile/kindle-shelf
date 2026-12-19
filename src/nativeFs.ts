/**
 * Native file access on Android and iOS.
 *
 * Obsidian's mobile adapter cannot append: every `appendBinary` re-reads the
 * whole file and writes it out again, so a 40 MB book is copied once per block
 * and the app is reaped once those copies stop fitting. Capacitor's Filesystem
 * plugin appends through the platform's own file API — one chunk in, one chunk
 * on disk — and accepts absolute paths.
 *
 * Everything here is optional: with no plugin, or no absolute vault path, the
 * caller keeps using the adapter.
 */

export interface NativeFilesystem {
  appendFile(options: { path: string; data: string }): Promise<void>;
  writeFile(options: { path: string; data: string }): Promise<unknown>;
  deleteFile(options: { path: string }): Promise<void>;
  stat(options: { path: string }): Promise<{ size: number }>;
}

interface CapacitorLike {
  getPlatform?: () => string;
  Plugins?: Record<string, unknown>;
}

export function nativeFilesystem(): NativeFilesystem | null {
  const capacitor = (window as unknown as { Capacitor?: CapacitorLike }).Capacitor;
  if (!capacitor) return null;
  const platform = capacitor.getPlatform?.();
  if (platform && platform !== "android" && platform !== "ios") return null;
  const plugins = capacitor.Plugins ?? {};
  for (const name of ["Filesystem", "CapacitorFilesystem"]) {
    const plugin = plugins[name] as Partial<NativeFilesystem> | undefined;
    if (
      plugin &&
      typeof plugin.appendFile === "function" &&
      typeof plugin.writeFile === "function" &&
      typeof plugin.deleteFile === "function" &&
      typeof plugin.stat === "function"
    ) {
      return plugin as NativeFilesystem;
    }
  }
  return null;
}

/** The vault's absolute root, when the adapter will say it. */
export function vaultRootPath(adapter: unknown): string | null {
  const source = adapter as
    | { getFullPath?: (path: string) => string; getBasePath?: () => string; basePath?: string }
    | null;
  if (!source) return null;
  const candidates: unknown[] = [];
  for (const read of [
    () => source.getFullPath?.(""),
    () => source.getFullPath?.("."),
    () => source.getBasePath?.(),
    () => source.basePath,
  ]) {
    try {
      candidates.push(read());
    } catch {
      /* An adapter without a path is the normal case on mobile. */
    }
  }
  const usable = candidates.filter(
    (candidate): candidate is string =>
      typeof candidate === "string" && (candidate.startsWith("/") || candidate.startsWith("file://"))
  );
  const uri = usable.find((candidate) => candidate.startsWith("file://"));
  if (uri) return uri.replace(/\/+$/, "");
  for (const candidate of usable) return candidate.replace(/\/+$/, "");
  return null;
}

/** `file://` form of a path, which is what the platform plugin wants. */
export function toFileUri(absolute: string): string {
  if (absolute.startsWith("file://")) {
    const encoded = absolute
      .slice("file://".length)
      .split("/")
      .map((segment) => segment.replace(/%(?![0-9A-Fa-f]{2})/g, "%25").replace(/[#?]/g, (char) => encodeURIComponent(char)))
      .join("/");
    return `file://${encoded}`;
  }
  const segments = absolute.split("/").map((segment) => encodeURIComponent(segment));
  return `file://${segments.join("/")}`;
}

/** Base64 for a chunk, built in slices so the WebView never holds one big string. */
export function toBase64(data: Uint8Array): string {
  const slice = 0x8000;
  let binary = "";
  for (let at = 0; at < data.length; at += slice) {
    binary += String.fromCharCode(...data.subarray(at, Math.min(at + slice, data.length)));
  }
  return btoa(binary);
}
