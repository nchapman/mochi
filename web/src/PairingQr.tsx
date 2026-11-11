import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { ChevronDown, QrCode } from "lucide-react";
import { isLoopbackUrl, pairingUrl } from "./pairing-link";

export function PairingQr({ code, name }: { code: string; name: string }) {
  const [open, setOpen] = useState(false);
  const url = pairingUrl(window.location.href, code);
  const loopback = isLoopbackUrl(url);

  return (
    <div className="qr-pairing">
      <button
        className="qr-toggle"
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
      {open && (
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
          <p>
            Point your other device's camera here.
            <br />
            You'll connect automatically.
          </p>
          <span>Same code. Same expiry. Just less typing.</span>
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
