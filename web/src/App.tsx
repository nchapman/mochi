import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Link2,
  Link2Off,
  LoaderCircle,
  LockKeyhole,
  Plus,
  RotateCcw,
  Share2,
  ShieldCheck,
} from "lucide-react";
import { dropLimit, formatCode } from "./protocol";
import { pairingUrl } from "./pairing-link";
import { useDrop } from "./useDrop";
import { PairingQr } from "./PairingQr";
import { PairingCodeInput } from "./PairingCodeInput";
import { TransferCard } from "./TransferCard";
import { StatsForNerds } from "./StatsForNerds";

import { Mochi } from "./Mochi";

function NameShuffle({
  onClick,
  disabled = false,
}: {
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      className="name-shuffle"
      aria-label="Shuffle device name"
      title="Try another name"
      onClick={onClick}
      disabled={disabled}
    >
      <RotateCcw size={13} aria-hidden="true" />
    </button>
  );
}

function DeviceConnection({
  name,
  peer,
  connecting,
  route,
  reset,
  shuffleName,
}: {
  name: string;
  peer: string;
  connecting: boolean;
  route: "direct" | "relay" | "checking";
  reset: () => void;
  shuffleName: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  return (
    <section
      className={`device-connection ${connecting ? "is-connecting" : "is-connected"} ${expanded ? "details-expanded" : ""}`}
      aria-label="Device connection"
    >
      <div className="connection-status" role="status">
        <h2>
          {connecting ? (
            <LoaderCircle className="spin" size={19} aria-hidden="true" />
          ) : (
            <Check size={19} aria-hidden="true" />
          )}
          {connecting ? "Connecting…" : "Connected"}
        </h2>
      </div>
      {!connecting && (
        <button
          className="connection-summary"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded((value) => !value)}
        >
          <Check size={18} aria-hidden="true" />
          <span className="connection-summary-copy">
            <span>Connected to</span>
            <strong>{peer}</strong>
          </span>
          <ChevronDown
            className="connection-chevron"
            size={16}
            aria-hidden="true"
          />
        </button>
      )}
      <div className="connection-info" id={detailsId}>
        <div className="connection-pair">
          <div
            className="connection-device"
            role="group"
            aria-label="This device"
          >
            <Mochi name={name} />
            <span>This device</span>
            <div className="device-name">
              <h3>{name}</h3>
              <NameShuffle onClick={shuffleName} disabled={connecting} />
            </div>
          </div>
          <div className="connection-bridge" aria-hidden="true">
            <span>
              <Link2 size={20} />
            </span>
          </div>
          <div
            className="connection-device"
            role="group"
            aria-label="Other device"
          >
            <Mochi name={peer} />
            <span>Other device</span>
            <h3>{peer}</h3>
          </div>
        </div>
        <span className="connection-detail">
          {connecting ? (
            <>
              <LockKeyhole size={14} aria-hidden="true" /> Setting up your
              secure connection
            </>
          ) : (
            <>
              <ShieldCheck size={14} aria-hidden="true" />
              {route === "relay"
                ? "Encrypted · Relayed"
                : route === "direct"
                  ? "Encrypted · Direct"
                  : "Encrypted · Checking route"}
            </>
          )}
        </span>
        <button className="text-button" onClick={reset}>
          <RotateCcw size={14} aria-hidden="true" />
          {connecting ? "Cancel connection" : "Start a new drop"}
        </button>
      </div>
    </section>
  );
}

