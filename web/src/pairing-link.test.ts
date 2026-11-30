import { describe, expect, it } from "vitest";
import { pairingUrl, parsePairingInvite } from "./pairing-link";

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
});
