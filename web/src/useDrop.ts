import { useEffect, useRef, useState } from "react";
import { FileTransfer, type Transfers } from "./transfer";
import { normalizeCode, type ConnectionRoute } from "./protocol";
import { readConnectionRoute } from "./connection-route";
import { ConnectionDiagnostics, type DiagnosticsSnapshot } from "./diagnostics";
import { parsePairingInvite, type PairingInvite } from "./pairing-link";
import {
  readDeviceName,
  rememberDeviceName,
  shuffleDeviceName,
} from "./device-name";

export type Status =
  | "loading"
  | "waiting"
  | "connecting"
  | "connected"
  | "disconnected"
  | "expired";
type Identity = { name: string; code: string; expiresAt: number };
type ErrorSource = "general" | "code";

export function useDrop() {
  const [generation, setGeneration] = useState(0);
  const [identity, setIdentity] = useState<Identity>();
  const [{ name, remembered: nameRemembered }, setDeviceName] = useState(() => {
    // Cosmetic names can be chosen locally; pairing codes remain server-issued.
    // Settle the name and its caption before the first paint, not on welcome.
    const name = readDeviceName() ?? shuffleDeviceName("");
    return { name, remembered: rememberDeviceName(name) };
  });
  const nameRef = useRef(name);
  const [peer, setPeer] = useState("");
  const [status, setStatus] = useState<Status>("loading");
  const [route, setRoute] = useState<ConnectionRoute>("checking");
  const [displayRoute, setDisplayRoute] = useState<ConnectionRoute>("checking");
  const [failure, setFailure] = useState<{
    message: string;
    source: ErrorSource;
  }>({ message: "", source: "general" });
  const setError = (message: string, source: ErrorSource = "general") => {
    setFailure({ message, source });
  };
  const [joining, setJoining] = useState(false);
  const [transfers, setTransfers] = useState<Transfers>({});
  // Keep the last connection available for inspection until another pairing starts.
  const [diagnostics, setDiagnostics] = useState<DiagnosticsSnapshot>();
  const engine = useRef<FileTransfer | null>(null);
  const connection = useRef<RTCPeerConnection | null>(null);
  const routeSample = useRef(0);
  const socket = useRef<WebSocket | null>(null);
  const pendingInvite = useRef<PairingInvite | null | undefined>(undefined);

  const chooseName = (next: string) => {
    nameRef.current = next;
    setDeviceName({ name: next, remembered: rememberDeviceName(next) });
    setIdentity((current) => (current ? { ...current, name: next } : current));
  };

  const refreshRoute = async (pc: RTCPeerConnection) => {
    const sample = ++routeSample.current;
    const next = await readConnectionRoute(pc);
    // A slower background sample must not overwrite a newer offer/accept check.
    if (connection.current === pc && routeSample.current === sample) {
      setRoute(next);
      // A missing observation isn't a route change. Retain only the badge;
      // admission and size limits still use the fresh, conservative sample.
      setDisplayRoute((previous) =>
        next === "checking" && pc.connectionState === "connected"
          ? previous
          : next,
      );
    }
    return next;
  };

  useEffect(() => {
    let alive = true;
    let pc: RTCPeerConnection | undefined;
    let channel: RTCDataChannel | undefined;
    let observer: ConnectionDiagnostics | undefined;
    let connected = false;
    let terminal = false;
    let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let connectionTimer: ReturnType<typeof setTimeout> | undefined;
    let joinTimer: ReturnType<typeof setTimeout> | undefined;
    let routeTimer: ReturnType<typeof setTimeout> | undefined;
    const pendingCandidates: RTCIceCandidateInit[] = [];
    setIdentity(undefined);
    setPeer("");
    setStatus("loading");
    setRoute("checking");
    setDisplayRoute("checking");
    // Keep the invite across StrictMode's effect replay, consume it only once
    // the live socket is ready, and remove the bearer code from browser history.
    if (pendingInvite.current === undefined) {
      pendingInvite.current = parsePairingInvite(location.hash);
      if (pendingInvite.current) {
        history.replaceState(
          history.state,
          "",
          location.pathname + location.search,
        );
      }
    }
    setError(pendingInvite.current?.error ?? "", "code");
    setJoining(false);
    setTransfers({});

    if (!window.isSecureContext || !window.RTCPeerConnection) {
      setStatus("disconnected");
      setError("Mochi needs HTTPS (or localhost) and a browser with WebRTC.");
      return;
    }
    const ws = new WebSocket(
      `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`,
    );
    socket.current = ws;
    const fail = (message: string, next: Status = "disconnected") => {
      if (!alive || terminal) return;
      terminal = true;
      clearTimeout(connectionTimer);
      clearTimeout(disconnectTimer);
      clearTimeout(joinTimer);
      clearTimeout(routeTimer);
      connected = false;
      observer?.stop(
        next === "expired" ? "Pairing code expired" : "Connection ended",
      );
      engine.current?.disconnect();
      channel?.close();
      pc?.close();
      ws.close();
      setJoining(false);
      setStatus(next);
      setError(message);
    };
    const send = (message: unknown) => {
      if (ws.readyState !== WebSocket.OPEN)
        throw new Error("Pairing connection lost. Start a new drop.");
      ws.send(JSON.stringify(message));
    };
    const updateRoute = async () => {
      const current = pc;
      if (!current || !alive || terminal) return;
      clearTimeout(routeTimer);
      await refreshRoute(current);
      if (alive && !terminal && pc === current && connected) {
        // Stats can lag channel opening, and selected ICE pairs can change
        // without a connection-state event. Sample sequentially, not per packet.
        clearTimeout(routeTimer);
        routeTimer = setTimeout(() => void updateRoute(), 2000);
      }
    };
    const bindChannel = (next: RTCDataChannel) => {
      if (channel) {
        next.close();
        return;
      }
      channel = next;
      observer?.bindChannel(next);
      engine.current = new FileTransfer(
        next,
        (value) => {
          if (alive) setTransfers(value);
        },
        fail,
      );
      next.onopen = () => {
        if (!alive || terminal) return;
        connected = true;
        clearTimeout(connectionTimer);
        setStatus("connected");
        setError("");
        void updateRoute();
      };
      next.onclose = () =>
        fail(
          "Your other device disconnected. Your completed downloads are still here.",
        );
      next.onerror = () =>
        fail("The connection was interrupted. Start a new drop to try again.");
    };
    connectionTimer = setTimeout(
      () => fail("Could not reach Mochi. Check your connection and try again."),
      20_000,
    );
    let messages = Promise.resolve();
    ws.onmessage = (event) => {
      messages = messages
        .then(async () => {
          if (!alive || terminal) return;
          const message = JSON.parse(event.data);
          switch (message.type) {
            case "welcome": {
              clearTimeout(connectionTimer);
              const name = readDeviceName() || nameRef.current || message.name;
              chooseName(name);
              // Send the cosmetic name before any automatic QR join. Names
              // never replace the single-use code or imply device trust.
              if (name !== message.name) send({ type: "rename", name });
              setIdentity({
                name,
                code: message.code,
                expiresAt: Date.now() + message.expires_in * 1000,
              });
              setStatus("waiting");
              if (pendingInvite.current?.code) {
                const code = pendingInvite.current.code;
                pendingInvite.current = null;
                send({ type: "join", code });
                ws.dispatchEvent(new Event("mochi-join"));
                setJoining(true);
              }
              break;
            }
            case "peer_renamed":
              setPeer(message.name);
              break;
            case "paired": {
              clearTimeout(joinTimer);
              setJoining(false);
              setPeer(message.name);
              setStatus("connecting");
              setError("");
              pc = new RTCPeerConnection({ iceServers: message.ice_servers });
              observer = new ConnectionDiagnostics(pc, setDiagnostics);
              observer.note(
                message.initiator
                  ? "Pairing complete · initiating"
                  : "Pairing complete · responding",
              );
              pc.onicecandidate = ({ candidate }) => {
                if (!candidate || terminal || !alive) return;
                try {
                  send({
                    type: "signal",
                    signal: {
                      kind: "candidate",
                      candidate: candidate.candidate,
                      sdpMid: candidate.sdpMid,
                      sdpMLineIndex: candidate.sdpMLineIndex,
                    },
                  });
                } catch (error) {
                  fail(
                    error instanceof Error ? error.message : "Connection lost.",
                  );
                }
              };
              connection.current = pc;
              pc.ondatachannel = ({ channel }) => bindChannel(channel);
              pc.onconnectionstatechange = () => {
                clearTimeout(disconnectTimer);
                void updateRoute();
                if (pc?.connectionState === "failed")
                  fail(
                    "These networks could not connect. Try another network or configure an external TURN server.",
                  );
                if (pc?.connectionState === "disconnected")
                  disconnectTimer = setTimeout(
                    () =>
                      fail(
                        "Your other device went away. Start a new drop to reconnect.",
                      ),
                    10_000,
                  );
              };
              connectionTimer = setTimeout(
                () =>
                  fail(
                    "These networks could not connect. Try another network or configure an external TURN server.",
                  ),
                35_000,
              );
              if (message.initiator) {
                bindChannel(pc.createDataChannel("mochi", { ordered: true }));
                const offer = await pc.createOffer();
                await pc.setLocalDescription(offer);
                send({
                  type: "signal",
                  signal: {
                    kind: "description",
                    type: offer.type,
                    sdp: offer.sdp,
                  },
                });
              }
              break;
            }
            case "signal": {
              if (!pc) throw new Error("Unexpected connection message.");
              const signal = message.signal;
              if (signal.kind === "description") {
                await pc.setRemoteDescription({
                  type: signal.type,
                  sdp: signal.sdp,
                });
                for (const candidate of pendingCandidates.splice(0))
                  await pc.addIceCandidate(candidate);
                if (signal.type === "offer") {
                  const answer = await pc.createAnswer();
                  await pc.setLocalDescription(answer);
                  send({
                    type: "signal",
                    signal: {
                      kind: "description",
                      type: answer.type,
                      sdp: answer.sdp,
                    },
                  });
                }
              } else {
                const candidate = {
                  candidate: signal.candidate,
                  sdpMid: signal.sdpMid,
                  sdpMLineIndex: signal.sdpMLineIndex,
                };
                observer?.addRemoteCandidate(candidate);
                if (pc.remoteDescription) await pc.addIceCandidate(candidate);
                else {
                  if (pendingCandidates.length >= 100)
                    throw new Error("Too many connection candidates.");
                  pendingCandidates.push(candidate);
                }
              }
              break;
            }
            case "error":
              clearTimeout(joinTimer);
              setJoining(false);
              setError(
                message.message,
                joinTimer !== undefined && !pc ? "code" : "general",
              );
              break;
            case "peer_left":
              if (!connected)
                fail(
                  "Your other device went away. Start a new drop to reconnect.",
                );
              break;
            case "expired":
              fail(
                "This pairing code expired. Get a new code to continue.",
                "expired",
              );
              break;
          }
        })
        .catch((error: unknown) =>
          fail(error instanceof Error ? error.message : "Could not connect."),
        );
    };
    ws.onclose = () => {
      if (!connected)
        fail("Connection to Mochi lost. Start a new drop to reconnect.");
    };
    ws.onerror = () => {
      if (!connected)
        fail("Could not reach Mochi. Check your connection and try again.");
    };
    // Keep join attempts bounded even if signaling silently stalls.
    ws.addEventListener("mochi-join", () => {
      clearTimeout(joinTimer);
      joinTimer = setTimeout(() => {
        if (alive) {
          setJoining(false);
          setError("Pairing timed out. Please try again.", "code");
        }
      }, 10_000);
    });
    return () => {
      alive = false;
      clearTimeout(connectionTimer);
      clearTimeout(disconnectTimer);
      clearTimeout(joinTimer);
      clearTimeout(routeTimer);
      observer?.stop("Started a new drop or left the page");
      engine.current?.dispose();
      engine.current = null;
      connection.current = null;
      channel?.close();
      pc?.close();
      ws.close();
      socket.current = null;
    };
  }, [generation]);

  const action = (fn: () => void, source: ErrorSource = "general") => {
    try {
      fn();
      setError("");
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Something went wrong.",
        source,
      );
    }
  };
  const transferAction = async (
    fn: (current: FileTransfer, route: ConnectionRoute) => void,
  ) => {
    const current = engine.current;
    const pc = connection.current;
    if (!current || pc?.connectionState !== "connected") {
      setError("Connect your other device first.");
      return;
    }
    const next = await refreshRoute(pc);
    // A reset/disconnect while getStats is pending must not act on a new session.
    if (engine.current !== current || connection.current !== pc) return;
    if (pc.connectionState !== "connected") {
      setError("The other device disconnected.");
      return;
    }
    action(() => fn(current, next));
  };
  return {
    diagnostics,
    identity,
    name,
    nameRemembered,
    shuffleName: () =>
      action(() => {
        const next = shuffleDeviceName(nameRef.current);
        if (socket.current?.readyState === WebSocket.OPEN) {
          socket.current.send(JSON.stringify({ type: "rename", name: next }));
        } else if (
          status === "connected" ||
          status === "connecting" ||
          status === "loading"
        ) {
          throw new Error("Reconnect before changing your device name.");
        }
        chooseName(next);
      }),
    peer,
    status,
    route,
    displayRoute,
    error: failure.message,
    errorSource: failure.source,
    clearCodeError: () =>
      setFailure((current) =>
        current.source === "code"
          ? { message: "", source: "general" }
          : current,
      ),
    joining,
    transfers,
    reset: () => {
      pendingInvite.current = null;
      setGeneration((n) => n + 1);
    },
    join: (value: string) =>
      action(() => {
        const code = normalizeCode(value);
        if (!/^[0-9A-HJKMNP-TV-Z]{10}$/.test(code))
          throw new Error("Enter all 10 characters from your other device.");
        if (socket.current?.readyState !== WebSocket.OPEN)
          throw new Error("Still connecting. Try again in a moment.");
        socket.current.send(JSON.stringify({ type: "join", code }));
        socket.current.dispatchEvent(new Event("mochi-join"));
        setJoining(true);
      }, "code"),
    offer: (files: File[]) =>
      transferAction((current, next) => current.offer(files, next)),
    accept: () => {
      const offered = transfers.incoming;
      if (offered)
        return transferAction((current, next) => current.accept(next, offered));
      return undefined;
    },
    decline: () => action(() => engine.current?.decline()),
    cancel: (direction: "incoming" | "outgoing") =>
      action(() => engine.current?.cancel(direction)),
  };
}
