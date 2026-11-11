import type { CSSProperties } from "react";
import { mochiLook } from "./mochi-look";

export function Mochi({
  name,
  small = false,
}: {
  name?: string;
  small?: boolean;
}) {
  // The wordmark keeps the original mascot; device avatars belong to their names.
  const look = name && !small ? mochiLook(name) : undefined;
  const style = look
    ? ({
        "--mochi-background": look.palette.background,
        "--mochi-body": look.palette.body,
        "--mochi-shade": look.palette.shade,
        "--mochi-shadow": look.palette.shadow,
        "--mochi-accent": look.palette.accent,
        "--mochi-tilt": `${look.tilt}deg`,
      } as CSSProperties)
    : undefined;
  return (
    <div
      aria-hidden="true"
      className={`mochi${small ? " small" : ""}`}
      style={style}
      data-palette={look?.palette.name}
      data-expression={look?.expression}
      data-decoration={look?.decoration}
    >
      <div className="mochi-body">
        <i />
        <i />
        <span />
        {look && look.decoration !== "plain" && (
          <b className="mochi-decoration" />
        )}
      </div>
      <div className="mochi-shadow" />
    </div>
  );
}
