import { unzipSync } from "fflate";
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  archiveFilename,
  buildArchive,
  createArchive,
  uniqueArchiveNames,
  validateArchiveFiles,
} from "./archive";
import { MAX_FILES, MAX_TOTAL_SIZE } from "./protocol";

const file = (name: string, content = "") => ({
  name,
  blob: new Blob([content]),
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("ZIP download filenames", () => {
  it("uses zero-padded local date and time, without filesystem-unsafe separators", () => {
    expect(archiveFilename(new Date(2026, 0, 2, 3, 4, 5))).toBe(
      "mochi-2026-01-02_03-04-05.zip",
    );
    expect(archiveFilename(new Date(2026, 11, 31, 23, 59, 58))).toBe(
      "mochi-2026-12-31_23-59-58.zip",
    );
  });

  it("defaults to the current time and distinguishes drops made seconds apart", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 4, 31, 14, 32, 8));
    expect(archiveFilename()).toBe("mochi-2026-05-31_14-32-08.zip");
    vi.advanceTimersByTime(1000);
    expect(archiveFilename()).toBe("mochi-2026-05-31_14-32-09.zip");
  });
});

describe("local ZIP", () => {
  it("preserves bytes, Unicode names, and empty files in a real archive", async () => {
    const bytes = new Uint8Array([0, 255, 128, 10, 13]);
    const zip = await buildArchive([
      { name: "日本語.bin", blob: new Blob([bytes]) },
      file("empty.txt"),
      file("hello.txt", "héllo 🌍"),
      file("__proto__", "safe"),
    ]);
    const entries = unzipSync(zip);
    expect(entries["日本語.bin"]).toEqual(bytes);
    expect(entries["empty.txt"]).toHaveLength(0);
    expect(new TextDecoder().decode(entries["hello.txt"])).toBe("héllo 🌍");
    // Verify the special key by filtering during extraction too.
    let found = false;
    unzipSync(zip, {
      filter: (entry) => {
        if (entry.name === "___proto__") found = true;
        return true;
      },
    });
    expect(found).toBe(true);
    expect(Object.keys(unzipSync(await buildArchive([])))).toEqual([]);
  });

  it("reads large Blobs in bounded pieces when whole-Blob reads fail", async () => {
    const bytes = Uint8Array.from(
      { length: 5 * 1024 * 1024 + 7 },
      (_, index) => index % 251,
    );
    const arrayBuffer = Blob.prototype.arrayBuffer;
    vi.spyOn(Blob.prototype, "arrayBuffer").mockImplementation(function (
      this: Blob,
    ) {
      if (this.size > 4 * 1024 * 1024)
        return Promise.reject(
          new DOMException("Read buffer exceeded", "NotReadableError"),
        );
      return arrayBuffer.call(this);
    });
    const entries = unzipSync(
      await buildArchive([{ name: "large.bin", blob: new Blob([bytes]) }]),
    );
    expect(Buffer.from(entries["large.bin"]).equals(Buffer.from(bytes))).toBe(
      true,
    );
  });

  it("reserves existing suffixes and avoids case-insensitive overwrites", async () => {
    const names = ["a.txt", "a.txt", "a (2).txt", "A.TXT", "a (3).txt"];
    const unique = uniqueArchiveNames(names);
    expect(unique[2]).toBe("a (2).txt");
    expect(new Set(unique.map((name) => name.toLowerCase())).size).toBe(
      names.length,
    );
    const entries = unzipSync(
      await buildArchive(names.map((name, i) => file(name, String(i)))),
    );
    unique.forEach((name, i) =>
      expect(new TextDecoder().decode(entries[name])).toBe(String(i)),
    );
  });

  it("flattens unsafe names and bounds UTF-8 names including suffixes", () => {
    const names = uniqueArchiveNames([
      "../../x",
      "\\root\\x",
      ".",
      "..",
      "",
      "CON.txt",
      "a\u0000b",
      "日".repeat(255),
      "日".repeat(255),
    ]);
    for (const name of names) {
      expect(name).not.toMatch(/[\\/\u0000]/);
      expect(name).not.toMatch(/^\.*$/);
      expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(255);
    }
    expect(new Set(names).size).toBe(names.length);
  });

  it("validates count and size boundaries without allocating 250 MiB", async () => {
    const blob = new Blob();
    Object.defineProperty(blob, "size", { value: MAX_TOTAL_SIZE });
    expect(() => validateArchiveFiles([{ name: "big", blob }])).not.toThrow();
    expect(() =>
      validateArchiveFiles([{ name: "big", blob }, file("extra", "x")]),
    ).toThrow("large");
    expect(() =>
      validateArchiveFiles(
        Array.from({ length: MAX_FILES }, () => file("empty")),
      ),
    ).not.toThrow();
    await expect(
      buildArchive(Array.from({ length: MAX_FILES + 1 }, () => file("empty"))),
    ).rejects.toThrow("many");
    const mismatch = new Blob(["x"]);
    Object.defineProperty(mismatch, "size", { value: 2 });
    await expect(
      buildArchive([{ name: "bad", blob: mismatch }]),
    ).rejects.toThrow("size");
  });
});

describe("worker lifecycle", () => {
  class FakeWorker {
    static last: FakeWorker;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessageerror: (() => void) | null = null;
    terminate = vi.fn();
    postMessage = vi.fn();
    constructor() {
      FakeWorker.last = this;
    }
  }
  it("returns a ZIP Blob and terminates on success", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const promise = createArchive([file("a")], new AbortController().signal);
    FakeWorker.last.onmessage!({ data: new ArrayBuffer(2) });
    const blob = await promise;
    expect(blob.type).toBe("application/zip");
    expect(blob.size).toBe(2);
    expect(FakeWorker.last.terminate).toHaveBeenCalledOnce();
  });
  it.each(["abort", "error", "messageerror", "deadline"])(
    "terminates on %s",
    async (reason) => {
      vi.useFakeTimers();
      vi.stubGlobal("Worker", FakeWorker);
      const controller = new AbortController();
      const promise = createArchive([], controller.signal);
      const rejected = expect(promise).rejects.toThrow();
      if (reason === "abort") controller.abort();
      if (reason === "error") FakeWorker.last.onerror!();
      if (reason === "messageerror") FakeWorker.last.onmessageerror!();
      if (reason === "deadline") vi.advanceTimersByTime(120_000);
      await rejected;
      expect(FakeWorker.last.terminate).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it("rejects pre-aborted requests without starting a worker", async () => {
    const worker = vi.fn();
    vi.stubGlobal("Worker", worker);
    await expect(createArchive([], AbortSignal.abort())).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(worker).not.toHaveBeenCalled();
  });
});
