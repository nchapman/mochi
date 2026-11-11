import {
  CHUNK_SIZE,
  HIGH_WATER,
  dropLimit,
  parseControl,
  safeFilename,
  validateFiles,
  waitForBuffer,
  type Control,
  type ConnectionRoute,
  type FileDetails,
  type Offer,
} from "./protocol";

export type TransferFile = FileDetails & { url?: string; blob?: Blob };
export type Transfer = {
  id: string;
  name: string;
  size: number;
  files: TransferFile[];
  fileIndex: number;
  progress: number;
  status: "offered" | "transferring" | "ready" | "declined" | "cancelled";
};
export type Transfers = {
  incoming?: Transfer;
  outgoing?: Transfer;
  completed?: Transfer;
};
const active = (t?: Transfer) =>
  t?.status === "offered" || t?.status === "transferring";

function offeredTransfer(offer: Offer): Transfer {
  return {
    id: offer.id,
    name:
      offer.files.length === 1
        ? offer.files[0].name
        : `${offer.files.length} files`,
    files: offer.files,
    size: offer.files.reduce((sum, file) => sum + file.size, 0),
    fileIndex: 0,
    progress: 0,
    status: "offered",
  };
}

export class FileTransfer {
  private state: Transfers = {};
  private files?: File[];
  private chunks: ArrayBuffer[][] = [];
  private received = 0;
  private receiveIndex = 0;
  private fileReceived = 0;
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
        )
          this.cancel(direction);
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

  offer(files: File[], route: ConnectionRoute = "checking") {
    if (active(this.state.outgoing))
      throw new Error("Finish your current send first.");
    const offer: Offer = {
      type: "offer_files",
      id: crypto.randomUUID(),
      files: validateFiles(
        files.map((file) => ({
          name: safeFilename(file.name),
          size: file.size,
          mime: file.type.slice(0, 255),
        })),
        dropLimit(route),
      ),
    };
    this.send(offer);
    this.files = [...files];
    this.outgoingActivity = Date.now();
    this.state.outgoing = offeredTransfer(offer);
    this.emit();
  }

  accept(route: ConnectionRoute = "checking", expected = this.state.incoming) {
    const incoming = this.state.incoming;
    // Route sampling is asynchronous: never accept a replacement offer using
    // consent that belonged to the previous one.
    if (!incoming || incoming !== expected || incoming.status !== "offered")
      return;
    validateFiles(incoming.files, dropLimit(route));
    this.send({ type: "accept", id: incoming.id });
    // Receive & replace is explicit consent to discard the previous saved-in-tab drop.
    this.clearCompleted();
    this.chunks = incoming.files.map(() => []);
    this.received = 0;
    this.receiveIndex = 0;
    this.fileReceived = 0;
    this.incomingActivity = Date.now();
    this.state.incoming = { ...incoming, status: "transferring" };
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
      this.files = undefined;
    } else {
      this.chunks = [];
      this.received = 0;
    }
    this.state[direction] = { ...t, status: "cancelled" };
    this.emit();
  }

  private control(message: Control) {
    if (message.type === "offer_files") {
      if (active(this.state.incoming)) {
        this.send({ type: "decline", id: message.id });
        return;
      }
      this.incomingActivity = Date.now();
      this.state.incoming = offeredTransfer(message);
      this.emit();
      return;
    }
    const outgoing = this.state.outgoing;
    const incoming = this.state.incoming;
    if (
      message.type === "accept" &&
      outgoing?.id === message.id &&
      outgoing.status === "offered" &&
      this.files
    ) {
      const files = this.files;
      this.abort = new AbortController();
      this.state.outgoing = { ...outgoing, status: "transferring" };
      this.outgoingActivity = Date.now();
      this.emit();
      void this.sendFiles(files, message.id, this.abort.signal).catch(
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
                : "Could not send the files.",
            );
          }
        },
      );
    } else if (
      message.type === "decline" &&
      outgoing?.id === message.id &&
      outgoing.status === "offered"
    ) {
      this.files = undefined;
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
        throw new Error("The drop arrived incomplete. Please send it again.");
      const files: TransferFile[] = [];
      try {
        for (const [index, file] of incoming.files.entries()) {
          // Never render received content or trust its claimed MIME type.
          const blob = new Blob(this.chunks[index], {
            type: "application/octet-stream",
          });
          files.push({ ...file, blob, url: URL.createObjectURL(blob) });
        }
      } catch (error) {
        for (const file of files) if (file.url) URL.revokeObjectURL(file.url);
        throw error;
      }
      this.chunks = [];
      this.state.completed = {
        ...incoming,
        files,
        fileIndex: files.length,
        progress: 1,
        status: "ready",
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
      this.files = undefined;
      this.state.outgoing = { ...outgoing, status: "ready" };
      this.emit();
    }
  }

  private binary(chunk: ArrayBuffer) {
    const incoming = this.state.incoming;
    // Cancellation cannot retract packets already queued on the ordered channel.
    if (incoming?.status === "cancelled") return;
    if (!incoming || incoming.status !== "transferring")
      throw new Error("Unexpected file data. The transfer was stopped.");
    // Files travel in manifest order. Empty files consume no binary messages.
    while (
      this.receiveIndex < incoming.files.length &&
      this.fileReceived === incoming.files[this.receiveIndex].size
    ) {
      this.receiveIndex++;
      this.fileReceived = 0;
    }
    const file = incoming.files[this.receiveIndex];
    if (
      !file ||
      chunk.byteLength === 0 ||
      chunk.byteLength !== Math.min(CHUNK_SIZE, file.size - this.fileReceived)
    ) {
      throw new Error("Unexpected file data. The transfer was stopped.");
    }
    this.chunks[this.receiveIndex].push(chunk);
    this.received += chunk.byteLength;
    this.fileReceived += chunk.byteLength;
    this.incomingActivity = Date.now();
    const progress = this.received / Math.max(1, incoming.size);
    if (
      progress - incoming.progress >= 0.01 ||
      progress === 1 ||
      incoming.fileIndex !== this.receiveIndex
    ) {
      this.state.incoming = {
        ...incoming,
        progress,
        fileIndex: this.receiveIndex,
      };
      this.emit();
    }
  }

  private async sendFiles(files: File[], id: string, signal: AbortSignal) {
    let sent = 0;
    for (const [index, file] of files.entries()) {
      if (signal.aborted) return;
      this.state.outgoing = { ...this.state.outgoing!, fileIndex: index };
      this.emit();
      for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
        await waitForBuffer(this.channel, signal);
        const chunk = await file
          .slice(offset, offset + CHUNK_SIZE)
          .arrayBuffer();
        if (signal.aborted) return;
        this.channel.send(chunk);
        sent += chunk.byteLength;
        this.outgoingActivity = Date.now();
        const outgoing: Transfer = this.state.outgoing!;
        const progress = sent / Math.max(1, outgoing.size);
        if (progress - outgoing.progress >= 0.01 || progress === 1) {
          this.state.outgoing = { ...outgoing, progress };
          this.emit();
        }
      }
    }
    if (signal.aborted) return;
    this.state.outgoing = {
      ...this.state.outgoing!,
      fileIndex: files.length,
      progress: 1,
    };
    this.outgoingActivity = Date.now();
    this.send({ type: "end", id });
    this.emit();
  }

  private clearCompleted() {
    for (const file of this.state.completed?.files ?? [])
      if (file.url) URL.revokeObjectURL(file.url);
    this.state.completed = undefined;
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
    this.files = undefined;
    this.chunks = [];
    this.clearCompleted();
  }
}
