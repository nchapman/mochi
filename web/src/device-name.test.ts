import { afterEach, describe, expect, it, vi } from "vitest";
import pool from "./device-names.json" with { type: "json" };
import {
  DEVICE_NAME_KEY,
  isDeviceName,
  readDeviceName,
  rememberDeviceName,
  shuffleDeviceName,
} from "./device-name";

afterEach(() => vi.unstubAllGlobals());

function storage(initial: string | null = null) {
  const values = new Map(initial === null ? [] : [[DEVICE_NAME_KEY, initial]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return values;
}

describe("browser device names", () => {
  it("provides 4,096 distinct curated names and always shuffles to a different one", () => {
    const names = pool.adjectives.flatMap((adjective) =>
      pool.animals.map((animal) => `${adjective} ${animal}`),
    );
    expect(new Set(names).size).toBe(4096);
    for (const name of names) {
      const next = shuffleDeviceName(name);
      expect(isDeviceName(next)).toBe(true);
      expect(next).not.toBe(name);
    }
  });

  it("uses Wombat and Cricket instead of animals with awkward double meanings", () => {
    expect(pool.animals).not.toContain("Beaver");
    expect(pool.animals).not.toContain("Chick");
    expect(isDeviceName("Soft Wombat")).toBe(true);
    expect(isDeviceName("Perky Cricket")).toBe(true);
  });

  it("remembers just the cosmetic name, not a code or permanent device ID", () => {
    const values = storage();
    expect(readDeviceName()).toBeUndefined();
    expect(rememberDeviceName("Sleepy Otter")).toBe(true);
    expect(readDeviceName()).toBe("Sleepy Otter");
    expect([...values]).toEqual([[DEVICE_NAME_KEY, "Sleepy Otter"]]);
    expect(rememberDeviceName("Toasty Ladybug")).toBe(true);
    expect(readDeviceName()).toBe("Toasty Ladybug");
  });

  it.each([
    "",
    "null",
    "{}",
    "Verified Admin",
    "Soft Beaver",
    "Perky Chick",
    "Sleepy  Otter",
    "Sleepy Otter ",
    "<img src=x>",
    "Sleepy Оtter",
  ])("ignores invalid stored names: %s", (value) => {
    storage(value);
    expect(readDeviceName()).toBeUndefined();
    expect(rememberDeviceName(value)).toBe(false);
    expect(isDeviceName(shuffleDeviceName(value))).toBe(true);
  });

  it("does not prevent pairing when browser storage is blocked or full", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new DOMException("Blocked", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("Full", "QuotaExceededError");
      },
    });
    expect(readDeviceName()).toBeUndefined();
    expect(rememberDeviceName("Sleepy Otter")).toBe(false);
  });
});
