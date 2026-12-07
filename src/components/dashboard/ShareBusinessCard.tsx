import { useState, useEffect } from 'react';
import { QrCode, Copy, Printer, Download } from 'lucide-react';
import QRCode from 'qrcode';
import { toast } from 'sonner';
import { Button, DialogModal } from '../ui';
import type { ProviderRecord } from '../../services/api';

export default function ShareBusinessCard({
  provider,
  compact = false,
}: {
  provider: ProviderRecord;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');

  const publicUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/providers/${provider.id}`
      : `https://book-it.tech/providers/${provider.id}`;

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(publicUrl, {
      width: 300,
      margin: 2,
      color: { dark: '#291822', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [publicUrl]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl);
      toast.success('Direct business link copied to clipboard.');
    } catch {
      toast.error('Could not copy link');
    }
  };

  const handlePrint = () => {
    if (!qrDataUrl) return;
    const win = window.open('', '_blank', 'width=620,height=740');
    if (!win) {
      window.print();
      return;
    }
    win.document.write(
      `<!doctype html><html><head><title>${provider.name} — BookIt! QR</title><style>body{font-family:system-ui,sans-serif;text-align:center;padding:40px;color:#291822}.card{max-width:400px;margin:0 auto;border:2px solid #291822;border-radius:24px;padding:32px}img{width:220px;height:220px;display:block;margin:12px auto}.url{font-family:monospace;font-size:12px;word-break:break-all}</style></head><body><div class="card"><p style="color:#EE361C;font-weight:700;letter-spacing:.15em;text-transform:uppercase;font-size:12px">Book on BookIt!</p><h1>${provider.name}</h1><p>Scan to view our services & book an appointment online</p><img src="${qrDataUrl}" alt="QR"/><div class="url">${publicUrl}</div></div><script>window.onload=function(){window.print()};</script></body></html>`,
    );
    win.document.close();
  };

  const actions = (
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" className="rounded-full" onClick={handleCopy}>
        <Copy className="mr-1.5 h-3.5 w-3.5" /> Copy link
      </Button>
      <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={handlePrint}>
        <Printer className="mr-1.5 h-3.5 w-3.5" /> Print QR flyer
      </Button>
      {qrDataUrl && (
        <a
          href={qrDataUrl}
          download={`${provider.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-bookit-qr.png`}
          className="inline-flex h-8 items-center rounded-full border border-input px-3 text-xs font-medium text-foreground hover:bg-accent"
        >
          <Download className="mr-1.5 h-3.5 w-3.5" /> Download PNG
        </a>
      )}
    </div>
  );

  if (compact) {
    return (
      <>
        <Button
          type="button"
          variant="outline"
          className="flex-1 rounded-full gap-1.5 sm:flex-none"
          onClick={() => setOpen(true)}
        >
          <QrCode className="h-4 w-4 text-primary" />
          Share / QR
        </Button>
        <DialogModal open={open} onOpenChange={setOpen} title={`Share ${provider.name}`}>
          <div className="flex flex-col items-center space-y-4 text-center">
            {qrDataUrl && (
              <img
                src={qrDataUrl}
                alt={`QR code for ${provider.name}`}
                className="h-44 w-44 rounded-2xl border border-border bg-white p-2"
              />
            )}
            <div className="w-full rounded-xl border border-border bg-secondary/50 px-3 py-2 font-mono text-xs break-all text-foreground">
              {publicUrl}
            </div>
            {actions}
          </div>
        </DialogModal>
      </>
    );
  }

  return (
    <div className="flex flex-col justify-between gap-4 rounded-3xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:p-6">
      <div className="space-y-2">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest text-primary">
          <QrCode className="h-4 w-4" /> Share business · Direct link & QR code
        </div>
        <p className="text-sm text-muted-foreground">
          Print your QR code or share your unique link so clients land directly on{' '}
          <strong className="text-foreground">{provider.name}</strong>.
        </p>
        <div className="rounded-xl border border-border bg-secondary/50 px-3 py-2 font-mono text-xs break-all text-foreground">
          {publicUrl}
        </div>
        {actions}
      </div>
      {qrDataUrl && (
        <img
          src={qrDataUrl}
          alt={`QR code for ${provider.name}`}
          className="h-32 w-32 shrink-0 self-center rounded-2xl border border-border bg-white p-2"
        />
      )}
    </div>
  );
}
