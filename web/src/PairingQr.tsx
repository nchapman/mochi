import { QRCodeSVG } from "qrcode.react";
import { QrCode } from "lucide-react";
import { pairingUrl } from "./pairing-link";

export function PairingQr({ code, name }: { code?: string; name: string }) {
  const url = code ? pairingUrl(window.location.href, code) : undefined;

  return (
    <div id="pairing-qr" className="qr-stage" aria-busy={!url}>
      {url ? (
        <QRCodeSVG
          value={url}
          size={156}
          level="M"
          marginSize={4}
          fgColor="#33392f"
          role="img"
          aria-label={`Scan to pair with ${name}`}
        />
      ) : (
        <div className="qr-placeholder" role="img" aria-label="Loading QR code">
          <QrCode size={28} aria-hidden="true" />
        </div>
      )}
    </div>
  );
}
