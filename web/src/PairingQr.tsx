import { QRCodeSVG } from "qrcode.react";
import { QrCode } from "lucide-react";
import { isLoopbackUrl, pairingUrl } from "./pairing-link";

export function PairingQr({ code, name }: { code?: string; name: string }) {
  const url = code ? pairingUrl(window.location.href, code) : undefined;
  const loopback = isLoopbackUrl(window.location.href);

  return (
    <div className="qr-pairing">
      <div id="pairing-qr" className="qr-panel" aria-busy={!url}>
        {url ? (
          <QRCodeSVG
            value={url}
            size={160}
            level="M"
            marginSize={4}
            fgColor="#33392f"
            role="img"
            aria-label={`Scan to pair with ${name}`}
          />
        ) : (
          <div
            className="qr-placeholder"
            role="img"
            aria-label="Loading QR code"
          >
            <QrCode size={28} aria-hidden="true" />
          </div>
        )}
        <p>Scan with your other device's camera to connect.</p>
        {loopback && (
          <p className="qr-warning">
            This is a localhost address — it won't reach this device from your
            phone. Open Mochi at a shared HTTPS address first.
          </p>
        )}
      </div>
    </div>
  );
}
