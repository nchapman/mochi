import { buildArchive, type ArchiveFile } from "./archive";

// This module is a dedicated Vite worker, not an inline/blob worker.
self.onmessage = async (event: MessageEvent<ArchiveFile[]>) => {
  try {
    const zip = await buildArchive(event.data);
    self.postMessage(zip.buffer, { transfer: [zip.buffer] });
  } catch {
    self.postMessage({ error: "Could not prepare ZIP." });
  }
};
