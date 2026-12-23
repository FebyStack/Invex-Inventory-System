import { useState } from 'react';
import { saveFile } from '@/lib/download';
import { qrOf } from '@/lib/qr';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import { Skeleton } from '@/components/Skeleton';
import { toast } from '@/components/Toast';

/** The link for a sticker on a cabinet: it opens Stock out and does nothing else. */
export default function CabinetLinksPage() {
  const link = `${window.location.origin}/scan/out`;
  const { data: code, error, reload } = useLoad(() => qrOf(link), [link]);
  const [failed, setFailed] = useState('');

  async function copy() {
    setFailed('');
    try { await navigator.clipboard.writeText(link); toast('Link copied'); }
    catch { setFailed('This browser did not copy it. Hold or select the link, then copy it.'); }
  }
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Cabinet links</h1><p>A sticker or a printed code on a cabinet that opens Stock out</p></div>
      </header>
      <section className="page-shell page-pad cabinet-page">
        <div className="system-grid">
          <section className="system-card" aria-labelledby="link-title">
            <div className="system-head"><h2 id="link-title">The link</h2></div>
            <p className="cabinet-link">{link}</p>
            <ErrorText message={failed} />
            <button type="button" className="btn btn-primary" onClick={copy}>Copy the link</button>
            <h3>To make an NFC sticker</h3>
            <ol>
              <li>Get an app on a phone that writes NFC stickers.</li>
              <li>Write this link on an empty sticker, as a web address (URL).</li>
              <li>Lock the sticker in that app, so that nobody can write another link on it.</li>
              <li>Stick it on the cabinet, not on metal. Tap it once to try it.</li>
            </ol>
          </section>
          <section className="system-card" aria-labelledby="code-title">
            <div className="system-head"><h2 id="code-title">The same link as a QR code</h2></div>
            <ErrorText message={error} onRetry={reload} />
            {!error && (code ? (
              <figure className="cabinet-code">
                <img src={`data:image/svg+xml,${encodeURIComponent(code.svg)}`} alt={`QR code of ${link}`} />
                <figcaption>Stock out</figcaption>
              </figure>
            ) : <Skeleton width={200} height={224} radius={8} />)}
            <div className="cabinet-actions">
              <button type="button" className="btn btn-primary" disabled={!code} onClick={() => window.print()}>Print</button>
              <button type="button" className="btn btn-secondary" disabled={!code} onClick={() => void saveFile(new File([code!.image], 'invex-stock-out.png', { type: 'image/png' }))}>Save the picture</button>
            </div>
          </section>
          <section className="system-card" aria-labelledby="does-title">
            <div className="system-head"><h2 id="does-title">What it does</h2></div>
            <ul className="plain">
              <li>It only opens the page Stock out. It never takes anything out of the stock: somebody still chooses the products and presses Done.</li>
              <li>Who is not signed in signs in first, and then comes to Stock out.</li>
              <li>The link is the same for every cabinet and every site. Invex uses the site of the person.</li>
            </ul>
          </section>
          <section className="system-card" aria-labelledby="phone-title">
            <div className="system-head"><h2 id="phone-title">On an iPhone or iPad</h2></div>
            <ul className="plain">
              <li><b>An iPhone opens the link in Safari, not in Invex on the Home Screen.</b> The two do not know of each other: each has its own sign-in and its own list.</li>
              <li>In Safari saving needs the internet, and Invex says so on the page. Nothing waits there to be sent later.</li>
              <li>With Invex on the Home Screen it is quicker to open it there and press +, then Stock out.</li>
              <li><b>An iPad cannot read NFC stickers.</b> Its camera can read the QR code, which also opens Safari. On a shared iPad, use the + button in Invex.</li>
            </ul>
          </section>
        </div>
      </section>
    </>
  );
}
