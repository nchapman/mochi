import { normalizeCode } from "./protocol";

export type PairingInvite =
  { code: string; error?: never } | { error: string; code?: never };

export function pairingUrl(currentUrl: string, code: string): string {
  const url = new URL(currentUrl);
  // Never include unrelated query parameters or an old invite in a new QR.
  url.search = "";
  url.hash = new URLSearchParams({ join: code }).toString();
  return url.toString();
}

export function parsePairingInvite(hash: string): PairingInvite | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  if (!params.has("join")) return null;
  const values = params.getAll("join");
  const code = normalizeCode(values[0]);
  if (
    hash.length > 128 ||
    values.length !== 1 ||
    !/^[0-9A-HJKMNP-TV-Z]{10}$/.test(code)
  ) {
    return {
      error:
        "This pairing link isn't valid. Scan a fresh QR code or enter the code manually.",
    };
  }
  return { code };
}

export function isLoopbackUrl(currentUrl: string): boolean {
  const hostname = new URL(currentUrl).hostname;
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    /^127\./.test(hostname)
  );
}
