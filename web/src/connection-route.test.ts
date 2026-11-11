import { afterEach, describe, expect, it, vi } from "vitest";
import { readConnectionRoute, routeFromStats } from "./connection-route";
import { dropLimit, MAX_RELAY_SIZE, MAX_TOTAL_SIZE } from "./protocol";

function stats(local = "host", remote = "srflx") {
  return new Map<string, Record<string, unknown>>([
    ["transport", { type: "transport", selectedCandidatePairId: "pair" }],
    [
      "pair",
      {
        type: "candidate-pair",
        state: "succeeded",
        localCandidateId: "local",
        remoteCandidateId: "remote",
      },
    ],
    ["local", { type: "local-candidate", candidateType: local }],
    ["remote", { type: "remote-candidate", candidateType: remote }],
  ]);
}

afterEach(() => vi.useRealTimers());

describe("connection route limits", () => {
  it.each([
    ["host", "srflx", "direct"],
    ["relay", "host", "relay"],
    ["host", "relay", "relay"],
  ])(
    "reads the active ICE pair without waiting for stats (%s / %s)",
    async (local, remote, expected) => {
      const getStats = vi.fn().mockResolvedValue(new Map());
      const pc = {
        connectionState: "connected",
        sctp: {
          transport: {
            iceTransport: {
              getSelectedCandidatePair: () => ({
                local: { type: local },
                remote: { type: remote },
              }),
            },
          },
        },
        getStats,
      } as unknown as RTCPeerConnection;
      expect(await readConnectionRoute(pc)).toBe(expected);
      expect(getStats).not.toHaveBeenCalled();
    },
  );

  it.each(["missing", "unknown", "throws"])(
    "falls back to stats when the active ICE pair %s",
    async (mode) => {
      const pc = {
        connectionState: "connected",
        sctp: {
          transport: {
            iceTransport: {
              getSelectedCandidatePair: () => {
                if (mode === "throws") throw new Error("unavailable");
                return mode === "missing" ? null : { local: {}, remote: {} };
              },
            },
          },
        },
        getStats: vi.fn().mockResolvedValue(stats("relay")),
      } as unknown as RTCPeerConnection;
      expect(await readConnectionRoute(pc)).toBe("relay");
    },
  );

  it("falls back if stats stall and ignores a late result", async () => {
    vi.useFakeTimers();
    let resolve!: (report: RTCStatsReport) => void;
    const pc = {
      connectionState: "connected",
      getStats: () =>
        new Promise<RTCStatsReport>((done) => {
          resolve = done;
        }),
    } as unknown as RTCPeerConnection;
    const result = vi.fn();
    void readConnectionRoute(pc).then(result);
    await vi.advanceTimersByTimeAsync(2000);
    expect(result).toHaveBeenCalledWith("checking");
    expect(vi.getTimerCount()).toBe(0);
    resolve(stats());
    await Promise.resolve();
    expect(result).toHaveBeenCalledTimes(1);
  });
  it.each(["host", "srflx", "prflx"])(
    "allows 250 MiB for confirmed %s direct candidates",
    (type) => {
      const route = routeFromStats(stats(type));
      expect(route).toBe("direct");
      expect(dropLimit(route)).toBe(MAX_TOTAL_SIZE);
    },
  );
  it.each([
    ["relay", "host"],
    ["host", "relay"],
  ])(
    "limits either end's relay candidate to 100 MiB (%s / %s)",
    (local, remote) => {
      const route = routeFromStats(stats(local, remote));
      expect(route).toBe("relay");
      expect(dropLimit(route)).toBe(MAX_RELAY_SIZE);
    },
  );
  it.each(["transport", "pair", "local", "remote"])(
    "does not infer direct when %s stats are missing",
    (missing) => {
      const report = stats();
      report.delete(missing);
      expect(routeFromStats(report)).toBe("checking");
      expect(dropLimit(routeFromStats(report))).toBe(MAX_RELAY_SIZE);
    },
  );
  it("requires a successful selected pair and known candidate types", () => {
    const report = stats();
    report.get("pair")!.state = "failed";
    expect(routeFromStats(report)).toBe("checking");
    expect(routeFromStats(stats("unknown"))).toBe("checking");
    expect(routeFromStats(new Map())).toBe("checking");
  });
  it("samples the route again and falls back safely when stats fail or disconnect", async () => {
    const pc = {
      connectionState: "connected",
      getStats: vi.fn().mockResolvedValue(stats()),
    };
    const connection = pc as unknown as RTCPeerConnection;
    expect(await readConnectionRoute(connection)).toBe("direct");
    pc.getStats.mockResolvedValueOnce(stats("relay"));
    expect(await readConnectionRoute(connection)).toBe("relay");
    pc.getStats.mockRejectedValueOnce(new Error("unavailable"));
    expect(await readConnectionRoute(connection)).toBe("checking");
    pc.getStats.mockImplementationOnce(async () => {
      pc.connectionState = "disconnected";
      return stats();
    });
    expect(await readConnectionRoute(connection)).toBe("checking");
    expect(await readConnectionRoute(null)).toBe("checking");
  });
});
