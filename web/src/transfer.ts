import {
  CHUNK_SIZE,
  HIGH_WATER,
  MAX_FILE_SIZE,
  parseControl,
  safeFilename,
  waitForBuffer,
  type Control,
  type Offer,
} from "./protocol";

export type Transfer = {
  id: string;
  name: string;
  size: number;
  progress: number;
  status: "offered" | "transferring" | "ready" | "declined" | "cancelled";
  url?: string;
};
export type Transfers = {
  incoming?: Transfer;
  outgoing?: Transfer;
  completed?: Transfer;
};
const active = (t?: Transfer) =>
  t?.status === "offered" || t?.status === "transferring";

export class FileTransfer {
  private state: Transfers = {};
  private file?: File;
  private chunks: ArrayBuffer[] = [];
  private received = 0;
  private abort?: AbortController;
  private disposed = false;
  private incomingActivity = Date.now();
  private outgoingActivity = Date.now();
  private timer: ReturnType<typeof setInterval>;

  constructor(
    private channel: RTCDataChannel,
    private update: (state: Transfers) => void,
    private fail: (message: string) => void,
  ) {
    channel.binaryType = "arraybuffer";
    channel.bufferedAmountLowThreshold = HIGH_WATER / 2;
    channel.onmessage = (event: MessageEvent<unknown>) => {
      try {
        if (typeof event.data === "string")
          this.control(parseControl(event.data));
        else if (event.data instanceof ArrayBuffer) this.binary(event.data);
        else throw new Error("Unexpected file data.");
      } catch (error) {
        this.fail(error instanceof Error ? error.message : "Transfer failed.");
      }
    };
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const direction of ["incoming", "outgoing"] as const) {
        const t = this.state[direction];
        const last =
          direction === "incoming"
            ? this.incomingActivity
            : this.outgoingActivity;
        if (
          active(t) &&
          now - last > (t?.status === "offered" ? 300_000 : 60_000)
        ) {
          this.cancel(direction);
        }
      }
    }, 5000);
  }

  private emit() {
    this.update({ ...this.state });
  }
  private send(message: Control) {
    if (this.channel.readyState !== "open")
      throw new Error("The other device disconnected.");
    this.channel.send(JSON.stringify(message));
  }

  offer(file: File) {
    if (active(this.state.outgoing))
      throw new Error("Finish your current send first.");
    if (file.size > MAX_FILE_SIZE)
      throw new Error("Keep it little: files can be up to 100 MB.");
    const offer: Offer = {
      type: "offer",
      id: crypto.randomUUID(),
      name: safeFilename(file.name),
      size: file.size,
      mime: file.type.slice(0, 255),
    };
    this.send(offer);
    this.file = file;
    this.outgoingActivity = Date.now();
    this.state.outgoing = { ...offer, progress: 0, status: "offered" };
    this.emit();
  }

  accept() {
    const incoming = this.state.incoming;
    if (!incoming || incoming.status !== "offered") return;
    // Acceptance is the receiver's explicit consent to replace the last download.
    if (this.state.completed?.url)
      URL.revokeObjectURL(this.state.completed.url);
    this.state.completed = undefined;
    this.chunks = [];
    this.received = 0;
    this.incomingActivity = Date.now();
    this.state.incoming = { ...incoming, status: "transferring" };
    this.send({ type: "accept", id: incoming.id });
    this.emit();
  }

  decline() {
    const incoming = this.state.incoming;
    if (!incoming || incoming.status !== "offered") return;
    this.send({ type: "decline", id: incoming.id });
    this.state.incoming = { ...incoming, status: "declined" };
    this.emit();
  }

  cancel(direction: "incoming" | "outgoing") {
    const t = this.state[direction];
    if (!active(t) || !t) return;
    this.send({ type: "cancel", id: t.id });
    this.markCancelled(direction);
  }

  private markCancelled(direction: "incoming" | "outgoing") {
    const t = this.state[direction];
    if (!t) return;
    if (direction === "outgoing") {
      this.abort?.abort();
      this.file = undefined;
    } else {
      this.chunks = [];
      this.received = 0;
    }
    this.state[direction] = { ...t, status: "cancelled" };
    this.emit();
  }

  private control(message: Control) {
    if (message.type === "offer") {
      if (active(this.state.incoming)) {
        this.send({ type: "decline", id: message.id });
        return;
      }
      this.incomingActivity = Date.now();
      this.state.incoming = { ...message, progress: 0, status: "offered" };
      this.emit();
      return;
    }
    const outgoing = this.state.outgoing;
    const incoming = this.state.incoming;
    if (
      message.type === "accept" &&
      outgoing?.id === message.id &&
      outgoing.status === "offered" &&
      this.file
    ) {
      const file = this.file;
      this.abort = new AbortController();
      this.state.outgoing = { ...outgoing, status: "transferring" };
      this.outgoingActivity = Date.now();
      this.emit();
      void this.sendFile(file, message.id, this.abort.signal).catch(
        (error: unknown) => {
          if (
            !this.disposed &&
            this.state.outgoing?.id === message.id &&
            this.state.outgoing.status === "transferring"
          ) {
            this.markCancelled("outgoing");
            this.fail(
              error instanceof Error
                ? error.message
                : "Could not send the file.",
            );
          }
        },
      );
    } else if (
      message.type === "decline" &&
      outgoing?.id === message.id &&
      outgoing.status === "offered"
    ) {
      this.file = undefined;
      this.state.outgoing = { ...outgoing, status: "declined" };
      this.emit();
    } else if (message.type === "cancel") {
      if (outgoing?.id === message.id && active(outgoing))
        this.markCancelled("outgoing");
      if (incoming?.id === message.id && active(incoming))
        this.markCancelled("incoming");
    } else if (
      message.type === "end" &&
      incoming?.id === message.id &&
      incoming.status === "transferring"
    ) {
      if (this.received !== incoming.size)
        throw new Error("The file arrived incomplete. Please send it again.");
      // Download, never render untrusted content or use the sender's MIME type.
      const blob = new Blob(this.chunks, { type: "application/octet-stream" });
      this.chunks = [];
      this.state.completed = {
        ...incoming,
        progress: 1,
        status: "ready",
        url: URL.createObjectURL(blob),
      };
      this.state.incoming = undefined;
      this.send({ type: "received", id: message.id });
      this.emit();
    } else if (
      message.type === "received" &&
      outgoing?.id === message.id &&
      outgoing.status === "transferring" &&
      outgoing.progress === 1
    ) {
      this.file = undefined;
      this.state.outgoing = { ...outgoing, status: "ready" };
      this.emit();
    }
  }

  private binary(chunk: ArrayBuffer) {
    const incoming = this.state.incoming;
    // Data queued before a cancellation may still arrive on the ordered channel.
    if (incoming?.status === "cancelled") return;
    if (
      !incoming ||
      incoming.status !== "transferring" ||
      chunk.byteLength !==
        Math.min(CHUNK_SIZE, incoming.size - this.received) ||
      chunk.byteLength === 0
    ) {
      throw new Error("Unexpected file data. The transfer was stopped.");
    }
    this.chunks.push(chunk);
    this.received += chunk.byteLength;
    this.incomingActivity = Date.now();
    const progress = this.received / Math.max(1, incoming.size);
    if (progress - incoming.progress >= 0.01 || progress === 1) {
      this.state.incoming = { ...incoming, progress };
      this.emit();
    }
  }

  private async sendFile(file: File, id: string, signal: AbortSignal) {
    for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
      await waitForBuffer(this.channel, signal);
      const chunk = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer();
      if (signal.aborted) return;
      this.channel.send(chunk);
      this.outgoingActivity = Date.now();
      const outgoing = this.state.outgoing!;
      const progress = Math.min(
        1,
        (offset + chunk.byteLength) / Math.max(1, file.size),
      );
      if (progress - outgoing.progress >= 0.01 || progress === 1) {
        this.state.outgoing = { ...outgoing, progress };
        this.emit();
      }
    }
    if (signal.aborted) return;
    this.state.outgoing = { ...this.state.outgoing!, progress: 1 };
    this.outgoingActivity = Date.now();
    this.send({ type: "end", id });
    this.emit();
  }

  disconnect() {
    clearInterval(this.timer);
    this.abort?.abort();
    for (const direction of ["incoming", "outgoing"] as const) {
      if (active(this.state[direction])) this.markCancelled(direction);
    }
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.timer);
    this.abort?.abort();
    this.channel.onmessage = null;
    this.file = undefined;
    this.chunks = [];
    if (this.state.completed?.url)
      URL.revokeObjectURL(this.state.completed.url);
  }
}
