import { describe, expect, it } from "vitest";
import { isLoopbackUrl, pairingUrl, parsePairingInvite } from "./pairing-link";

describe("QR pairing links", () => {
  it("uses the current origin/path and keeps the code only in the fragment", () => {
    const url = new URL(
      pairingUrl(
        "https://drop.example.com:8443/?secret=private#join=OLD",
        "0123456789",
      ),
    );
    expect(url.origin).toBe("https://drop.example.com:8443");
    expect(url.pathname).toBe("/");
    expect(url.search).toBe("");
    expect(url.hash).toBe("#join=0123456789");
    expect(parsePairingInvite(url.hash)).toEqual({ code: "0123456789" });
  });
  it("accepts the same formatting as a typed code", () => {
    expect(parsePairingInvite("#join=abcde-fghjk")).toEqual({
      code: "ABCDEFGHJK",
    });
  });
  it.each([
    "#join=",
    "#join=SHORT",
    "#join=0123456789&join=9876543210",
    "#join=%3Cscript%3E",
    "#join=OOOOOOOOOO",
    `#join=${"A".repeat(200)}`,
  ])("rejects malformed invites: %s", (hash) => {
    expect(parsePairingInvite(hash)).toHaveProperty("error");
  });
  it("leaves unrelated navigation fragments alone", () => {
    expect(parsePairingInvite("#how-it-works")).toBeNull();
    expect(parsePairingInvite("")).toBeNull();
  });
  it.each([
    "http://localhost:3000",
    "http://127.0.0.1:5173",
    "http://127.0.0.2",
    "http://[::1]:3000",
    "https://drop.localhost",
  ])("recognizes loopback addresses: %s", (url) => {
    expect(isLoopbackUrl(url)).toBe(true);
  });
  it.each([
    "https://drop.example.com",
    "https://192.168.1.5",
    "https://localhost.example.com",
  ])("does not mistake a shared address for loopback: %s", (url) => {
    expect(isLoopbackUrl(url)).toBe(false);
  });
});
