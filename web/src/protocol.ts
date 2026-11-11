export const MAX_TOTAL_SIZE = 250 * 1024 * 1024;
export const MAX_RELAY_SIZE = 100 * 1024 * 1024;
export const MAX_FILES = 20;
export const CHUNK_SIZE = 16 * 1024;
export const HIGH_WATER = 1024 * 1024;

export type ConnectionRoute = "direct" | "relay" | "checking";

export function dropLimit(route: ConnectionRoute): number {
  return route === "direct" ? MAX_TOTAL_SIZE : MAX_RELAY_SIZE;
}

export type FileDetails = { name: string; size: number; mime: string };
export type Offer = {
  type: "offer_files";
  id: string;
  files: FileDetails[];
};

export function validateFiles(
  files: unknown,
  maxTotalSize = MAX_TOTAL_SIZE,
): FileDetails[] {
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES)
    throw new Error(`Choose between 1 and ${MAX_FILES} files per drop.`);
  const limit = Math.min(maxTotalSize, MAX_TOTAL_SIZE);
  let total = 0;
  return files.map((file: unknown) => {
    if (!file || typeof file !== "object")
      throw new Error("Invalid file details.");
    const f = file as Record<string, unknown>;
    if (
      typeof f.name !== "string" ||
      f.name.length < 1 ||
      f.name.length > 255 ||
      typeof f.size !== "number" ||
      !Number.isSafeInteger(f.size) ||
      f.size < 0 ||
      typeof f.mime !== "string" ||
      f.mime.length > 255
    )
      throw new Error("Invalid file details.");
    total += f.size;
    if (total > limit)
      throw new Error(
        `Each drop can be up to ${limit / 1024 / 1024} MB in total.`,
      );
    return { name: safeFilename(f.name), size: f.size, mime: f.mime };
  });
}
export type Control =
  | Offer
  | { type: "accept" | "decline" | "cancel" | "end" | "received"; id: string };

export function parseControl(text: string): Control {
  if (text.length > 16 * 1024)
    throw new Error("The other device sent an oversized message.");
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object")
    throw new Error("Invalid transfer message.");
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || !/^[\w-]{1,64}$/.test(v.id))
    throw new Error("Invalid transfer ID.");
  if (v.type === "offer")
    throw new Error(
      "This device is using an older Mochi. Refresh both pages to share files.",
    );
  if (v.type === "offer_files") {
    return { type: "offer_files", id: v.id, files: validateFiles(v.files) };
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
