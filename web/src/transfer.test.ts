import { afterEach, describe, expect, it, vi } from "vitest";
import { FileTransfer, type Transfers } from "./transfer";
import {
  CHUNK_SIZE,
  MAX_TOTAL_SIZE,
  MAX_RELAY_SIZE,
  MAX_FILES,
  HIGH_WATER,
  dropLimit,
  type ConnectionRoute,
} from "./protocol";

// The mocked boundary is the browser's ordered RTCDataChannel, not transfer internals.
class Channel extends EventTarget {
  readyState = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType = "arraybuffer";
  onmessage: ((event: MessageEvent) => void) | null = null;
  peer?: Channel;
  sent: unknown[] = [];
  send(data: string | ArrayBuffer) {
    this.sent.push(data);
    queueMicrotask(() =>
      this.peer?.onmessage?.(new MessageEvent("message", { data })),
    );
  }
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});
function pair() {
  const a = new Channel();
  const b = new Channel();
  a.peer = b;
  b.peer = a;
  let senderState: Transfers = {};
  let receiverState: Transfers = {};
  const failure = vi.fn();
  const sender = new FileTransfer(
    a as unknown as RTCDataChannel,
    (s) => {
      senderState = s;
    },
    failure,
  );
  const receiver = new FileTransfer(
    b as unknown as RTCDataChannel,
    (s) => {
      receiverState = s;
    },
    failure,
  );
  cleanups.push(() => {
    sender.dispose();
    receiver.dispose();
  });
  return {
    a,
    b,
    sender,
    receiver,
    failure,
    sent: () => senderState.outgoing,
    completed: () => receiverState.completed,
    received: () => receiverState.incoming ?? receiverState.completed,
  };
}

