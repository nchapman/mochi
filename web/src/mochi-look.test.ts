import { describe, expect, it } from "vitest";
import { mochiLook } from "./mochi-look";
import pool from "./device-names.json" with { type: "json" };

describe("name-derived mochi looks", () => {
  it("keeps an established name's look stable", () => {
    expect(mochiLook("Sleepy Otter")).toMatchObject({
      palette: { name: "butter", background: "#f2edce" },
      expression: "sleepy",
      decoration: "sprout",
      tilt: 6,
    });
    expect(mochiLook("Sleepy Otter")).toEqual(mochiLook("Sleepy Otter"));
  });

  it("varies colors, expressions, and little details across the name pool", () => {
    const looks = pool.adjectives.flatMap((adjective) =>
      pool.animals.map((animal) => mochiLook(`${adjective} ${animal}`)),
    );
    expect(new Set(looks.map((look) => look.palette.name)).size).toBe(8);
    expect(new Set(looks.map((look) => look.expression)).size).toBe(3);
    expect(new Set(looks.map((look) => look.decoration)).size).toBe(3);
    expect(
      new Set(looks.map((look) => JSON.stringify(look))).size,
    ).toBeGreaterThan(300);
    for (const look of looks) {
      expect(Math.abs(look.tilt)).toBeLessThanOrEqual(6);
      expect(look.palette.body).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});
