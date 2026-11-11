import { useEffect, useState } from "react";
import { ArrowDownToLine, LoaderCircle } from "lucide-react";
import { archiveFilename, createArchive, type ArchiveFile } from "./archive";

export function DownloadAll({ files }: { files: ArchiveFile[] }) {
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState<{
    files: ArchiveFile[];
    attempt: number;
    url: string;
    filename: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const filename = archiveFilename();
    let url: string | undefined;
    setReady(null);
    setError(null);
    void createArchive(files, controller.signal).then(
      (blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setReady({ files, attempt, url, filename });
      },
      () => {
        if (!controller.signal.aborted)
          setError(
            "Could not prepare ZIP. You can still download files individually.",
          );
      },
    );
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [files, attempt]);

  if (ready?.files === files && ready.attempt === attempt)
    return (
      <a className="button download" href={ready.url} download={ready.filename}>
        <ArrowDownToLine size={17} aria-hidden="true" /> Download all (.zip)
      </a>
    );

  if (error)
    return (
      <div>
        <small role="status">{error}</small>{" "}
        <button
          className="text-button"
          onClick={() => {
            setError(null);
            setAttempt((value) => value + 1);
          }}
        >
          Retry ZIP
        </button>
      </div>
    );

  return (
    <button className="button download" disabled aria-busy="true">
      <LoaderCircle className="spin" size={17} aria-hidden="true" /> Preparing
      ZIP…
    </button>
  );
}