describe("file-transfer protocol", () => {
  it.each([0, 7, CHUNK_SIZE * 3 + 13])(
    "transfers %i bytes exactly, only after acceptance",
    async (size) => {
      const p = pair();
      const bytes = Uint8Array.from({ length: size }, (_, n) => n % 251);
      const blobs: Blob[] = [];
      vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
        blobs.push(blob as Blob);
        return "blob:test";
      });
      p.sender.offer([new File([bytes], "hello.bin")]);
      await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
      expect(p.a.sent.filter((m) => m instanceof ArrayBuffer)).toHaveLength(0);
      p.receiver.accept();
      await vi.waitFor(() => expect(p.sent()?.status).toBe("ready"));
      expect(p.received()).toMatchObject({
        status: "ready",
        name: "hello.bin",
        progress: 1,
      });
      expect(new Uint8Array(await blobs[0].arrayBuffer())).toEqual(bytes);
      expect(p.failure).not.toHaveBeenCalled();
    },
  );
  it("transfers a mixed stack in order, including empty files and partial chunk tails", async () => {
    const p = pair();
    const originals = [
      new File([], "empty-first"),
      new File([new Uint8Array(CHUNK_SIZE + 7).fill(42)], "binary"),
      new File([], "empty-middle"),
      new File(["你好"], "unicode.txt"),
      new File([], "empty-last"),
    ];
    p.sender.offer(originals);
    await vi.waitFor(() => expect(p.received()?.files).toHaveLength(5));
    expect(p.a.sent.filter((m) => m instanceof ArrayBuffer)).toHaveLength(0);
    p.receiver.accept();
    await vi.waitFor(() => expect(p.sent()?.status).toBe("ready"));
    for (const [index, file] of p.completed()!.files.entries()) {
      expect(file.name).toBe(originals[index].name);
      expect(await file.blob!.arrayBuffer()).toEqual(
        await originals[index].arrayBuffer(),
      );
    }
    expect(p.failure).not.toHaveBeenCalled();
  });
  it("rejects empty, oversized and too-many-file stacks before signaling", () => {
    const p = pair();
    expect(() => p.sender.offer([])).toThrow();
    expect(() =>
      p.sender.offer(
        Array.from({ length: MAX_FILES + 1 }, () => new File([], "empty")),
      ),
    ).toThrow("20 files");
    const large = new File([], "large");
    Object.defineProperty(large, "size", { value: MAX_TOTAL_SIZE });
    expect(() => p.sender.offer([large, new File(["x"], "small")])).toThrow(
      "100 MB in total",
    );
    expect(p.a.sent).toHaveLength(0);
  });
  it.each<ConnectionRoute>(["direct", "relay", "checking"])(
    "enforces the %s drop limit before offering any files",
    async (route) => {
      const p = pair();
      const file = new File([], "at-limit");
      Object.defineProperty(file, "size", { value: dropLimit(route) });
      expect(() =>
        p.sender.offer([file, new File(["x"], "extra")], route),
      ).toThrow("MB in total");
      expect(p.a.sent).toHaveLength(0);
      p.sender.offer([file], route);
      await vi.waitFor(() => expect(p.received()?.size).toBe(dropLimit(route)));
      expect(p.failure).not.toHaveBeenCalled();
    },
  );
  it("rechecks the receiver's route before consent without discarding completed files", async () => {
    const p = pair();
    p.sender.offer([new File(["keep"], "keep.txt")]);
    await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
    p.receiver.accept();
    await vi.waitFor(() => expect(p.sent()?.status).toBe("ready"));
    const completed = p.completed();
    const large = new File([], "large");
    Object.defineProperty(large, "size", { value: MAX_RELAY_SIZE + 1 });
    const slice = vi.spyOn(large, "slice");
    p.sender.offer([large], "direct");
    await vi.waitFor(() => expect(p.received()?.name).toBe("large"));
    expect(() => p.receiver.accept("relay")).toThrow("100 MB");
    expect(() => p.receiver.accept("checking")).toThrow("100 MB");
    expect(p.received()?.status).toBe("offered");
    expect(p.completed()).toBe(completed);
    expect(slice).not.toHaveBeenCalled();
    // Once accepted as direct, receiving is bounded by the accepted manifest,
    // not a later route sample. Hold data in backpressure rather than allocating it.
    p.a.bufferedAmount = HIGH_WATER + 1;
    p.receiver.accept("direct");
    await vi.waitFor(() => expect(p.sent()?.status).toBe("transferring"));
    expect(p.received()?.status).toBe("transferring");
    expect(p.completed()).toBeUndefined();
  });
  it("does not apply delayed consent to a replacement offer, even with a reused ID", async () => {
    const p = pair();
    const sendOffer = (name: string) =>
      p.a.send(
        JSON.stringify({
          type: "offer_files",
          id: "same-id",
          files: [{ name, size: 0, mime: "" }],
        }),
      );
    sendOffer("first");
    await vi.waitFor(() => expect(p.received()?.name).toBe("first"));
    const first = p.received();
    p.receiver.decline();
    sendOffer("second");
    await vi.waitFor(() => expect(p.received()?.name).toBe("second"));
    p.receiver.accept("direct", first);
    expect(p.received()?.status).toBe("offered");
    expect(
      p.b.sent.map((message) => JSON.parse(message as string).type),
    ).not.toContain("accept");
  });
  it("cancels a stack during backpressure without sending its remaining files", async () => {
    const p = pair();
    const send = p.a.send.bind(p.a);
    vi.spyOn(p.a, "send").mockImplementation((data) => {
      send(data);
      if (data instanceof ArrayBuffer) p.a.bufferedAmount = HIGH_WATER + 1;
    });
    p.sender.offer([
      new File([new Uint8Array(CHUNK_SIZE * 3)], "large"),
      new File(["later"], "later"),
    ]);
    await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
    p.receiver.accept();
    await vi.waitFor(() => expect(p.received()?.progress).toBeGreaterThan(0));
    p.receiver.cancel("incoming");
    await vi.waitFor(() => expect(p.sent()?.status).toBe("cancelled"));
    expect(p.a.sent.filter((m) => m instanceof ArrayBuffer)).toHaveLength(1);
    expect(p.completed()).toBeUndefined();
    expect(p.failure).not.toHaveBeenCalled();
  });
  it("declines without sending bytes and allows another offer", async () => {
    const p = pair();
    p.sender.offer([new File(["no"], "first.txt")]);
    await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
    p.receiver.decline();
    await vi.waitFor(() => expect(p.sent()?.status).toBe("declined"));
    expect(p.a.sent.filter((m) => m instanceof ArrayBuffer)).toHaveLength(0);
    p.sender.offer([new File(["yes"], "second.txt")]);
    await vi.waitFor(() => expect(p.received()?.name).toBe("second.txt"));
  });
  it("rejects files over the cap without sending an offer", () => {
    const p = pair();
    const file = new File([], "too-big");
    Object.defineProperty(file, "size", { value: MAX_TOTAL_SIZE + 1 });
    expect(() => p.sender.offer([file])).toThrow("100 MB");
    expect(p.a.sent).toHaveLength(0);
  });
  it("cancels an offer on both ends", async () => {
    const p = pair();
    p.sender.offer([new File(["hi"], "hello")]);
    await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
    p.sender.cancel("outgoing");
    await vi.waitFor(() => expect(p.received()?.status).toBe("cancelled"));
    expect(p.sent()?.status).toBe("cancelled");
  });
  it("rejects unsolicited data and incomplete files", async () => {
    const p = pair();
    p.a.send(new ArrayBuffer(1));
    await vi.waitFor(() =>
      expect(p.failure).toHaveBeenCalledWith(
        expect.stringContaining("Unexpected file data"),
      ),
    );
    p.failure.mockClear();
    p.a.send(
      JSON.stringify({
        type: "offer_files",
        id: "x",
        files: [{ size: 5, name: "hi", mime: "" }],
      }),
    );
    await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
    p.receiver.accept();
    p.a.send(JSON.stringify({ type: "end", id: "x" }));
    await vi.waitFor(() =>
      expect(p.failure).toHaveBeenCalledWith(
        expect.stringContaining("incomplete"),
      ),
    );
  });
  it("preserves a completed download when the next offer is declined", async () => {
    const p = pair();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    p.sender.offer([new File(["keep"], "keep.txt")]);
    await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
    p.receiver.accept();
    await vi.waitFor(() => expect(p.sent()?.status).toBe("ready"));
    const url = p.received()?.files[0].url;
    p.sender.offer([new File(["no"], "next.txt")]);
    await vi.waitFor(() => expect(p.received()?.name).toBe("next.txt"));
    p.receiver.decline();
    expect(revoke).not.toHaveBeenCalledWith(url);
    expect(p.completed()?.files[0].url).toBe(url);
    expect(await (await fetch(url!)).text()).toBe("keep");
  });
  it("rejects tiny chunks rather than accumulating unbounded buffer objects", async () => {
    const p = pair();
    p.a.send(
      JSON.stringify({
        type: "offer_files",
        id: "x",
        files: [{ size: CHUNK_SIZE * 2, name: "hi", mime: "" }],
      }),
    );
    await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
    p.receiver.accept();
    p.a.send(new ArrayBuffer(1));
    await vi.waitFor(() =>
      expect(p.failure).toHaveBeenCalledWith(
        expect.stringContaining("Unexpected file data"),
      ),
    );
  });
  it("keeps completed downloads after disconnect and revokes them on disposal", async () => {
    const p = pair();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    p.sender.offer([new File(["keep"], "keep.txt")]);
    await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
    p.receiver.accept();
    await vi.waitFor(() => expect(p.received()?.status).toBe("ready"));
    const url = p.received()?.files[0].url;
    p.receiver.disconnect();
    expect(revoke).not.toHaveBeenCalled();
    expect(p.received()?.files[0].url).toBe(url);
    p.receiver.dispose();
    expect(revoke).toHaveBeenCalledWith(url);
  });
});
