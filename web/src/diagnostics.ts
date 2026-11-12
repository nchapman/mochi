import { routeFromStats } from "./connection-route";

export type DiagnosticCandidate = {
  id?: string;
  side: "local" | "remote";
  type?: string;
  protocol?: string;
  address?: string;
  port?: number;
  relatedAddress?: string;
  relatedPort?: number;
  relayProtocol?: string;
  tcpType?: string;
  priority?: number;
  url?: string;
};

export type DiagnosticPair = {
  id: string;
  localId?: string;
  remoteId?: string;
  state?: string;
  selected: boolean;
  nominated?: boolean;
  bytesSent?: number;
  bytesReceived?: number;
  currentRoundTripTime?: number;
  requestsSent?: number;
  responsesReceived?: number;
};

export type DiagnosticsSnapshot = {
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  browser: string;
  connectionState: string;
  iceConnectionState: string;
  iceGatheringState: string;
  signalingState: string;
  channelState?: string;
  bufferedAmount?: number;
  route: "direct" | "relay" | "checking";
  /** Selected ICE pair's network-transport counters, not file progress. */
  bytesSent?: number;
  bytesReceived?: number;
  sendBytesPerSecond?: number;
  receiveBytesPerSecond?: number;
  /** Selected ICE pair RTT in seconds. */
  roundTripTime?: number;
  candidates: DiagnosticCandidate[];
  pairs: DiagnosticPair[];
  events: { at: number; message: string }[];
  statsError?: string;
};

const SAMPLE_INTERVAL = 2000;
const STATS_TIMEOUT = 1500;
const MAX_CANDIDATES = 128;
const MAX_PAIRS = 256;
const MAX_EVENTS = 100;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;
const number = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;

