import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Activity, Copy, X } from "lucide-react";
import type { DiagnosticCandidate, DiagnosticsSnapshot } from "./diagnostics";
import { formatBytes } from "./protocol";
import { Mochi } from "./Mochi";
import "./diagnostics.css";

const unavailable = "Unavailable";
const bytes = (value?: number) =>
  value === undefined ? unavailable : formatBytes(Math.round(value));
const latency = (value?: number) =>
  value === undefined ? unavailable : `${Math.round(value * 1000)} ms`;
const value = (item: string | number | boolean | undefined) =>
  item === undefined || item === "" ? unavailable : String(item);

function Fields({
  items,
}: {
  items: [string, string | number | boolean | undefined][];
}) {
  return (
    <dl className="nerd-fields">
      {items.map(([label, item]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value(item)}</dd>
        </div>
      ))}
    </dl>
  );
}

function candidateLabel(candidate?: DiagnosticCandidate) {
  if (!candidate) return unavailable;
  const address = candidate.address?.includes(":")
    ? `[${candidate.address}]`
    : candidate.address;
  return `${candidate.type ?? "unknown type"} · ${candidate.protocol ?? "unknown protocol"}${candidate.relayProtocol ? ` (TURN ${candidate.relayProtocol})` : ""} · ${address ?? "address unavailable"}${candidate.port === undefined ? "" : `:${candidate.port}`}`;
}

