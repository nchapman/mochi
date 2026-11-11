import { describe, expect, it } from "vitest";
import {
  HIGH_WATER,
  MAX_TOTAL_SIZE,
  MAX_FILES,
  formatBytes,
  formatCode,
  normalizeCode,
  parseControl,
  safeFilename,
  waitForBuffer,
} from "./protocol";

describe("transfer boundary validation", () => {
  const file = { name: "hello.txt", size: 12, mime: "text/plain" };
  const offer = { type: "offer_files", id: "a-1", files: [file] };
  it("accepts a normal file and an empty file", () => {
    expect(parseControl(JSON.stringify(offer))).toEqual(offer);
    expect(
      parseControl(JSON.stringify({ ...offer, files: [{ ...file, size: 0 }] })),
    ).toMatchObject({
      files: [{ ...file, size: 0 }],
    });
  });
  it.each([-1, 1.5, MAX_TOTAL_SIZE + 1, Number.MAX_SAFE_INTEGER, "12", null])(
    "rejects invalid file sizes: %s",
    (size) => {
      expect(() =>
        parseControl(JSON.stringify({ ...offer, files: [{ ...file, size }] })),
      ).toThrow();
    },
  );
  it.each([
    null,
    [],
    { type: "wat", id: "a" },
    { ...offer, id: "../bad" },
    { ...offer, files: [{ ...file, name: "" }] },
    { ...offer, files: [{ ...file, mime: null }] },
    { ...offer, files: [] },
    { ...offer, files: [null] },
    { ...offer, files: Array(MAX_FILES + 1).fill(file) },
  ])("rejects malformed metadata: %s", (message) => {
    expect(() => parseControl(JSON.stringify(message))).toThrow();
  });
  it("bounds control-message memory", () =>
    expect(() => parseControl(" ".repeat(16 * 1024 + 1))).toThrow("oversized"));
  it("bounds the entire stack, not just individual files", () => {
    expect(() =>
      parseControl(
        JSON.stringify({
          ...offer,
          files: [
            { ...file, size: MAX_TOTAL_SIZE },
            { ...file, size: 1 },
          ],
        }),
      ),
    ).toThrow("250 MB in total");
    expect(
      parseControl(
        JSON.stringify({
          ...offer,
          files: Array(MAX_FILES).fill({ ...file, size: 0 }),
        }),
      ),
    ).toMatchObject({ files: expect.arrayContaining([{ ...file, size: 0 }]) });
  });
  it("asks older clients to refresh rather than misinterpreting their data", () => {
    expect(() =>
      parseControl(JSON.stringify({ type: "offer", id: "old", ...file })),
    ).toThrow("Refresh both pages");
  });
  it("makes received filenames safe without rendering them", () => {
    expect(safeFilename("../../hello\u0000.txt")).toBe(".._.._hello_.txt");
    expect(safeFilename("..")).toBe("file");
    expect(safeFilename("a".repeat(300))).toHaveLength(255);
  });
  it("normalizes code separators but does not silently discard bad characters", () => {
    expect(normalizeCode("abcde-fghjk ")).toBe("ABCDEFGHJK");
    expect(normalizeCode("abc!")).toBe("ABC!");
    expect(formatCode("0123456789")).toBe("01234-56789");
    expect(formatBytes(1024)).toBe("1.0 KB");
  });
});

describe("data-channel backpressure", () => {
  function channel() {
    return Object.assign(new EventTarget(), {
      bufferedAmount: HIGH_WATER + 1,
      readyState: "open",
    }) as unknown as RTCDataChannel;
  }
  it("resumes when the send buffer drains", async () => {
    const c = channel();
    const waiting = waitForBuffer(c, new AbortController().signal);
    c.dispatchEvent(new Event("bufferedamountlow"));
    await expect(waiting).resolves.toBeUndefined();
  });
  it("rejects when a blocked transfer is cancelled", async () => {
    const abort = new AbortController();
    const waiting = waitForBuffer(channel(), abort.signal);
    abort.abort();
    await expect(waiting).rejects.toThrow("stopped");
  });
  it("rejects when the peer disconnects during backpressure", async () => {
    const c = channel();
    const waiting = waitForBuffer(c, new AbortController().signal);
    c.dispatchEvent(new Event("close"));
    await expect(waiting).rejects.toThrow("stopped");
  });
});
