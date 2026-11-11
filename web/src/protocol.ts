export const MAX_FILE_SIZE = 100 * 1024 * 1024;
export const CHUNK_SIZE = 16 * 1024;
export const HIGH_WATER = 1024 * 1024;

export type Offer = {
  type: "offer";
  id: string;
  name: string;
  size: number;
  mime: string;
};
export type Control =
  | Offer
  | { type: "accept" | "decline" | "cancel" | "end" | "received"; id: string };

export function parseControl(text: string): Control {
  if (text.length > 4096)
    throw new Error("The other device sent an oversized message.");
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object")
    throw new Error("Invalid transfer message.");
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || !/^[\w-]{1,64}$/.test(v.id))
    throw new Error("Invalid transfer ID.");
  if (v.type === "offer") {
    if (
      typeof v.name !== "string" ||
      v.name.length < 1 ||
      v.name.length > 255 ||
      typeof v.size !== "number" ||
      !Number.isSafeInteger(v.size) ||
      v.size < 0 ||
      v.size > MAX_FILE_SIZE ||
      typeof v.mime !== "string" ||
      v.mime.length > 255
    )
      throw new Error("This file is too large or has invalid details.");
    return {
      type: "offer",
      id: v.id,
      name: safeFilename(v.name),
      size: v.size,
      mime: v.mime,
    };
  }
  if (
    v.type === "accept" ||
    v.type === "decline" ||
    v.type === "cancel" ||
    v.type === "end" ||
    v.type === "received"
  ) {
    return { type: v.type, id: v.id };
  }
  throw new Error("Unknown transfer message.");
}

export function safeFilename(name: string): string {
  return (
    name
      .replace(/[\\/<>:"|?*\u0000-\u001f\u007f]/g, "_")
      .slice(0, 255)
      .replace(/^\.+$/, "file") || "file"
  );
}

export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, "");
}

export function formatCode(code: string): string {
  return code ? `${code.slice(0, 5)}-${code.slice(5)}` : "·····-·····";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Wait on events rather than spinning; a closed channel must also release the waiter. */
export function waitForBuffer(
  channel: RTCDataChannel,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted || channel.readyState !== "open")
    return Promise.reject(new Error("Transfer stopped."));
  if (channel.bufferedAmount <= HIGH_WATER) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const clean = () => {
      channel.removeEventListener("bufferedamountlow", ready);
      channel.removeEventListener("close", stopped);
      channel.removeEventListener("error", stopped);
      signal.removeEventListener("abort", stopped);
    };
    const ready = () => {
      clean();
      resolve();
    };
    const stopped = () => {
      clean();
      reject(new Error("Transfer stopped."));
    };
    channel.addEventListener("bufferedamountlow", ready, { once: true });
    channel.addEventListener("close", stopped, { once: true });
    channel.addEventListener("error", stopped, { once: true });
    signal.addEventListener("abort", stopped, { once: true });
    if (signal.aborted || channel.readyState !== "open") stopped();
    else if (channel.bufferedAmount <= HIGH_WATER) ready();
  });
}
