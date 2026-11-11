import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { ChevronDown, QrCode } from "lucide-react";
import { isLoopbackUrl, pairingUrl } from "./pairing-link";

export function PairingQr({ code, name }: { code?: string; name: string }) {
  const [open, setOpen] = useState(false);
  const url = code ? pairingUrl(window.location.href, code) : undefined;
  const loopback = url ? isLoopbackUrl(url) : false;

  return (
    <div className="qr-pairing">
      <button
        className="qr-toggle"
        disabled={!url}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls="pairing-qr"
      >
        <QrCode size={16} aria-hidden="true" />
        Or scan to connect
        <ChevronDown
          size={14}
          className={open ? "is-open" : ""}
          aria-hidden="true"
        />
      </button>
      {open && url && (
        <div id="pairing-qr" className="qr-panel">
          <QRCodeSVG
            value={url}
            size={176}
            level="M"
            marginSize={4}
            fgColor="#33392f"
            role="img"
            aria-label={`Scan to pair with ${name}`}
          />
          <p>Scan with your other device's camera to connect.</p>
          {loopback && (
            <p className="qr-warning">
              This is a localhost address — it won't reach this device from your
              phone. Open Mochi at a shared HTTPS address first.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
