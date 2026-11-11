import { useMemo } from "react";
import {
  ArrowDownToLine,
  Check,
  File,
  Files,
  LoaderCircle,
  X,
} from "lucide-react";
import { formatBytes } from "./protocol";
import { DownloadAll } from "./DownloadAll";
import type { Transfer } from "./transfer";

export function TransferCard({
  transfer: t,
  incoming,
  peer,
  accept,
  decline,
  cancel,
  replacesDownload = false,
}: {
  transfer: Transfer;
  incoming: boolean;
  peer: string;
  accept: () => void;
  decline: () => void;
  cancel: () => void;
  replacesDownload?: boolean;
}) {
  const archiveFiles = useMemo(
    () =>
      t.files.flatMap((file) =>
        file.blob ? [{ name: file.name, blob: file.blob }] : [],
      ),
    [t.files],
  );
  const count = t.files.length;
  const plural = count > 1;
  const ready = t.status === "ready";
  const receivingOffer = incoming && t.status === "offered";
  const title = ready
    ? incoming
      ? plural
        ? "Your files are here."
        : "Your file is here."
      : `Delivered to ${peer}`
    : t.status === "cancelled"
      ? "Drop cancelled"
      : t.status === "declined"
        ? "Drop declined"
        : `${count} ${plural ? "files" : "file"} ${incoming ? "from" : "to"} ${peer}`;
  const status =
    t.status === "offered"
      ? incoming
        ? "Review the drop below"
        : "Waiting for them to receive"
      : ready
        ? incoming
          ? "Received · Save to your device below"
          : "Received on their device. Ready for them to save."
        : t.status === "transferring"
          ? `${incoming ? "Receiving" : "Sending"} ${Math.min(t.fileIndex + 1, count)} of ${count} · ${Math.round(t.progress * 100)}%`
          : t.status === "declined"
            ? "No files were sent"
            : "You can try another drop";

  return (
    <section
      className={`transfer-card ${ready ? "complete" : ""} ${receivingOffer ? "incoming-offer" : ""}`}
      aria-label={incoming ? "Incoming drop" : "Outgoing drop"}
    >
      <div className="transfer-heading">
        <div className="file-icon">
          <Files size={21} aria-hidden="true" />
        </div>
        <div className="file-details">
          <strong>{title}</strong>
          <span>
            {formatBytes(t.size)} total · {count} {plural ? "files" : "file"}
          </span>
        </div>
        {ready && (
          <Check className="success-icon" size={20} aria-hidden="true" />
        )}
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
      </div>
      <p className="transfer-status">{status}</p>
      {t.status === "transferring" && (
        <progress
          value={t.progress}
          max={1}
          aria-label={`${incoming ? "Receiving" : "Sending"} ${count} ${plural ? "files" : "file"}`}
        />
      )}
      <ul className="file-stack" aria-label="Files in this drop">
        {t.files.map((file, index) => (
          <li key={index}>
            <File size={17} aria-hidden="true" />
            <div className="stack-file-details">
              <strong title={file.name}>{file.name}</strong>
              <span>{formatBytes(file.size)}</span>
            </div>
            {incoming && ready && plural && file.url ? (
              <a
                className="file-download"
                href={file.url}
                download={file.name}
                aria-label={`Download ${file.name}`}
              >
                <ArrowDownToLine size={15} aria-hidden="true" />
                <span>Save</span>
              </a>
            ) : ready ||
              (t.status === "transferring" && index < t.fileIndex) ? (
              <Check size={15} className="success-icon" aria-hidden="true" />
            ) : t.status === "transferring" && index === t.fileIndex ? (
              <LoaderCircle
                size={15}
                className="spin"
                aria-label={incoming ? "Receiving" : "Sending"}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {receivingOffer && (
        <>
          <p
            className={
              replacesDownload ? "replacement-warning" : "receive-hint"
            }
          >
            {replacesDownload
              ? "Save your previous drop first. Receiving this one replaces its downloads."
              : "Receive first, then choose what to save. Nothing downloads automatically."}
          </p>
          <div className="transfer-actions">
            <button className="button secondary compact" onClick={decline}>
              No thanks
            </button>
            <button className="button compact" onClick={accept}>
              <Check size={16} aria-hidden="true" />
              {replacesDownload
                ? "Receive & replace"
                : plural
                  ? `Receive ${count} files`
                  : "Receive file"}
            </button>
          </div>
        </>
      )}
      {incoming &&
        ready &&
        (plural ? (
          <DownloadAll key={t.id} files={archiveFiles} />
        ) : (
          <a
            className="button download"
            href={t.files[0].url}
            download={t.files[0].name}
          >
            <ArrowDownToLine size={17} aria-hidden="true" />
            Download file
          </a>
        ))}
      {incoming && ready && plural && (
        <p className="receive-hint">
          One ZIP, or save files individually above.
        </p>
      )}
    </section>
  );
}