export default function App() {
  const drop = useDrop();
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState(false);
  const [copyError, setCopyError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [now, setNow] = useState(Date.now());
  const fileInput = useRef<HTMLInputElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shareTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dragDepth = useRef(0);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(timer);
      clearTimeout(copyTimer.current);
      clearTimeout(shareTimer.current);
    };
  }, []);
  const paired = drop.status === "connected";
  const pairing = drop.status === "connecting";
  const ended = drop.status === "expired" || drop.status === "disconnected";
  const codeError =
    drop.errorSource === "code" && drop.status === "waiting" ? drop.error : "";
  const noticeError = (codeError ? "" : drop.error) || copyError;
  const sending =
    drop.transfers.outgoing?.status === "offered" ||
    drop.transfers.outgoing?.status === "transferring";
  const hasTransfers = !!(
    drop.transfers.incoming ||
    drop.transfers.outgoing ||
    drop.transfers.completed
  );
  const secondsLeft = Math.min(
    600,
    Math.max(0, Math.ceil(((drop.identity?.expiresAt ?? now) - now) / 1000)),
  );
  const reset = () => {
    setCode("");
    setCopied(false);
    setShared(false);
    setCopyError("");
    clearTimeout(copyTimer.current);
    clearTimeout(shareTimer.current);
    drop.reset();
  };
  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length && paired && !sending) drop.offer(files);
  };
  const copy = async () => {
    if (!drop.identity) return;
    try {
      await navigator.clipboard.writeText(formatCode(drop.identity.code));
      setShared(false);
      clearTimeout(shareTimer.current);
      setCopied(true);
      setCopyError("");
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyError("Copy unavailable. Select the code above to copy it.");
    }
  };
  const share = async () => {
    if (!drop.identity) return;
    const url = pairingUrl(window.location.href, drop.identity.code);
    const shareData = {
      title: "Connect on Mochi",
      url,
    };
    if (
      typeof navigator.share === "function" &&
      (!navigator.canShare || navigator.canShare(shareData))
    ) {
      try {
        await navigator.share(shareData);
        setCopied(false);
        setShared(false);
        clearTimeout(copyTimer.current);
        clearTimeout(shareTimer.current);
        setCopyError("");
        return;
      } catch (error) {
        if (
          (error instanceof DOMException || error instanceof Error) &&
          error.name === "AbortError"
        ) {
          return;
        }
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(false);
      clearTimeout(copyTimer.current);
      setShared(true);
      setCopyError("");
      clearTimeout(shareTimer.current);
      shareTimer.current = setTimeout(() => setShared(false), 2000);
    } catch {
      setCopyError(
        "Sharing unavailable. Scan the QR code or copy the code above.",
      );
    }
  };

  return (
    <div
      className="app-shell"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => e.preventDefault()}
    >
      <header className="site-header">
        <a className="wordmark" href="/" aria-label="Mochi home">
          <Mochi small />
          <span>
            mochi<span className="wordmark-dot">.</span>
          </span>
        </a>
        <h1 className="header-description">
          <span>Instantly send files between devices.</span>{" "}
          <span>No app required.</span>
        </h1>
      </header>
      <main>
        <section className="drop-workspace" aria-label="File sharing">
          <div className={`device-card ${paired ? "is-connected" : ""}`}>
            <div className="card-label">
              <span className="step">01</span>{" "}
              {paired || pairing ? "YOUR DEVICES" : "CONNECT DEVICES"}{" "}
              {!paired && !pairing && (
                <span
                  className={`status-pill connection-status-pill ${ended ? "offline" : ""}`}
                >
                  <span className="live-dot" />
                  {ended
                    ? "Offline"
                    : drop.status === "loading"
                      ? "Connecting…"
                      : "Online"}
                </span>
              )}
            </div>
            {!paired && !pairing && (
              <div
                className="device-identity"
                role="group"
                aria-label="This device"
              >
                <Mochi name={drop.name} />
                <div className="identity-text">
                  <span>This device</span>
                  <div className="device-name">
                    <h2>{drop.name || "Little Mochi"}</h2>
                    <NameShuffle
                      onClick={drop.shuffleName}
                      disabled={drop.status === "loading"}
                    />
                  </div>
                  <p>
                    {drop.nameRemembered
                      ? "Remembered in this browser."
                      : "Your name for this visit."}
                  </p>
                </div>
              </div>
            )}
            {paired || pairing ? (
              <DeviceConnection
                name={drop.name || "Little Mochi"}
                peer={drop.peer}
                connecting={pairing}
                route={drop.displayRoute}
                reset={reset}
                shuffleName={drop.shuffleName}
              />
            ) : !ended ? (
              <>
                <PairingQr code={drop.identity?.code} name={drop.name} />
                <div className="code-label">
                  <span>Pairing code</span>
                  <span>
                    {drop.identity
                      ? `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")} left`
                      : "Loading…"}
                  </span>
                </div>
                <div className="own-code" aria-busy={!drop.identity}>
                  <code data-testid="pairing-code">
                    {formatCode(drop.identity?.code ?? "")}
                  </code>
                  <div className="code-actions">
                    <button
                      className="icon-button copy-button"
                      disabled={!drop.identity}
                      onClick={() => void copy()}
                      aria-label={copied ? "Code copied" : "Copy pairing code"}
                      title={copied ? "Code copied" : "Copy pairing code"}
                    >
                      {copied ? <Check size={18} /> : <Copy size={18} />}
                    </button>
                    <button
                      className="icon-button share-button"
                      disabled={!drop.identity}
                      onClick={() => void share()}
                      aria-label={
                        shared ? "Pairing link copied" : "Share pairing link"
                      }
                      title={
                        shared ? "Pairing link copied" : "Share pairing link"
                      }
                    >
                      {shared ? <Check size={18} /> : <Share2 size={18} />}
                    </button>
                  </div>
                </div>
                <p className="code-hint">
                  Enter this code on your other device, or share a link.
                </p>
                <div className="or-divider">
                  <span>OR</span>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    drop.join(code);
                  }}
                >
                  <label htmlFor="peer-code">Your other device's code</label>
                  <div className="join-row">
                    <PairingCodeInput
                      value={code}
                      onChange={(value) => {
                        setCode(value);
                        drop.clearCodeError();
                      }}
                      error={codeError}
                      disabled={drop.status !== "waiting"}
                    />
                    <button
                      className="button join-button"
                      disabled={
                        drop.status !== "waiting" ||
                        drop.joining ||
                        code.replace(/[\s-]/g, "").length !== 10
                      }
                      type="submit"
                    >
                      {drop.joining ? (
                        <LoaderCircle className="spin" size={17} />
                      ) : (
                        <>
                          Connect <ArrowRight size={16} />
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <div className="paired-panel">
                <div className="paired-icon ended">
                  {drop.status === "expired" ? (
                    <Clock size={23} aria-hidden="true" />
                  ) : (
                    <Link2Off size={23} aria-hidden="true" />
                  )}
                </div>
                <h3>
                  {drop.status === "expired"
                    ? "Code expired"
                    : "Connection ended"}
                </h3>
                <button className="text-button" onClick={reset}>
                  <RotateCcw size={14} />
                  Get a new code
                </button>
              </div>
            )}
          </div>

          <div
            className={`send-card ${paired ? "is-connected" : ""} ${hasTransfers ? "has-transfers" : ""}`}
          >
            <div className="card-label">
              <span className="step">02</span>{" "}
              {hasTransfers ? "YOUR FILES" : "SEND FILES"}{" "}
              <span
                className="status-pill"
                title="Files are encrypted in transit"
              >
                <ShieldCheck size={12} aria-hidden="true" /> Encrypted
              </span>
            </div>
            <div className="transfer-list" aria-live="polite">
              {drop.transfers.incoming && (
                <TransferCard
                  key={`incoming-${drop.transfers.incoming.id}`}
                  transfer={drop.transfers.incoming}
                  peer={drop.peer}
                  incoming
                  replacesDownload={!!drop.transfers.completed}
                  accept={drop.accept}
                  decline={drop.decline}
                  cancel={() => drop.cancel("incoming")}
                />
              )}
              {drop.transfers.completed && (
                <TransferCard
                  key={`completed-${drop.transfers.completed.id}`}
                  transfer={drop.transfers.completed}
                  peer={drop.peer}
                  incoming
                  accept={drop.accept}
                  decline={drop.decline}
                  cancel={() => {}}
                />
              )}
              {drop.transfers.outgoing && (
                <TransferCard
                  key={`outgoing-${drop.transfers.outgoing.id}`}
                  transfer={drop.transfers.outgoing}
                  peer={drop.peer}
                  incoming={false}
                  accept={drop.accept}
                  decline={drop.decline}
                  cancel={() => drop.cancel("outgoing")}
                />
              )}
            </div>
            <div
              className={`drop-zone ${dragging ? "dragging" : ""} ${paired && !sending ? "available" : ""}`}
              onDragEnter={(e) => {
                e.preventDefault();
                dragDepth.current++;
                if (paired && !sending) setDragging(true);
              }}
              onDragLeave={() => {
                dragDepth.current--;
                if (dragDepth.current <= 0) setDragging(false);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect =
                  paired && !sending ? "copy" : "none";
              }}
              onDrop={handleDrop}
            >
              <div className="floating-file" aria-hidden="true">
                <div className="file-sheet">
                  <div className="file-fold" />
                  <span />
                  <span />
                  <span />
                </div>
                <div className="file-bubble">
                  <ArrowUpRight />
                </div>
                <span className="float-spark one">✧</span>
                <span className="float-spark two">✦</span>
                <span className="float-dot" />
              </div>
              <h2>
                {dragging
                  ? "Drop to send"
                  : paired
                    ? "Drop files here"
                    : "Connect your devices first"}
              </h2>
              <button
                className="button choose-button"
                disabled={!paired || sending}
                onClick={() => fileInput.current?.click()}
              >
                <Plus size={18} /> Choose files
              </button>
              <input
                ref={fileInput}
                type="file"
                multiple
                aria-label="Choose files to send"
                className="visually-hidden"
                disabled={!paired || sending}
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length) drop.offer(files);
                  e.target.value = "";
                }}
              />
              <span className="file-limit">
                Up to 20 files <span>·</span>{" "}
                {dropLimit(drop.route) / 1024 / 1024} MB total
              </span>
            </div>
          </div>
        </section>
        {noticeError && (
          <div className="notice" role="alert">
            {noticeError}
            {ended && (
              <button onClick={reset}>
                Try again <ArrowRight size={14} />
              </button>
            )}
          </div>
        )}
        <section
          className="how-it-works"
          id="how-it-works"
          aria-label="How it works"
        >
          <ol className="how-steps" role="list">
            <li>
              <Link2 className="how-icon" size={19} aria-hidden="true" />
              <h3>Connect your devices</h3>
              <p>Open Mochi on both devices. Pair with a code or QR.</p>
            </li>
            <li>
              <ShieldCheck className="how-icon" size={19} aria-hidden="true" />
              <h3>Send securely</h3>
              <p>
                Choose or drop files. Encrypted even through a relay, never
                stored on our server.
              </p>
            </li>
            <li>
              <ArrowDownToLine
                className="how-icon"
                size={19}
                aria-hidden="true"
              />
              <h3>Receive &amp; save</h3>
              <p>
                Receive files, then save individually or as a ZIP. Keep the
                receiving page open until saved.
              </p>
            </li>
          </ol>
        </section>
      </main>
      <footer className="site-footer" aria-label="Mochi">
        <StatsForNerds snapshot={drop.diagnostics} />
        <details className="about-mochi">
          <summary>
            <span className="about-toggle">
              About Mochi <ChevronDown size={14} aria-hidden="true" />
            </span>
          </summary>
          <div className="about-content">
            <section>
              <h2>Your devices, together</h2>
              <p>
                iPhone to Windows, Android to Mac, or computer to computer. Open
                Mochi in both browsers and pair with a code or QR. No app to
                install, no account to create.
              </p>
            </section>
            <section>
              <h2>Your files stay yours</h2>
              <p>
                Transfers are encrypted, including through a relay. Files are
                never stored on our server. Keep both pages open until your
                files are saved.
              </p>
            </section>
            <section>
              <h2>Near or far</h2>
              <p>
                Both devices need internet, but not the same Wi-Fi. Mochi
                connects them directly when possible, or uses a relay. Some
                restricted networks may block the connection.
              </p>
            </section>
            <section>
              <h2>A little room to share</h2>
              <p>
                Up to 20 files per drop: 250 MB on a confirmed direct
                connection, or 100 MB when relayed or still being checked.
                Smaller batches are gentler on your phone’s memory.
              </p>
            </section>
          </div>
          <p className="about-aside">
            A browser-based alternative to AirDrop or LocalSend—not a connection
            to either service.
          </p>
        </details>
      </footer>
    </div>
  );
}

function ArrowUpRight() {
  return <ArrowRight size={18} style={{ transform: "rotate(-40deg)" }} />;
}