// Keep the full server endpoint, but never URL userinfo or arbitrary query data.
// TURN/STUN URLs are opaque URLs, so URL.username is not sufficient here.
function serverUrl(value: unknown): string | undefined {
  const match = text(value)?.match(
    /^(stuns?|turns?):(?:\/\/)?([^/?#]+)(?:\?([^#]*))?(?:#.*)?$/i,
  );
  if (!match) return undefined;
  const endpoint = match[2].slice(match[2].lastIndexOf("@") + 1);
  const transport = new URLSearchParams(match[3]).get("transport");
  return `${match[1]}:${endpoint}${transport === "udp" || transport === "tcp" ? `?transport=${transport}` : ""}`;
}

function candidateFields(
  source: Record<string, unknown>,
  side: DiagnosticCandidate["side"],
  fromStats = false,
): DiagnosticCandidate {
  const candidate: DiagnosticCandidate = { side };
  const strings = {
    id: fromStats ? source.id : undefined,
    type: fromStats ? source.candidateType : source.type,
    protocol: source.protocol,
    address: source.address ?? (fromStats ? source.ip : undefined),
    relatedAddress: source.relatedAddress,
    relayProtocol: source.relayProtocol,
    tcpType: source.tcpType,
    url: serverUrl(source.url),
  };
  for (const [key, value] of Object.entries(strings)) {
    const valid = text(value);
    if (valid !== undefined) Object.assign(candidate, { [key]: valid });
  }
  for (const key of ["port", "relatedPort", "priority"] as const) {
    const valid = number(source[key]);
    if (valid !== undefined) candidate[key] = valid;
  }
  return candidate;
}

function sameEndpoint(a: DiagnosticCandidate, b: DiagnosticCandidate): boolean {
  return (
    a.side === b.side &&
    a.address !== undefined &&
    a.port !== undefined &&
    a.address === b.address &&
    a.port === b.port &&
    a.type === b.type &&
    a.protocol === b.protocol &&
    a.relatedAddress === b.relatedAddress &&
    a.relatedPort === b.relatedPort
  );
}

/** In-memory only. Call stop before closing the peer connection. */
export class ConnectionDiagnostics {
  private readonly snapshot: DiagnosticsSnapshot;
  private stopped = false;
  private pending = false;
  private timer?: ReturnType<typeof setInterval>;
  private deadline?: ReturnType<typeof setTimeout>;
  private readonly listeners: (() => void)[] = [];
  private readonly channelListeners: (() => void)[] = [];
  private channel?: RTCDataChannel;
  private lastConfirmedRoute: DiagnosticsSnapshot["route"] = "checking";
  private baseline?: {
    id: string;
    timestamp: number;
    sent?: number;
    received?: number;
  };

  constructor(
    private readonly pc: RTCPeerConnection,
    private readonly publish: (snapshot: DiagnosticsSnapshot) => void,
  ) {
    const now = Date.now();
    this.snapshot = {
      startedAt: now,
      updatedAt: now,
      browser: typeof navigator === "undefined" ? "" : navigator.userAgent,
      connectionState: pc.connectionState,
      iceConnectionState: pc.iceConnectionState,
      iceGatheringState: pc.iceGatheringState,
      signalingState: pc.signalingState,
      route: "checking",
      candidates: [],
      pairs: [],
      events: [{ at: now, message: "Diagnostics started (local memory only)" }],
    };
    for (const name of [
      "connectionstatechange",
      "iceconnectionstatechange",
      "icegatheringstatechange",
      "signalingstatechange",
    ]) {
      this.listen(pc, name, () => {
        this.readStates();
        const state =
          name === "connectionstatechange"
            ? pc.connectionState
            : name === "iceconnectionstatechange"
              ? pc.iceConnectionState
              : name === "icegatheringstatechange"
                ? pc.iceGatheringState
                : pc.signalingState;
        this.note(`${name}: ${state}`);
      });
    }
    this.listen(pc, "icecandidate", (event) => {
      const candidate = (event as RTCPeerConnectionIceEvent).candidate;
      if (candidate?.candidate) {
        this.rememberCandidate(
          candidateFields(
            candidate as unknown as Record<string, unknown>,
            "local",
          ),
        );
        this.emit();
      } else {
        this.note("Local ICE gathering complete");
      }
    });
    this.listen(pc, "icecandidateerror", (event) => {
      const error = event as RTCPeerConnectionIceErrorEvent;
      this.note(
        `ICE candidate error ${number(error.errorCode) ?? "unknown"}${serverUrl(error.url) ? ` (${serverUrl(error.url)})` : ""}`,
      );
    });
    this.listen(pc, "datachannel", (event) => {
      this.bindChannel((event as RTCDataChannelEvent).channel);
    });
    this.emit();
    if (!this.stopped) {
      this.timer = setInterval(() => this.sample(), SAMPLE_INTERVAL);
      this.sample();
    }
  }

  bindChannel(channel: RTCDataChannel): void {
    if (this.stopped || this.channel === channel) return;
    this.channelListeners.splice(0).forEach((remove) => remove());
    this.channel = channel;
    for (const name of ["open", "closing", "close", "error"]) {
      this.listen(
        channel,
        name,
        () => this.note(`Data channel: ${name}`),
        this.channelListeners,
      );
    }
    this.note("Data channel attached");
  }

  addRemoteCandidate(candidate: RTCIceCandidateInit): void {
    if (this.stopped) return;
    if (!candidate.candidate) {
      this.note("Remote ICE gathering complete");
      return;
    }
    try {
      // Let the browser parse candidate grammar; never retain the raw line/ufrag.
      const parsed = new RTCIceCandidate(candidate);
      this.rememberCandidate(
        candidateFields(parsed as unknown as Record<string, unknown>, "remote"),
      );
      this.emit();
    } catch {
      this.note("Remote ICE candidate could not be parsed");
    }
  }

  /** Caller-supplied, non-secret lifecycle messages only; never pass SDP or errors. */
  note(message: string): void {
    if (this.stopped) return;
    this.record(message);
    this.emit();
  }

  private record(message: string): void {
    this.snapshot.events.push({ at: Date.now(), message });
    if (this.snapshot.events.length > MAX_EVENTS) this.snapshot.events.shift();
  }

  stop(reason: string): void {
    if (this.stopped) return;
    this.readStates();
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.deadline);
    this.listeners.splice(0).forEach((remove) => remove());
    this.channelListeners.splice(0).forEach((remove) => remove());
    this.snapshot.endedAt = Date.now();
    this.snapshot.route = this.lastConfirmedRoute;
    this.snapshot.sendBytesPerSecond = undefined;
    this.snapshot.receiveBytesPerSecond = undefined;
    this.record(reason);
    this.emit();
  }

  private listen(
    target: EventTarget,
    name: string,
    callback: (event: Event) => void,
    removers = this.listeners,
  ): void {
    const listener = (event: Event) => {
      if (this.stopped) return;
      try {
        callback(event);
      } catch {
        /* Diagnostics must not interrupt transfer handlers. */
      }
    };
    target.addEventListener(name, listener);
    removers.push(() => target.removeEventListener(name, listener));
  }

  private readStates(): void {
    Object.assign(this.snapshot, {
      connectionState: this.pc.connectionState,
      iceConnectionState: this.pc.iceConnectionState,
      iceGatheringState: this.pc.iceGatheringState,
      signalingState: this.pc.signalingState,
    });
    if (this.channel) {
      this.snapshot.channelState = this.channel.readyState;
      this.snapshot.bufferedAmount = this.channel.bufferedAmount;
    }
    if (this.pc.connectionState !== "connected")
      this.snapshot.route = "checking";
  }

  private emit(): void {
    if (!this.stopped) this.readStates();
    this.snapshot.updatedAt = this.snapshot.endedAt ?? Date.now();
    // Detached, frozen values: neither later samples nor consumers mutate history.
    const value = {
      ...this.snapshot,
      candidates: this.snapshot.candidates.map((candidate) =>
        Object.freeze({ ...candidate }),
      ),
      pairs: this.snapshot.pairs.map((pair) => Object.freeze({ ...pair })),
      events: this.snapshot.events.map((event) => Object.freeze({ ...event })),
    };
    Object.freeze(value.candidates);
    Object.freeze(value.pairs);
    Object.freeze(value.events);
    try {
      this.publish(Object.freeze(value));
    } catch {
      /* UI failures are isolated. */
    }
  }

  private rememberCandidate(candidate: DiagnosticCandidate): void {
    const candidates = this.snapshot.candidates;
    const previous = candidates.find(
      (entry) =>
        entry.side === candidate.side &&
        ((candidate.id !== undefined && entry.id === candidate.id) ||
          ((!entry.id || !candidate.id) && sameEndpoint(entry, candidate))),
    );
    if (previous) Object.assign(previous, candidate);
    else candidates.push(candidate);
    if (candidates.length > MAX_CANDIDATES) candidates.shift();
  }

  private clearRates(): void {
    this.baseline = undefined;
    this.snapshot.sendBytesPerSecond = undefined;
    this.snapshot.receiveBytesPerSecond = undefined;
  }

  private sample(): void {
    if (this.stopped || this.pending) return;
    this.pending = true;
    let expired = false;
    const fail = (message: string) => {
      this.clearRates();
      this.snapshot.statsError = message;
      this.emit();
    };
    this.deadline = setTimeout(() => {
      expired = true;
      if (!this.stopped) fail("getStats timed out");
      // getStats cannot be cancelled. Keep pending until the original settles.
    }, STATS_TIMEOUT);
    const finish = (stats?: RTCStatsReport) => {
      clearTimeout(this.deadline);
      this.pending = false;
      if (this.stopped || expired) return;
      try {
        if (!stats) {
          fail("getStats failed");
          return;
        }
        this.readStats(stats);
        this.snapshot.statsError = undefined;
        this.emit();
      } catch {
        fail("getStats could not be read");
      }
    };
    try {
      // Both handlers consume rejection; no racing promise is left unobserved.
      void this.pc.getStats().then(
        (stats) => finish(stats),
        () => finish(),
      );
    } catch {
      finish();
    }
  }

  private readStats(stats: RTCStatsReport): void {
    const selected = new Set<string>();
    stats.forEach((report) => {
      if (report.type === "transport" && text(report.selectedCandidatePairId))
        selected.add(report.selectedCandidatePairId);
      if (
        report.type === "local-candidate" ||
        report.type === "remote-candidate"
      ) {
        this.rememberCandidate(
          candidateFields(
            report,
            report.type === "local-candidate" ? "local" : "remote",
            true,
          ),
        );
      }
    });

    let activeRoute: DiagnosticsSnapshot["route"] = "checking";
    try {
      const active =
        this.pc.sctp?.transport.iceTransport.getSelectedCandidatePair?.();
      if (active) {
        const local = candidateFields(
          active.local as unknown as Record<string, unknown>,
          "local",
        );
        const remote = candidateFields(
          active.remote as unknown as Record<string, unknown>,
          "remote",
        );
        this.rememberCandidate(local);
        this.rememberCandidate(remote);
        if (local.type === "relay" || remote.type === "relay")
          activeRoute = "relay";
        else if (
          ["host", "srflx", "prflx"].includes(local.type ?? "") &&
          ["host", "srflx", "prflx"].includes(remote.type ?? "")
        )
          activeRoute = "direct";
        if (!selected.size) {
          stats.forEach((report) => {
            if (report.type !== "candidate-pair") return;
            const a = stats.get(report.localCandidateId);
            const b = stats.get(report.remoteCandidateId);
            if (
              a &&
              b &&
              sameEndpoint(local, candidateFields(a, "local", true)) &&
              sameEndpoint(remote, candidateFields(b, "remote", true))
            )
              selected.add(report.id);
          });
        }
      }
    } catch {
      /* Optional browser API may not be usable yet. */
    }

    const previousSelected = this.snapshot.pairs
      .filter((pair) => pair.selected)
      .map((pair) => pair.id);
    const selectionChanged =
      selected.size > 0 &&
      (selected.size !== previousSelected.length ||
        previousSelected.some((id) => !selected.has(id)));
    if (selectionChanged) {
      // Last-good values belong to a particular transport pair, not its successor.
      this.snapshot.bytesSent = undefined;
      this.snapshot.bytesReceived = undefined;
      this.snapshot.roundTripTime = undefined;
      this.clearRates();
    }
    if (selected.size)
      this.snapshot.pairs.forEach((pair) => {
        pair.selected = selected.has(pair.id);
      });
    stats.forEach((report) => {
      if (report.type !== "candidate-pair" || !text(report.id)) return;
      const previous = this.snapshot.pairs.find(
        (pair) => pair.id === report.id,
      );
      const pair: DiagnosticPair = {
        ...previous,
        id: report.id,
        selected: selected.size
          ? selected.has(report.id)
          : (previous?.selected ?? false),
      };
      for (const [key, source] of [
        ["localId", "localCandidateId"],
        ["remoteId", "remoteCandidateId"],
        ["state", "state"],
      ] as const) {
        const valid = text(report[source]);
        if (valid !== undefined) pair[key] = valid;
      }
      if (typeof report.nominated === "boolean")
        pair.nominated = report.nominated;
      for (const key of [
        "bytesSent",
        "bytesReceived",
        "currentRoundTripTime",
        "requestsSent",
        "responsesReceived",
      ] as const) {
        const valid = number(report[key]);
        if (valid !== undefined) pair[key] = valid;
      }
      if (previous) Object.assign(previous, pair);
      else this.snapshot.pairs.push(pair);
    });
    while (this.snapshot.pairs.length > MAX_PAIRS) {
      const index = this.snapshot.pairs.findIndex((pair) => !pair.selected);
      this.snapshot.pairs.splice(index < 0 ? 0 : index, 1);
    }

    const id = selected.size === 1 ? [...selected][0] : undefined;
    const report = id ? stats.get(id) : undefined;
    const route = routeFromStats(stats);
    if (this.pc.connectionState !== "connected")
      this.snapshot.route = "checking";
    else if (activeRoute !== "checking") this.snapshot.route = activeRoute;
    else if (route !== "checking") this.snapshot.route = route;
    else if (
      selectionChanged ||
      [...(selected.size ? selected : previousSelected)].some((pairId) => {
        const state = stats.get(pairId)?.state;
        return state && state !== "succeeded";
      })
    )
      this.snapshot.route = "checking";

    if (this.snapshot.route !== "checking") {
      if (this.snapshot.route !== this.lastConfirmedRoute || selectionChanged) {
        this.record(
          `Selected route: ${this.snapshot.route}${id ? ` (pair ${id})` : ""}`,
        );
      }
      this.lastConfirmedRoute = this.snapshot.route;
    }

    // Do not mix counters from multiple transports or infer selection from nomination.
    if (!report || report.type !== "candidate-pair") {
      this.clearRates();
      return;
    }
    const timestamp = number(report.timestamp);
    const sent = number(report.bytesSent);
    const received = number(report.bytesReceived);
    const rtt = number(report.currentRoundTripTime);
    if (sent !== undefined) this.snapshot.bytesSent = sent;
    if (received !== undefined) this.snapshot.bytesReceived = received;
    if (rtt !== undefined) this.snapshot.roundTripTime = rtt;
    const previous = this.baseline;
    const elapsed =
      timestamp !== undefined && previous && previous.id === id
        ? timestamp - previous.timestamp
        : 0;
    const rate = (current?: number, before?: number) =>
      elapsed > 0 &&
      current !== undefined &&
      before !== undefined &&
      current >= before
        ? ((current - before) * 1000) / elapsed
        : undefined;
    this.snapshot.sendBytesPerSecond = rate(sent, previous?.sent);
    this.snapshot.receiveBytesPerSecond = rate(received, previous?.received);
    this.baseline =
      timestamp !== undefined &&
      (!previous || previous.id !== id || timestamp > previous.timestamp)
        ? { id: report.id, timestamp, sent, received }
        : undefined;
  }
}
