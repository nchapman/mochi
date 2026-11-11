import { describe, expect, it } from "vitest";
import {
  HIGH_WATER,
  MAX_FILE_SIZE,
  formatBytes,
  formatCode,
  normalizeCode,
  parseControl,
  safeFilename,
  waitForBuffer,
} from "./protocol";

describe("transfer boundary validation", () => {
  const offer = {
    type: "offer",
    id: "a-1",
    name: "hello.txt",
    size: 12,
    mime: "text/plain",
  };
  it("accepts a normal file and an empty file", () => {
    expect(parseControl(JSON.stringify(offer))).toEqual(offer);
    expect(parseControl(JSON.stringify({ ...offer, size: 0 }))).toMatchObject({
      size: 0,
    });
  });
  it.each([-1, 1.5, MAX_FILE_SIZE + 1, Number.MAX_SAFE_INTEGER, "12", null])(
    "rejects invalid file sizes: %s",
    (size) => {
      expect(() => parseControl(JSON.stringify({ ...offer, size }))).toThrow();
    },
  );
  it.each([
    null,
    [],
    { type: "wat", id: "a" },
    { ...offer, id: "../bad" },
    { ...offer, name: "" },
    { ...offer, mime: null },
  ])("rejects malformed metadata: %s", (message) => {
    expect(() => parseControl(JSON.stringify(message))).toThrow();
  });
  it("bounds control-message memory", () =>
    expect(() => parseControl(" ".repeat(4097))).toThrow("oversized"));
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
