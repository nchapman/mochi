import pool from "./device-names.json" with { type: "json" };

export const DEVICE_NAME_KEY = "mochi.device-name.v1";

export function isDeviceName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split(" ");
  return (
    parts.length === 2 &&
    pool.adjectives.includes(parts[0]) &&
    pool.animals.includes(parts[1])
  );
}

export function shuffleDeviceName(current: string): string {
  const [adjective, animal] = current.split(" ");
  const currentIndex = isDeviceName(current)
    ? pool.adjectives.indexOf(adjective) * pool.animals.length +
      pool.animals.indexOf(animal)
    : -1;
  const count = pool.adjectives.length * pool.animals.length;
  let index =
    crypto.getRandomValues(new Uint32Array(1))[0] %
    (count - (currentIndex >= 0 ? 1 : 0));
  // Skip the current name so even a single shuffle always feels intentional.
  if (currentIndex >= 0 && index >= currentIndex) index++;
  return `${pool.adjectives[Math.floor(index / pool.animals.length)]} ${pool.animals[index % pool.animals.length]}`;
}

export function readDeviceName(): string | undefined {
  try {
    const stored = localStorage.getItem(DEVICE_NAME_KEY);
    return isDeviceName(stored) ? stored : undefined;
  } catch {
    // Private/locked-down browsers can still use a name for this visit.
    return undefined;
  }
}

export function rememberDeviceName(name: string): boolean {
  if (!isDeviceName(name)) return false;
  try {
    localStorage.setItem(DEVICE_NAME_KEY, name);
    return true;
  } catch {
    return false;
  }
}
