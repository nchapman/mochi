const palettes = [
  {
    name: "matcha",
    background: "#e8eddd",
    body: "#fffef2",
    shade: "#f1efdd",
    shadow: "#d3dcc3",
    accent: "#8da56e",
  },
  {
    name: "peach",
    background: "#f4e5d9",
    body: "#fff5e8",
    shade: "#f1dfcc",
    shadow: "#e5cdb9",
    accent: "#c58b68",
  },
  {
    name: "lavender",
    background: "#eae5f1",
    body: "#faf6ff",
    shade: "#eae1f2",
    shadow: "#d5cbe2",
    accent: "#a28ab8",
  },
  {
    name: "sky",
    background: "#e1ecf1",
    body: "#f3fbff",
    shade: "#dfeef3",
    shadow: "#c7dce5",
    accent: "#7c9fb4",
  },
  {
    name: "rose",
    background: "#f2e3e7",
    body: "#fff5f6",
    shade: "#f0dfe3",
    shadow: "#e3cbd3",
    accent: "#c08a9c",
  },
  {
    name: "butter",
    background: "#f2edce",
    body: "#fffced",
    shade: "#f1e9c7",
    shadow: "#e2dab2",
    accent: "#b3a05e",
  },
  {
    name: "mint",
    background: "#dfede5",
    body: "#f3fcf4",
    shade: "#deeee1",
    shadow: "#c6ddce",
    accent: "#7eaa91",
  },
  {
    name: "oat",
    background: "#ece6dc",
    body: "#fffaee",
    shade: "#eee5d4",
    shadow: "#dbd1bf",
    accent: "#b39b78",
  },
] as const;

/** Cosmetic only: identical names get identical looks, regardless of device role. */
export function mochiLook(name: string) {
  let seed = 2166136261;
  for (const char of name) {
    seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
  }
  const pick = (count: number) => {
    const value = seed % count;
    seed = Math.floor(seed / count);
    return value;
  };
  return {
    palette: palettes[pick(palettes.length)],
    expression: (["bright", "sleepy", "happy"] as const)[pick(3)],
    decoration: (["plain", "sprout", "sparkle"] as const)[pick(3)],
    tilt: [-6, -3, 0, 3, 6][pick(5)],
  };
}
