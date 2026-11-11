import { zipSync, type Zippable } from "fflate";
import { MAX_FILES, MAX_TOTAL_SIZE, safeFilename } from "./protocol";

export type ArchiveFile = { name: string; blob: Blob };

/** Use the receiver's local time in a sortable, filesystem-safe filename. */
export function archiveFilename(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join("-");
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(pad)
    .join("-");
  return `mochi-${day}_${time}.zip`;
}

/** Also called inside the worker: neither boundary trusts the other's input. */
export function validateArchiveFiles(files: ArchiveFile[]): void {
  if (!Array.isArray(files) || files.length > MAX_FILES)
    throw new Error("Too many files for a ZIP.");
  let total = 0;
  for (const file of files) {
    if (!file || typeof file.name !== "string" || !(file.blob instanceof Blob))
      throw new Error("Invalid ZIP file.");
    const size = file.blob.size;
    if (!Number.isSafeInteger(size) || size < 0)
      throw new Error("Invalid ZIP file size.");
    total += size;
    if (total > MAX_TOTAL_SIZE)
      throw new Error("Files are too large for a ZIP.");
  }
}

/** Flat, portable names, bounded including suffixes; reserve natural names first. */
export function uniqueArchiveNames(names: string[]): string[] {
  const encoder = new TextEncoder();
  const truncate = (text: string, bytes: number) => {
    let result = "";
    let length = 0;
    for (const char of text) {
      const size = encoder.encode(char).length;
      if (length + size > bytes) break;
      result += char;
      length += size;
    }
    return result;
  };
  const clean = names.map((name) => {
    const flat = truncate(safeFilename(name.normalize("NFC")), 255).replace(
      /[. ]+$/g,
      "",
    );
    // fflate also flattens entries into a plain object internally.
    const portable = flat === "__proto__" ? "___proto__" : flat || "file";
    return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(portable)
      ? truncate(`_${portable}`, 255)
      : portable;
  });
  const reserved = new Set(clean.map((name) => name.toLowerCase()));
  const used = new Set<string>();
  return clean.map((name) => {
    let candidate = name;
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 ? truncate(name.slice(dot), 64) : "";
    const stem = dot > 0 ? name.slice(0, dot) : name;
    let index = 2;
    while (
      used.has(candidate.toLowerCase()) ||
      (candidate !== name && reserved.has(candidate.toLowerCase()))
    ) {
      const suffix = ` (${index++})${extension}`;
      candidate = truncate(stem, 255 - encoder.encode(suffix).length) + suffix;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** Synchronous ZIP encoding is only invoked by the worker (or unit tests). */
export async function buildArchive(
  files: ArchiveFile[],
): Promise<Uint8Array<ArrayBuffer>> {
  validateArchiveFiles(files);
  const names = uniqueArchiveNames(files.map((file) => file.name));
  const entries: Zippable = Object.create(null);
  let total = 0;
  for (let index = 0; index < files.length; index++) {
    const blob = files[index].blob;
    total += blob.size;
    if (total > MAX_TOTAL_SIZE) throw new Error("Invalid ZIP file size.");
    const bytes = new Uint8Array(blob.size);
    // WebKit can fail large whole-Blob reads in workers at its deferred-load
    // buffer limit. Small sequential reads keep automatic ZIPs working there.
    const readSize = 4 * 1024 * 1024;
    for (let offset = 0; offset < bytes.length; offset += readSize) {
      const buffer = await blob.slice(offset, offset + readSize).arrayBuffer();
      if (buffer.byteLength !== Math.min(readSize, bytes.length - offset))
        throw new Error("Invalid ZIP file size.");
      bytes.set(new Uint8Array(buffer), offset);
    }
    entries[names[index]] = bytes;
  }
  return zipSync(entries, { level: 0 });
}

export function createArchive(
  files: ArchiveFile[],
  signal: AbortSignal,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("ZIP preparation cancelled.", "AbortError"));
      return;
    }
    validateArchiveFiles(files);
    const worker = new Worker(new URL("./archive.worker.ts", import.meta.url), {
      type: "module",
    });
    const cleanup = () => {
      clearTimeout(deadline);
      signal.removeEventListener("abort", abort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    };
    const fail = (error: Error) => {
      cleanup();
      reject(error);
    };
    const abort = () =>
      fail(new DOMException("ZIP preparation cancelled.", "AbortError"));
    const deadline = setTimeout(
      () => fail(new Error("ZIP preparation timed out. Please retry.")),
      120_000,
    );
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = () => fail(new Error("Could not prepare ZIP."));
    worker.onmessageerror = () =>
      fail(new Error("Could not read ZIP worker response."));
    worker.onmessage = (event: MessageEvent<unknown>) => {
      const result = event.data;
      if (result instanceof ArrayBuffer) {
        cleanup();
        resolve(new Blob([result], { type: "application/zip" }));
      } else {
        fail(new Error("Could not prepare ZIP."));
      }
    };
    try {
      if (signal.aborted) abort();
      else worker.postMessage(files);
    } catch (error) {
      fail(
        error instanceof Error ? error : new Error("Could not prepare ZIP."),
      );
    }
  });
}
