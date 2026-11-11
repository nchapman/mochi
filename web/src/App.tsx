import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowRight,
  Check,
  ChevronRight,
  Copy,
  File,
  Heart,
  Link2,
  LoaderCircle,
  LockKeyhole,
  Plus,
  Radio,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { formatBytes, formatCode } from "./protocol";
import { useDrop } from "./useDrop";
import { PairingQr } from "./PairingQr";
import type { Transfer } from "./transfer";

function Mochi({
  small = false,
  peach = false,
}: {
  small?: boolean;
  peach?: boolean;
}) {
  return (
    <div
      aria-hidden="true"
      className={`mochi ${small ? "small" : ""} ${peach ? "peach" : ""}`}
    >
      <div className="mochi-body">
        <i />
        <i />
        <span />
      </div>
      <div className="mochi-shadow" />
    </div>
  );
}

function DeviceConnection({
  name,
  peer,
  connecting,
  route,
  reset,
}: {
  name: string;
  peer: string;
  connecting: boolean;
  route: "direct" | "relay" | "checking";
  reset: () => void;
}) {
  return (
    <section
      className={`device-connection ${connecting ? "is-connecting" : "is-connected"}`}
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
        <p>
          {connecting
            ? "Finding a path between you."
            : "Ready to send, both ways."}
        </p>
      </div>
      <div className="connection-pair">
        <div
          className="connection-device"
          role="group"
          aria-label="This device"
        >
          <Mochi />
          <span>This device</span>
          <h3>{name}</h3>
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
          <Mochi peach />
          <span>Other device</span>
          <h3>{peer}</h3>
        </div>
      </div>
      <span className="connection-detail">
        {connecting ? (
          <>
            <LockKeyhole size={14} aria-hidden="true" /> Setting up your secure
            connection
          </>
        ) : (
          <>
            <ShieldCheck size={14} aria-hidden="true" />
            {route === "relay"
              ? "Encrypted · TURN relay"
              : route === "direct"
                ? "Encrypted · Direct connection"
                : "Encrypted · WebRTC connection"}
          </>
        )}
      </span>
      <button className="text-button" onClick={reset}>
        <RotateCcw size={14} aria-hidden="true" />
        {connecting ? "Cancel connection" : "Start a new drop"}
      </button>
    </section>
  );
}

function TransferCard({
  transfer,
  incoming,
  accept,
  decline,
  cancel,
  replacesDownload = false,
}: {
  transfer: Transfer;
  incoming: boolean;
  accept: () => void;
  decline: () => void;
  cancel: () => void;
  replacesDownload?: boolean;
}) {
  const t = transfer;
  return (
    <div className={`transfer-card ${t.status === "ready" ? "complete" : ""}`}>
      <div className="file-icon">
        <File size={21} />
      </div>
      <div className="file-details">
        <strong title={t.name}>{t.name}</strong>
        <span>
          {formatBytes(t.size)} <span className="dot-separator">·</span>{" "}
          {t.status === "offered"
            ? incoming
              ? "Wants to hop over"
              : "Waiting for your friend…"
            : t.status === "ready"
              ? incoming
                ? "Ready to save"
                : "Delivered. Happy little landing!"
              : t.status === "transferring"
                ? `${incoming ? "Receiving" : "Sending"} · ${Math.round(t.progress * 100)}%`
                : t.status === "declined"
                  ? "Not this time — file declined"
                  : "Transfer cancelled"}
        </span>
      </div>
      {t.status === "ready" && <Check className="success-icon" size={20} />}
      {(t.status === "transferring" ||
        (!incoming && t.status === "offered")) && (
        <button
          className="icon-button"
          aria-label="Cancel transfer"
          onClick={cancel}
        >
          <X size={17} />
        </button>
      )}
      {t.status === "transferring" && (
        <progress
          value={t.progress}
          max={1}
          aria-label={`${incoming ? "Receiving" : "Sending"} ${t.name}`}
        />
      )}
      {incoming && t.status === "offered" && replacesDownload && (
        <p className="replacement-warning">
          Save your previous file first. Accepting this file replaces its
          download.
        </p>
      )}
      {incoming && t.status === "offered" && (
        <div className="transfer-actions">
          <button className="button secondary compact" onClick={decline}>
            No thanks
          </button>
          <button className="button compact" onClick={accept}>
            <ArrowDown size={16} />{" "}
            {replacesDownload ? "Accept & replace" : "Accept file"}
          </button>
        </div>
      )}
      {incoming && t.status === "ready" && t.url && (
        <a className="button download" href={t.url} download={t.name}>
          <ArrowDownToLine size={17} /> Download file
        </a>
      )}
    </div>
  );
}