export function StatsForNerds({
  snapshot,
  children,
}: {
  snapshot?: DiagnosticsSnapshot;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const [manualReport, setManualReport] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useId();
  const description = useId();
  useEffect(() => {
    if (!open) return;
    const element = dialog.current!;
    element.showModal();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      element.close();
      document.body.style.overflow = previous;
    };
  }, [open]);

  const report = useMemo(
    () =>
      JSON.stringify(
        {
          application: "Mochi",
          version: 1,
          browser: navigator.userAgent,
          connection: snapshot ?? null,
        },
        null,
        2,
      ),
    [snapshot],
  );
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report);
      setCopyState("copied");
    } catch {
      setManualReport(report);
      setCopyState("failed");
    }
  };
  const selected = snapshot?.pairs.find((pair) => pair.selected);
  const findCandidate = (id?: string) =>
    snapshot?.candidates.find(
      (candidate) => id !== undefined && candidate.id === id,
    );
  const age = snapshot
    ? Math.max(
        0,
        Math.round(
          ((snapshot.endedAt ?? snapshot.updatedAt) - snapshot.startedAt) /
            1000,
        ),
      )
    : 0;
  return (
    <>
      <button
        className="nerd-trigger"
        ref={trigger}
        onClick={() => {
          setCopyState("idle");
          setManualReport("");
          setOpen(true);
        }}
      >
        <Activity size={14} aria-hidden="true" />
        Stats for nerds
      </button>
      <dialog
        className="nerd-dialog"
        ref={dialog}
        aria-labelledby={title}
        aria-describedby={description}
        onClose={() => {
          setOpen(false);
          trigger.current?.focus({ preventScroll: true });
        }}
      >
        <div className="nerd-heading">
          <Mochi small />
          <div>
            <h2 id={title}>Stats for nerds</h2>
            <p id={description}>A little peek under the mochi.</p>
          </div>
          <button
            className="nerd-close"
            aria-label="Close stats"
            onClick={() => dialog.current?.close()}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="nerd-body">
          <p className="nerd-caption">
            {snapshot
              ? snapshot.endedAt
                ? "Last connection · saved in this tab until the next pairing"
                : "Live connection · updates every 2 seconds"
              : "Connect two devices to see what’s happening between them."}
          </p>
          {snapshot ? (
            <>
              <div className="nerd-route" data-testid="diagnostic-route">
                <strong>
                  {snapshot.route === "relay"
                    ? "Relayed connection"
                    : snapshot.route === "direct"
                      ? "Direct connection"
                      : "Route not confirmed"}
                </strong>
                <p>
                  {snapshot.route === "relay"
                    ? "Files travel encrypted through a TURN server."
                    : snapshot.route === "direct"
                      ? "Files travel directly between your devices."
                      : "No confirmed selected route is available yet."}
                </p>
                {selected && (
                  <div className="nerd-path">
                    <span>
                      {candidateLabel(findCandidate(selected.localId))}
                    </span>
                    <span aria-label="to">↔</span>
                    <span>
                      {candidateLabel(findCandidate(selected.remoteId))}
                    </span>
                  </div>
                )}
              </div>
              <div className="nerd-metrics">
                <div>
                  <span>Round-trip latency</span>
                  <strong>{latency(snapshot.roundTripTime)}</strong>
                </div>
                <div>
                  <span>Session age</span>
                  <strong>
                    {Math.floor(age / 60)}m {age % 60}s
                  </strong>
                </div>
                <div>
                  <span>Sent</span>
                  <strong>{bytes(snapshot.bytesSent)}</strong>
                  <small>
                    {snapshot.sendBytesPerSecond === undefined
                      ? "Rate unavailable"
                      : `${bytes(snapshot.sendBytesPerSecond)}/s`}
                  </small>
                </div>
                <div>
                  <span>Received</span>
                  <strong>{bytes(snapshot.bytesReceived)}</strong>
                  <small>
                    {snapshot.receiveBytesPerSecond === undefined
                      ? "Rate unavailable"
                      : `${bytes(snapshot.receiveBytesPerSecond)}/s`}
                  </small>
                </div>
              </div>
              <p className="nerd-caption">
                Traffic is measured on the selected ICE pair, including
                transport overhead. Browser support varies; unreported fields
                are marked unavailable. Last observed values are kept through
                reporting gaps.
              </p>
              {snapshot.statsError && (
                <p className="nerd-notice" role="status">
                  {snapshot.statsError}
                </p>
              )}
              <details className="nerd-section" open>
                <summary>Connection details</summary>
                <Fields
                  items={[
                    ["Connection", snapshot.connectionState],
                    ["ICE", snapshot.iceConnectionState],
                    ["Gathering", snapshot.iceGatheringState],
                    ["Signaling", snapshot.signalingState],
                    ["Data channel", snapshot.channelState],
                    ["Send buffer", bytes(snapshot.bufferedAmount)],
                    [
                      "Started",
                      new Date(snapshot.startedAt).toLocaleTimeString(),
                    ],
                    [
                      "Last update",
                      new Date(snapshot.updatedAt).toLocaleTimeString(),
                    ],
                  ]}
                />
              </details>
              <details className="nerd-section">
                <summary>
                  Network candidates ({snapshot.candidates.length})
                </summary>
                <p className="nerd-caption">
                  Host: a local interface. srflx: a public address discovered
                  through STUN. prflx: discovered during checks. Relay: a TURN
                  server. Addresses and ports are shown as reported by your
                  browser.
                </p>
                <ul className="nerd-list">
                  {snapshot.candidates.map((candidate, index) => (
                    <li key={`${candidate.side}-${candidate.id ?? index}`}>
                      <strong>
                        {candidate.side === "local"
                          ? "This device"
                          : "Other device"}{" "}
                        · {candidate.type ?? "unknown type"}
                      </strong>
                      <p className="nerd-address">
                        {candidateLabel(candidate)}
                      </p>
                      <Fields
                        items={[
                          ["Candidate ID", candidate.id],
                          ["Relay transport", candidate.relayProtocol],
                          ["TCP type", candidate.tcpType],
                          ["Related address", candidate.relatedAddress],
                          ["Related port", candidate.relatedPort],
                          ["Priority", candidate.priority],
                          ["Server", candidate.url],
                        ]}
                      />
                    </li>
                  ))}
                </ul>
                {!snapshot.candidates.length && (
                  <p>No candidates reported yet.</p>
                )}
              </details>
              <details className="nerd-section">
                <summary>Connection attempts ({snapshot.pairs.length})</summary>
                <p className="nerd-caption">
                  Browser-reported candidate pairs, not a diagnosis of your
                  router or firewall. History is bounded to keep this panel
                  lightweight.
                </p>
                <ul className="nerd-list">
                  {snapshot.pairs.map((pair, index) => (
                    <li key={pair.id}>
                      <strong>
                        {pair.selected ? "Selected route" : `Pair ${index + 1}`}{" "}
                        · {pair.state ?? unavailable}
                      </strong>
                      <p className="nerd-address">
                        {candidateLabel(findCandidate(pair.localId))}
                        <br />↔ {candidateLabel(findCandidate(pair.remoteId))}
                      </p>
                      <Fields
                        items={[
                          ["Pair ID", pair.id],
                          ["Nominated", pair.nominated],
                          ["Checks sent", pair.requestsSent],
                          ["Responses received", pair.responsesReceived],
                          ["Round trip", latency(pair.currentRoundTripTime)],
                          ["Sent", bytes(pair.bytesSent)],
                          ["Received", bytes(pair.bytesReceived)],
                        ]}
                      />
                    </li>
                  ))}
                </ul>
                {!snapshot.pairs.length && (
                  <p>No candidate pairs reported yet.</p>
                )}
              </details>
              <details className="nerd-section">
                <summary>
                  Connection timeline ({snapshot.events.length})
                </summary>
                <ol className="nerd-timeline">
                  {snapshot.events.map((event, index) => (
                    <li key={index}>
                      <time>{new Date(event.at).toLocaleTimeString()}</time>
                      <span>{event.message}</span>
                    </li>
                  ))}
                </ol>
              </details>
            </>
          ) : (
            <div className="nerd-empty">
              <Activity size={28} aria-hidden="true" />
              <h3>Nothing to untangle yet</h3>
              <p>
                Connection details will appear here when you pair. They’ll stay
                available if the connection ends.
              </p>
            </div>
          )}
          <details className="nerd-section">
            <summary>Full diagnostic report</summary>
            <pre className="nerd-report">{report}</pre>
          </details>
          <div className="nerd-about">{children}</div>
        </div>
        <div className="nerd-actions">
          <p>Only in this browser. Nothing is uploaded.</p>
          <button className="nerd-copy" onClick={() => void copy()}>
            <Copy size={15} aria-hidden="true" />
            Copy diagnostics
          </button>
          <span role="status">
            {copyState === "copied"
              ? "Copied!"
              : copyState === "failed"
                ? "Couldn’t copy. Select and copy the report below."
                : ""}
          </span>
          {copyState === "failed" && (
            <textarea
              className="nerd-manual"
              aria-label="Diagnostic report to copy"
              readOnly
              value={manualReport}
              onFocus={(event) => event.currentTarget.select()}
            />
          )}
        </div>
      </dialog>
    </>
  );
}
