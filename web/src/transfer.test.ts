import { afterEach, describe, expect, it, vi } from "vitest";
import { FileTransfer, type Transfers } from "./transfer";
import { CHUNK_SIZE, MAX_FILE_SIZE } from "./protocol";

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
      p.sender.offer(new File([bytes], "hello.bin"));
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
  it("declines without sending bytes and allows another offer", async () => {
    const p = pair();
    p.sender.offer(new File(["no"], "first.txt"));
    await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
    p.receiver.decline();
    await vi.waitFor(() => expect(p.sent()?.status).toBe("declined"));
    expect(p.a.sent.filter((m) => m instanceof ArrayBuffer)).toHaveLength(0);
    p.sender.offer(new File(["yes"], "second.txt"));
    await vi.waitFor(() => expect(p.received()?.name).toBe("second.txt"));
  });
  it("rejects files over the cap without sending an offer", () => {
    const p = pair();
    const file = new File([], "too-big");
    Object.defineProperty(file, "size", { value: MAX_FILE_SIZE + 1 });
    expect(() => p.sender.offer(file)).toThrow("100 MB");
    expect(p.a.sent).toHaveLength(0);
  });
  it("cancels an offer on both ends", async () => {
    const p = pair();
    p.sender.offer(new File(["hi"], "hello"));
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
      JSON.stringify({ type: "offer", id: "x", size: 5, name: "hi", mime: "" }),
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
    p.sender.offer(new File(["keep"], "keep.txt"));
    await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
    p.receiver.accept();
    await vi.waitFor(() => expect(p.sent()?.status).toBe("ready"));
    const url = p.received()?.url;
    p.sender.offer(new File(["no"], "next.txt"));
    await vi.waitFor(() => expect(p.received()?.name).toBe("next.txt"));
    p.receiver.decline();
    expect(revoke).not.toHaveBeenCalledWith(url);
    expect(p.completed()?.url).toBe(url);
    expect(await (await fetch(url!)).text()).toBe("keep");
  });
  it("rejects tiny chunks rather than accumulating unbounded buffer objects", async () => {
    const p = pair();
    p.a.send(
      JSON.stringify({
        type: "offer",
        id: "x",
        size: CHUNK_SIZE * 2,
        name: "hi",
        mime: "",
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
    p.sender.offer(new File(["keep"], "keep.txt"));
    await vi.waitFor(() => expect(p.received()?.status).toBe("offered"));
    p.receiver.accept();
    await vi.waitFor(() => expect(p.received()?.status).toBe("ready"));
    const url = p.received()?.url;
    p.receiver.disconnect();
    expect(revoke).not.toHaveBeenCalled();
    expect(p.received()?.url).toBe(url);
    p.receiver.dispose();
    expect(revoke).toHaveBeenCalledWith(url);
  });
});
