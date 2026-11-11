import type { ConnectionRoute } from "./protocol";

function routeFromCandidates(
  local: string | null | undefined,
  remote: string | null | undefined,
): ConnectionRoute {
  if (local === "relay" || remote === "relay") return "relay";
  const directTypes = ["host", "srflx", "prflx"];
  return directTypes.includes(local ?? "") && directTypes.includes(remote ?? "")
    ? "direct"
    : "checking";
}

/** Missing candidates or an unselected/failed pair are not proof of a direct route. */
export function routeFromStats(stats: RTCStatsReport): ConnectionRoute {
  const routes: ConnectionRoute[] = [];
  stats.forEach((report) => {
    if (report.type !== "transport") return;
    const pair = stats.get(report.selectedCandidatePairId);
    const local = pair && stats.get(pair.localCandidateId);
    const remote = pair && stats.get(pair.remoteCandidateId);
    routes.push(
      pair?.state === "succeeded"
        ? routeFromCandidates(local?.candidateType, remote?.candidateType)
        : "checking",
    );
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
  try {
    // The data channel's active ICE pair avoids lagging or incomplete stats.
    // Older browsers can still use the stats path below.
    const pair = pc.sctp?.transport.iceTransport.getSelectedCandidatePair?.();
    const route = routeFromCandidates(pair?.local.type, pair?.remote.type);
    if (route !== "checking") return route;
  } catch {
    // Some browsers expose the API but cannot provide a selected pair yet.
  }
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
