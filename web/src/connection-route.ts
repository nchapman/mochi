import type { ConnectionRoute } from "./protocol";

/** Missing candidates or an unselected/failed pair are not proof of a direct route. */
export function routeFromStats(stats: RTCStatsReport): ConnectionRoute {
  const routes: ConnectionRoute[] = [];
  stats.forEach((report) => {
    if (report.type !== "transport") return;
    const pair = stats.get(report.selectedCandidatePairId);
    const local = pair && stats.get(pair.localCandidateId);
    const remote = pair && stats.get(pair.remoteCandidateId);
    if (pair?.state !== "succeeded") {
      routes.push("checking");
    } else if (
      local?.candidateType === "relay" ||
      remote?.candidateType === "relay"
    ) {
      routes.push("relay");
    } else if (
      ["host", "srflx", "prflx"].includes(local?.candidateType) &&
      ["host", "srflx", "prflx"].includes(remote?.candidateType)
    ) {
      routes.push("direct");
    } else {
      routes.push("checking");
    }
  });
  if (routes.includes("relay")) return "relay";
  return routes.length > 0 && routes.every((route) => route === "direct")
    ? "direct"
    : "checking";
}

/** Sample afresh at each offer/accept; a prior UI label is not an admission check. */
export async function readConnectionRoute(
  pc: RTCPeerConnection | null,
): Promise<ConnectionRoute> {
  if (pc?.connectionState !== "connected") return "checking";
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    // Route discovery must not indefinitely block offering or receiving files.
    const stats = await Promise.race([
      pc.getStats(),
      new Promise<null>((resolve) => {
        deadline = setTimeout(() => resolve(null), 1500);
      }),
    ]);
    return stats && pc.connectionState === "connected"
      ? routeFromStats(stats)
      : "checking";
  } catch {
    return "checking";
  } finally {
    clearTimeout(deadline);
  }
}