export default function App() {
  const drop = useDrop();
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [now, setNow] = useState(Date.now());
  const fileInput = useRef<HTMLInputElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dragDepth = useRef(0);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(timer);
      clearTimeout(copyTimer.current);
    };
  }, []);
  const paired = drop.status === "connected";
  const pairing = drop.status === "connecting";
  const ended = drop.status === "expired" || drop.status === "disconnected";
  const sending =
    drop.transfers.outgoing?.status === "offered" ||
    drop.transfers.outgoing?.status === "transferring";
  const secondsLeft = Math.min(
    600,
    Math.max(0, Math.ceil(((drop.identity?.expiresAt ?? now) - now) / 1000)),
  );
  const reset = () => {
    setCode("");
    setCopied(false);
    setCopyError("");
    drop.reset();
  };
  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file && paired && !sending) drop.offer(file);
  };
  const copy = async () => {
    if (!drop.identity) return;
    try {
      await navigator.clipboard.writeText(formatCode(drop.identity.code));
      setCopied(true);
      setCopyError("");
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyError("Copy unavailable. Select the code above to copy it.");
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
        <span className="header-note">
          <span className="live-dot" /> Little files. Big connections.
        </span>
        <a className="about-link" href="#how-it-works">
          How it works <ChevronRight size={14} />
        </a>
      </header>
      <main>
        <section className="intro">
          <div className="eyebrow">
            <Sparkles size={13} /> A LITTLE FILE DROP
          </div>
          <h1>
            From here.
            <br className="mobile-break" /> To there
            <span className="heading-period">.</span>
          </h1>
          <p>
            Your files, a little closer. Send them straight to another device.
            <br className="desktop-break" /> No accounts. No cables. No big
            deal.
          </p>
        </section>
        <section className="drop-workspace" aria-label="File sharing">
          <div className="device-card">
            <div className="card-label">
              <span className="step">01</span>{" "}
              {paired || pairing ? "YOUR TWO DEVICES" : "MEET YOUR DEVICE"}{" "}
              {!paired && !pairing && (
                <span className={`status-pill ${ended ? "offline" : ""}`}>
                  <span className="live-dot" />
                  {ended
                    ? "Offline"
                    : drop.status === "loading"
                      ? "Waking up"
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
                <Mochi />
                <div className="identity-text">
                  <span>You're a</span>
                  <h2>{drop.identity?.name ?? "Little Mochi"}</h2>
                  <p>This device. Very nice to meet you.</p>
                </div>
                <span className="identity-star" aria-hidden="true">
                  ✳
                </span>
              </div>
            )}
            {paired || pairing ? (
              <DeviceConnection
                name={drop.identity?.name ?? "Little Mochi"}
                peer={drop.peer}
                connecting={pairing}
                route={drop.route}
                reset={reset}
              />
            ) : !ended ? (
              <>
                <div className="code-label">
                  <span>Your secret hello</span>
                  <span>
                    {drop.identity
                      ? `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")} left`
                      : "Just a moment…"}
                  </span>
                </div>
                <div className="own-code">
                  <code data-testid="pairing-code">
                    {formatCode(drop.identity?.code ?? "")}
                  </code>
                  <button
                    className="icon-button copy-button"
                    disabled={!drop.identity}
                    onClick={() => void copy()}
                    aria-label={copied ? "Code copied" : "Copy pairing code"}
                  >
                    {copied ? <Check size={19} /> : <Copy size={19} />}
                  </button>
                </div>
                <p className="code-hint">
                  Enter this code on your other device.
                  <br /> Or enter theirs below. Either way works.
                </p>
                {drop.identity && (
                  <PairingQr
                    key={drop.identity.code}
                    code={drop.identity.code}
                    name={drop.identity.name}
                  />
                )}
                <div className="or-divider">
                  <span>OR, SAY HELLO FIRST</span>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    drop.join(code);
                  }}
                >
                  <label htmlFor="peer-code">Your other device's code</label>
                  <div className="join-row">
                    <input
                      id="peer-code"
                      aria-label="Your other device's code"
                      value={code}
                      onChange={(e) => setCode(e.target.value.toUpperCase())}
                      placeholder="XXXXX-XXXXX"
                      maxLength={16}
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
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
                  <RotateCcw size={23} />
                </div>
                <h3>A fresh start?</h3>
                <p>New drop, new code, same little magic.</p>
                <button className="text-button" onClick={reset}>
                  <RotateCcw size={14} />
                  Get a fresh code
                </button>
              </div>
            )}
            <div className="device-footer">
              <LockKeyhole size={13} />
              <span>Just the two of you. That's the whole guest list.</span>
            </div>
          </div>

          <div className={`send-card ${paired ? "is-connected" : ""}`}>
            <div className="card-label">
              <span className="step">02</span> MAKE THE LITTLE LEAP{" "}
              <span className="tiny-arrow" aria-hidden="true">
                ↗
              </span>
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
                  ? "A soft landing, right here."
                  : paired
                    ? "Ready when you are."
                    : "Good things come in files."}
              </h2>
              <p>
                {paired ? (
                  <>
                    Drop a file here and let it hop over.
                    <br /> Your friend gets the final say.
                  </>
                ) : (
                  <>
                    A photo, a document, a little something.
                    <br /> Connect your devices to send it over.
                  </>
                )}
              </p>
              <button
                className="button choose-button"
                disabled={!paired || sending}
                onClick={() => fileInput.current?.click()}
              >
                <Plus size={18} /> Choose a file
              </button>
              <input
                ref={fileInput}
                type="file"
                aria-label="Choose a file to send"
                className="visually-hidden"
                disabled={!paired || sending}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) drop.offer(file);
                  e.target.value = "";
                }}
              />
              <span className="file-limit">
                Any file type <span>·</span> Up to 100 MB <span>·</span> One at
                a time
              </span>
            </div>
            <div className="transfer-list" aria-live="polite">
              {drop.transfers.completed && (
                <TransferCard
                  transfer={drop.transfers.completed}
                  incoming
                  accept={drop.accept}
                  decline={drop.decline}
                  cancel={() => {}}
                />
              )}
              {drop.transfers.incoming && (
                <TransferCard
                  transfer={drop.transfers.incoming}
                  incoming
                  replacesDownload={!!drop.transfers.completed}
                  accept={drop.accept}
                  decline={drop.decline}
                  cancel={() => drop.cancel("incoming")}
                />
              )}
              {drop.transfers.outgoing && (
                <TransferCard
                  transfer={drop.transfers.outgoing}
                  incoming={false}
                  accept={drop.accept}
                  decline={drop.decline}
                  cancel={() => drop.cancel("outgoing")}
                />
              )}
            </div>
            <div className="send-footer">
              <Radio size={15} />
              <span>
                {paired ? (
                  <>
                    A tiny bridge to <strong>{drop.peer}</strong>
                  </>
                ) : (
                  "Waiting for a friendly connection"
                )}
              </span>
              {paired && <span className="live-dot" />}
            </div>
          </div>
        </section>
        {(drop.error || copyError) && (
          <div className="notice" role="alert">
            {drop.error || copyError}
            {ended && (
              <button onClick={reset}>
                Try again <ArrowRight size={14} />
              </button>
            )}
          </div>
        )}
        <section
          className="benefits"
          id="how-it-works"
          aria-label="How Mochi works"
        >
          <div>
            <div className="benefit-icon">
              <Send size={18} />
            </div>
            <h3>Device to device</h3>
            <p>
              Your file takes the direct route.
              <br /> No upload-and-wait detour.
            </p>
          </div>
          <div>
            <div className="benefit-icon">
              <ShieldCheck size={19} />
            </div>
            <h3>Private by nature</h3>
            <p>
              Encrypted in transit. Never stored
              <br /> on our server. Just passing through.
            </p>
          </div>
          <div>
            <div className="benefit-icon">
              <Heart size={18} />
            </div>
            <h3>Less is lovely</h3>
            <p>
              No sign-ups, no apps to install.
              <br /> Just open, connect, and share.
            </p>
          </div>
        </section>
        <p className="relay-note">
          Some networks need a relay. When available, your file stays encrypted
          the whole way.
        </p>
      </main>
      <footer className="site-footer">
        <span>
          A little less friction. A little more{" "}
          <span className="footer-mochi">mochi.</span>
        </span>
        <span>
          Made for the space between your devices{" "}
          <span className="footer-star">✳</span>
        </span>
      </footer>
    </div>
  );
}

function ArrowUpRight() {
  return <ArrowRight size={18} style={{ transform: "rotate(-40deg)" }} />;
}
