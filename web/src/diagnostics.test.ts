import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionDiagnostics, type DiagnosticsSnapshot } from "./diagnostics";

// Browser boundaries only: EventTargets, RTCStatsReport maps, and the parsed
// RTCIceCandidate properties (which live on the prototype in real browsers).
class Peer extends EventTarget {
  connectionState = "connected";
  iceConnectionState = "connected";
  iceGatheringState = "gathering";
  signalingState = "stable";
  getStats = vi
    .fn<() => Promise<RTCStatsReport>>()
    .mockResolvedValue(new Map());
  getSelectedCandidatePair = vi.fn().mockReturnValue(null);
  sctp = {
    transport: {
      iceTransport: { getSelectedCandidatePair: this.getSelectedCandidatePair },
    },
  };
}
class Channel extends EventTarget {
  readyState = "connecting";
  bufferedAmount = 0;
}

function event(target: EventTarget, name: string, fields = {}) {
  target.dispatchEvent(Object.assign(new Event(name), fields));
}
function browserCandidate(fields: Record<string, unknown> = {}) {
  const properties = {
    candidate:
      "candidate:1 1 udp 123 192.168.1.12 50123 typ host ufrag SECRET-UFRAG",
    type: "host",
    protocol: "udp",
    address: "192.168.1.12",
    port: 50123,
    relatedAddress: null,
    relatedPort: null,
    priority: 123,
    usernameFragment: "SECRET-UFRAG",
    ...fields,
  };
  return Object.create(
    Object.defineProperties(
      {},
      Object.fromEntries(
        Object.entries(properties).map(([key, value]) => [
          key,
          { get: () => value },
        ]),
      ),
    ),
  ) as RTCIceCandidate;
}
function report(
  options: {
    id?: string;
    timestamp?: number;
    sent?: number;
    received?: number;
    localType?: string;
  } = {},
) {
  const {
    id = "pair",
    timestamp = 1000,
    sent = 100,
    received = 200,
    localType = "host",
  } = options;
  return new Map<string, Record<string, unknown>>([
    [
      "transport",
      { id: "transport", type: "transport", selectedCandidatePairId: id },
    ],
    [
      id,
      {
        id,
        type: "candidate-pair",
        timestamp,
        state: "succeeded",
        localCandidateId: "local",
        remoteCandidateId: "remote",
        nominated: true,
        bytesSent: sent,
        bytesReceived: received,
        currentRoundTripTime: 0.025,
        requestsSent: 4,
        responsesReceived: 3,
      },
    ],
    [
      "local",
      {
        id: "local",
        type: "local-candidate",
        candidateType: localType,
        protocol: "udp",
        address: "192.168.1.12",
        port: 50123,
        priority: 123,
      },
    ],
    [
      "remote",
      {
        id: "remote",
        type: "remote-candidate",
        candidateType: "srflx",
        protocol: "udp",
        address: "2001:db8::123",
        port: 60123,
        relatedAddress: "10.1.2.3",
        relatedPort: 54321,
      },
    ],
  ]);
}
const collectors: ConnectionDiagnostics[] = [];
function setup(
  pc = new Peer(),
  publish?: (snapshot: DiagnosticsSnapshot) => void,
) {
  const snapshots: DiagnosticsSnapshot[] = [];
  const diagnostics = new ConnectionDiagnostics(
    pc as unknown as RTCPeerConnection,
    (value) => {
      snapshots.push(value);
      publish?.(value);
    },
  );
  collectors.push(diagnostics);
  return { pc, diagnostics, snapshots, latest: () => snapshots.at(-1)! };
}
async function tick() {
  await vi.advanceTimersByTimeAsync(2000);
}
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  collectors.splice(0).forEach((collector) => collector.stop("Test finished"));
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("local connection diagnostics", () => {
  it("publishes initial browser/state immediately and immutable detached values", async () => {
    vi.stubGlobal("navigator", { userAgent: "Test browser / 123" });
    const s = setup();
    const initial = s.latest();
    expect(initial).toMatchObject({
      browser: "Test browser / 123",
      connectionState: "connected",
      iceGatheringState: "gathering",
      route: "checking",
      candidates: [],
      pairs: [],
    });
    expect(initial.startedAt).toBe(initial.updatedAt);
    expect(Object.isFrozen(initial)).toBe(true);
    expect(Object.isFrozen(initial.events)).toBe(true);
    expect(Object.isFrozen(initial.events[0])).toBe(true);
    s.diagnostics.note("Another event");
    expect(initial.events).toHaveLength(1);
    expect(s.latest().events).toHaveLength(2);
    await flush();
  });

  it.each(["host", "relay"])(
    "uses transport selection, retains every pair state and full %s endpoints",
    async (localType) => {
      const pc = new Peer();
      const stats = report({ localType });
      Object.assign(stats.get("local")!, {
        relayProtocol: "tcp",
        tcpType: "passive",
        url: "turn:[2001:db8::45]:3478?transport=tcp",
      });
      stats.set("attempt", {
        id: "attempt",
        type: "candidate-pair",
        state: "failed",
        nominated: true,
      });
      pc.getStats.mockResolvedValue(stats);
      const s = setup(pc);
      await flush();
      expect(s.latest()).toMatchObject({
        route: localType === "relay" ? "relay" : "direct",
        bytesSent: 100,
        bytesReceived: 200,
        roundTripTime: 0.025,
      });
      expect(s.latest().pairs).toEqual([
        {
          id: "pair",
          localId: "local",
          remoteId: "remote",
          state: "succeeded",
          selected: true,
          nominated: true,
          bytesSent: 100,
          bytesReceived: 200,
          currentRoundTripTime: 0.025,
          requestsSent: 4,
          responsesReceived: 3,
        },
        { id: "attempt", state: "failed", selected: false, nominated: true },
      ]);
      expect(s.latest().candidates).toContainEqual(
        expect.objectContaining({
          side: "local",
          address: "192.168.1.12",
          port: 50123,
          relayProtocol: "tcp",
          tcpType: "passive",
          url: "turn:[2001:db8::45]:3478?transport=tcp",
        }),
      );
      expect(s.latest().candidates).toContainEqual(
        expect.objectContaining({
          side: "remote",
          address: "2001:db8::123",
          port: 60123,
          relatedAddress: "10.1.2.3",
          relatedPort: 54321,
        }),
      );
      expect(Object.isFrozen(s.latest().candidates[0])).toBe(true);
      expect(Object.isFrozen(s.latest().pairs[0])).toBe(true);
    },
  );

  it("uses the active ICE API when stats are incomplete, matching pair IDs when available", async () => {
    const pc = new Peer();
    const stats = report();
    stats.delete("transport");
    pc.getStats.mockResolvedValue(stats);
    pc.getSelectedCandidatePair.mockReturnValue({
      local: browserCandidate(),
      remote: browserCandidate({
        type: "srflx",
        address: "2001:db8::123",
        port: 60123,
        relatedAddress: "10.1.2.3",
        relatedPort: 54321,
      }),
    });
    const s = setup(pc);
    await flush();
    expect(s.latest().route).toBe("direct");
    expect(s.latest().pairs[0].selected).toBe(true);
    expect(s.latest().bytesSent).toBe(100);
    expect(s.latest().candidates).toHaveLength(2);
    pc.getStats.mockResolvedValue(new Map());
    pc.getSelectedCandidatePair.mockReturnValue({
      local: browserCandidate({ type: "relay" }),
      remote: browserCandidate(),
    });
    await tick();
    expect(s.latest().route).toBe("relay");
  });

  it.each([
    "unselected",
    "missing local",
    "missing remote",
    "failed",
    "unknown type",
    "empty",
  ])("does not infer a direct route from %s stats", async (mode) => {
    const pc = new Peer();
    const stats = report();
    if (mode === "unselected") stats.delete("transport");
    if (mode === "missing local") stats.delete("local");
    if (mode === "missing remote") stats.delete("remote");
    if (mode === "failed") stats.get("pair")!.state = "failed";
    if (mode === "unknown type") stats.get("local")!.candidateType = "unknown";
    if (mode === "empty") stats.clear();
    pc.getStats.mockResolvedValue(stats);
    pc.getSelectedCandidatePair.mockImplementation(() => {
      throw new Error("unsupported");
    });
    const s = setup(pc);
    await flush();
    expect(s.latest().route).toBe("checking");
    if (mode === "unselected") expect(s.latest().pairs[0].selected).toBe(false);
  });

  it("computes transport rates from monotonic report timestamps, not the wall clock", async () => {
    const pc = new Peer();
    pc.getStats.mockResolvedValue(report());
    const s = setup(pc);
    await flush();
    expect(s.latest().sendBytesPerSecond).toBeUndefined();
    vi.setSystemTime(Date.now() + 100_000);
    pc.getStats.mockResolvedValue(
      report({ timestamp: 1500, sent: 350, received: 1200 }),
    );
    await tick();
    expect(s.latest()).toMatchObject({
      sendBytesPerSecond: 500,
      receiveBytesPerSecond: 2000,
    });
    pc.getStats.mockResolvedValue(
      report({ timestamp: 2000, sent: 5, received: 10 }),
    );
    await tick();
    expect(s.latest().sendBytesPerSecond).toBeUndefined();
    expect(s.latest().receiveBytesPerSecond).toBeUndefined();
    pc.getStats.mockResolvedValue(
      report({ id: "new-pair", timestamp: 2500, sent: 1000, received: 1000 }),
    );
    await tick();
    expect(s.latest().sendBytesPerSecond).toBeUndefined();
    expect(s.latest().pairs.find((pair) => pair.id === "pair")?.selected).toBe(
      false,
    );
    pc.getStats.mockResolvedValue(
      report({ id: "new-pair", timestamp: 3500, sent: 1200, received: 1300 }),
    );
    await tick();
    expect(s.latest()).toMatchObject({
      sendBytesPerSecond: 200,
      receiveBytesPerSecond: 300,
    });
  });

  it("preserves last good data through partial/empty stats, but breaks rate baselines", async () => {
    const pc = new Peer();
    pc.getStats.mockResolvedValue(report());
    const s = setup(pc);
    await flush();
    const partial = report({ timestamp: 2000 });
    delete partial.get("pair")!.bytesSent;
    delete partial.get("pair")!.currentRoundTripTime;
    partial.get("pair")!.bytesReceived = 400;
    pc.getStats.mockResolvedValue(partial);
    await tick();
    expect(s.latest()).toMatchObject({
      bytesSent: 100,
      bytesReceived: 400,
      roundTripTime: 0.025,
      receiveBytesPerSecond: 200,
    });
    expect(s.latest().sendBytesPerSecond).toBeUndefined();
    expect(s.latest().pairs[0].bytesSent).toBe(100);
    pc.getStats.mockResolvedValue(new Map());
    await tick();
    expect(s.latest()).toMatchObject({
      route: "direct",
      bytesSent: 100,
      bytesReceived: 400,
    });
    expect(s.latest().receiveBytesPerSecond).toBeUndefined();
    pc.getStats.mockResolvedValue(
      report({ timestamp: 4000, sent: 500, received: 700 }),
    );
    await tick();
    expect(s.latest().sendBytesPerSecond).toBeUndefined();
    const changed = report({ id: "new-pair" });
    changed.delete("remote");
    pc.getStats.mockResolvedValue(changed);
    await tick();
    expect(s.latest().route).toBe("checking");
  });

  it.each([undefined, NaN, -1, 1000, 500])(
    "does not calculate rates from invalid/non-increasing timestamps (%s)",
    async (timestamp) => {
      const pc = new Peer();
      pc.getStats.mockResolvedValue(report());
      const s = setup(pc);
      await flush();
      const stats = report({ sent: 1000 });
      stats.get("pair")!.timestamp = timestamp;
      pc.getStats.mockResolvedValue(stats);
      await tick();
      expect(s.latest().sendBytesPerSecond).toBeUndefined();
    },
  );

  it("does not attribute old counters or RTT to a newly selected incomplete pair", async () => {
    const pc = new Peer();
    pc.getStats.mockResolvedValue(report());
    const s = setup(pc);
    await flush();
    const next = report({ id: "replacement" });
    delete next.get("replacement")!.bytesSent;
    delete next.get("replacement")!.bytesReceived;
    delete next.get("replacement")!.currentRoundTripTime;
    pc.getStats.mockResolvedValue(next);
    await tick();
    expect(s.latest().bytesSent).toBeUndefined();
    expect(s.latest().bytesReceived).toBeUndefined();
    expect(s.latest().roundTripTime).toBeUndefined();
    expect(s.latest().pairs.find((pair) => pair.id === "pair")?.bytesSent).toBe(
      100,
    );
  });

  it("clears a historical direct route when the selected pair fails even without transport stats", async () => {
    const pc = new Peer();
    pc.getStats.mockResolvedValue(report());
    const s = setup(pc);
    await flush();
    const failed = report();
    failed.delete("transport");
    failed.get("pair")!.state = "failed";
    pc.getStats.mockResolvedValue(failed);
    await tick();
    expect(s.latest().route).toBe("checking");
  });

  it("requires a fresh baseline after out-of-order stats and preserves zero counters", async () => {
    const pc = new Peer();
    pc.getStats.mockResolvedValue(report());
    const s = setup(pc);
    await flush();
    pc.getStats.mockResolvedValue(
      report({ timestamp: 500, sent: 0, received: 0 }),
    );
    await tick();
    expect(s.latest()).toMatchObject({ bytesSent: 0, bytesReceived: 0 });
    pc.getStats.mockResolvedValue(
      report({ timestamp: 2000, sent: 200, received: 400 }),
    );
    await tick();
    expect(s.latest().sendBytesPerSecond).toBeUndefined();
    pc.getStats.mockResolvedValue(
      report({ timestamp: 3000, sent: 200, received: 400 }),
    );
    await tick();
    expect(s.latest()).toMatchObject({
      sendBytesPerSecond: 0,
      receiveBytesPerSecond: 0,
    });
  });

  it("whitelists finite numeric fields and supports older stats' IP field", async () => {
    const pc = new Peer();
    const stats = report();
    delete stats.get("local")!.address;
    Object.assign(stats.get("local")!, {
      ip: "192.168.0.24",
      port: 0,
      relatedPort: -1,
      priority: Infinity,
    });
    Object.assign(stats.get("pair")!, {
      bytesSent: NaN,
      bytesReceived: -1,
      currentRoundTripTime: "0.5",
    });
    pc.getStats.mockResolvedValue(stats);
    const s = setup(pc);
    await flush();
    expect(s.latest().candidates[0]).toMatchObject({
      address: "192.168.0.24",
      port: 0,
    });
    expect(s.latest().candidates[0].relatedPort).toBeUndefined();
    expect(s.latest().candidates[0].priority).toBeUndefined();
    expect(s.latest().bytesSent).toBeUndefined();
    expect(s.latest().bytesReceived).toBeUndefined();
    expect(s.latest().roundTripTime).toBeUndefined();
  });

  it("isolates stats rejection and synchronous throws, retains good stats, then recovers", async () => {
    const pc = new Peer();
    pc.getStats.mockResolvedValue(report());
    const s = setup(pc, () => {
      throw new Error("UI broke");
    });
    await flush();
    pc.getStats.mockRejectedValueOnce(new Error("SECRET-TURN-PASSWORD"));
    await tick();
    expect(s.latest()).toMatchObject({
      statsError: "getStats failed",
      bytesSent: 100,
      route: "direct",
    });
    expect(JSON.stringify(s.latest())).not.toContain("SECRET");
    pc.getStats.mockImplementationOnce(() => {
      throw new Error("SECRET");
    });
    await tick();
    expect(s.latest().statsError).toBe("getStats failed");
    await tick();
    expect(s.latest().statsError).toBeUndefined();
  });

  it("times out without overlapping an unresolved getStats and ignores the late result", async () => {
    const pc = new Peer();
    let resolve!: (value: RTCStatsReport) => void;
    pc.getStats.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const s = setup(pc);
    await vi.advanceTimersByTimeAsync(1500);
    expect(s.latest().statsError).toBe("getStats timed out");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pc.getStats).toHaveBeenCalledTimes(1);
    resolve(report({ localType: "relay" }));
    await flush();
    expect(s.latest().route).toBe("checking");
    await tick();
    expect(pc.getStats).toHaveBeenCalledTimes(2);
    expect(s.latest().statsError).toBeUndefined();
  });

  it.each(["resolve", "reject"])(
    "freezes final data, removes listeners/timers, ignores pending %s after stop",
    async (settle) => {
      const pc = new Peer();
      let resolve!: (value: RTCStatsReport) => void;
      let reject!: (reason: Error) => void;
      pc.getStats.mockReturnValueOnce(
        new Promise((done, fail) => {
          resolve = done;
          reject = fail;
        }),
      );
      const added = vi.spyOn(pc, "addEventListener");
      const removed = vi.spyOn(pc, "removeEventListener");
      const s = setup(pc);
      const channel = new Channel();
      const channelAdded = vi.spyOn(channel, "addEventListener");
      const channelRemoved = vi.spyOn(channel, "removeEventListener");
      s.diagnostics.bindChannel(channel as unknown as RTCDataChannel);
      channel.readyState = "open";
      channel.bufferedAmount = 543;
      s.diagnostics.stop("Done");
      const final = s.latest();
      expect(final).toMatchObject({
        connectionState: "connected",
        channelState: "open",
        bufferedAmount: 543,
        endedAt: Date.now(),
      });
      expect(final.events.at(-1)?.message).toBe("Done");
      expect(removed).toHaveBeenCalledTimes(added.mock.calls.length);
      expect(channelRemoved).toHaveBeenCalledTimes(
        channelAdded.mock.calls.length,
      );
      expect(vi.getTimerCount()).toBe(0);
      pc.connectionState = "closed";
      event(pc, "connectionstatechange");
      event(channel, "close");
      s.diagnostics.note("Ignored");
      s.diagnostics.addRemoteCandidate({ candidate: "ignored" });
      s.diagnostics.bindChannel(new Channel() as unknown as RTCDataChannel);
      s.diagnostics.stop("Ignored");
      if (settle === "resolve") resolve(report());
      else reject(new Error("late rejection"));
      await tick();
      expect(s.latest()).toBe(final);
      expect(pc.getStats).toHaveBeenCalledTimes(1);
      const fresh = setup();
      expect(fresh.latest().endedAt).toBeUndefined();
      expect(fresh.latest().candidates).toEqual([]);
      expect(fresh.latest().events).toHaveLength(1);
    },
  );

  it("uses additive peer/datachannel listeners, captures state transitions and channel buffering", async () => {
    const s = setup();
    const existing = vi.fn();
    s.pc.addEventListener("icegatheringstatechange", existing);
    for (const [field, name, value] of [
      ["iceGatheringState", "icegatheringstatechange", "complete"],
      ["iceConnectionState", "iceconnectionstatechange", "completed"],
      ["signalingState", "signalingstatechange", "have-local-offer"],
      ["connectionState", "connectionstatechange", "disconnected"],
    ] as const) {
      s.pc[field] = value;
      event(s.pc, name);
      expect(s.latest()[field]).toBe(value);
      expect(s.latest().events.at(-1)?.message).toBe(`${name}: ${value}`);
    }
    expect(existing).toHaveBeenCalledOnce();
    const channel = new Channel();
    event(s.pc, "datachannel", { channel });
    s.diagnostics.bindChannel(channel as unknown as RTCDataChannel);
    for (const name of ["open", "closing", "close", "error"]) {
      channel.readyState = name === "open" ? "open" : "closing";
      channel.bufferedAmount = 1234;
      event(channel, name);
      expect(s.latest()).toMatchObject({
        channelState: channel.readyState,
        bufferedAmount: 1234,
      });
      expect(s.latest().events.at(-1)?.message).toBe(`Data channel: ${name}`);
    }
    const before = s.latest().events.length;
    event(channel, "message", { data: "SECRET file content" });
    for (let i = 0; i < 250; i++) event(channel, "bufferedamountlow");
    expect(s.latest().events).toHaveLength(before);
    await flush();
  });

  it("records route changes and retains the last confirmed route after failure", async () => {
    const pc = new Peer();
    pc.getStats.mockResolvedValue(report());
    const s = setup(pc);
    await flush();
    expect(
      s
        .latest()
        .events.some((event) =>
          event.message.includes("Selected route: direct"),
        ),
    ).toBe(true);
    pc.getStats.mockResolvedValue(
      report({ id: "relay-pair", localType: "relay" }),
    );
    await tick();
    expect(
      s
        .latest()
        .events.some((event) =>
          event.message.includes("Selected route: relay"),
        ),
    ).toBe(true);
    pc.connectionState = "failed";
    event(pc, "connectionstatechange");
    s.diagnostics.stop("Connection ended");
    expect(s.latest().route).toBe("relay");
    expect(s.latest().connectionState).toBe("failed");
    expect(s.latest().sendBytesPerSecond).toBeUndefined();
  });

  it("retains gathering attempts, parses remote candidates with the browser and excludes secrets", async () => {
    const s = setup();
    const local = browserCandidate({
      url: "turn:SECRET-USER:SECRET-PASS@turn.example:3478?transport=udp&credential=SECRET-QUERY",
    });
    event(s.pc, "icecandidate", { candidate: local });
    const init = {
      candidate:
        "candidate:2 1 udp 456 203.0.113.12 40000 typ srflx raddr 10.0.0.9 rport 12345 ufrag SECRET-REMOTE",
      sdpMid: "0",
      usernameFragment: "SECRET-REMOTE",
    };
    const parsed = browserCandidate({
      candidate: init.candidate,
      address: "203.0.113.12",
      port: 40000,
      relatedAddress: "10.0.0.9",
      relatedPort: 12345,
      type: "srflx",
    });
    const parse = vi.fn(function () {
      return parsed;
    });
    vi.stubGlobal("RTCIceCandidate", parse);
    s.diagnostics.addRemoteCandidate(init);
    expect(parse).toHaveBeenCalledWith(init);
    expect(s.latest().candidates).toContainEqual(
      expect.objectContaining({
        side: "remote",
        address: "203.0.113.12",
        port: 40000,
        relatedAddress: "10.0.0.9",
        relatedPort: 12345,
      }),
    );
    event(s.pc, "icecandidate", { candidate: null });
    s.diagnostics.addRemoteCandidate({ candidate: "" });
    expect(parse).toHaveBeenCalledTimes(1);
    const stats = report();
    Object.assign(stats.get("local")!, {
      usernameFragment: "SECRET",
      password: "SECRET",
      credential: "SECRET",
      sdp: "SECRET",
      url: "turn:SECRET:SECRET@turn.example:3478?transport=udp&password=SECRET",
    });
    stats.set("certificate", {
      id: "certificate",
      type: "certificate",
      base64Certificate: "SECRET",
    });
    s.pc.getStats.mockResolvedValue(stats);
    await tick();
    expect(s.latest().candidates).toHaveLength(3);
    expect(
      s.latest().candidates.find((candidate) => candidate.id === "local")?.url,
    ).toBe("turn:turn.example:3478?transport=udp");
    expect(JSON.stringify(s.latest())).not.toMatch(
      /SECRET|usernameFragment|password|credential|sdp|base64Certificate/,
    );
    expect(s.latest().events.map((entry) => entry.message)).toContain(
      "Local ICE gathering complete",
    );
    expect(s.latest().events.map((entry) => entry.message)).toContain(
      "Remote ICE gathering complete",
    );
  });

  it("records only numerical ICE errors and sanitized server URLs, not raw error text", () => {
    const s = setup();
    event(s.pc, "icecandidateerror", {
      errorCode: 701,
      url: "turn:SECRET:SECRET@[2001:db8::1]:3478?transport=tcp&password=SECRET",
      errorText: "SECRET username/password raw SDP",
    });
    expect(s.latest().events.at(-1)?.message).toBe(
      "ICE candidate error 701 (turn:[2001:db8::1]:3478?transport=tcp)",
    );
    expect(JSON.stringify(s.latest())).not.toContain("SECRET");
    vi.stubGlobal(
      "RTCIceCandidate",
      vi.fn(function () {
        throw new Error("SECRET");
      }),
    );
    expect(() =>
      s.diagnostics.addRemoteCandidate({ candidate: "invalid SECRET" }),
    ).not.toThrow();
    expect(s.latest().events.at(-1)?.message).toBe(
      "Remote ICE candidate could not be parsed",
    );
  });

  it("bounds candidate, pair, and event histories while retaining unsuccessful attempts", async () => {
    const s = setup();
    for (let i = 0; i < 150; i++) {
      event(s.pc, "icecandidate", {
        candidate: browserCandidate({ port: 10000 + i }),
      });
    }
    expect(s.latest().candidates).toHaveLength(128);
    expect(s.latest().candidates[0].port).toBe(10022);
    const stats = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < 300; i++)
      stats.set(`pair-${i}`, {
        id: `pair-${i}`,
        type: "candidate-pair",
        state: i % 2 ? "failed" : "in-progress",
      });
    s.pc.getStats.mockResolvedValue(stats);
    await tick();
    expect(s.latest().pairs).toHaveLength(256);
    expect(s.latest().pairs.some((pair) => pair.state === "failed")).toBe(true);
    for (let i = 0; i < 150; i++) s.diagnostics.note(`Event ${i}`);
    expect(s.latest().events).toHaveLength(100);
    expect(s.latest().events[0].message).toBe("Event 50");
    s.diagnostics.stop("Done");
    expect(s.latest().events).toHaveLength(100);
  });
});
