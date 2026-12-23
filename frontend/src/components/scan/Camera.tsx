import { useEffect, useRef, useState, type ReactNode } from 'react';
import { readCodes } from '@/lib/barcode';
import { frameOf, pictureOf, pixelsOf } from '@/lib/photo';

type Props = {
  /** Shows the shutter: a picture taken with it (`live`), or a chosen file. */
  onPicture?: (picture: HTMLCanvasElement, live: boolean) => void | Promise<void>;
  /**
   * Reads barcodes all the time the camera is on, and tells about every picture, also when it has none. Without
   * `onPicture` a chosen file is read for them too.
   */
  onCodes?: (codes: string[]) => void;
};
/** Without this, one stubborn frame after the other would keep the phone busy. */
const PAUSE_MS = 150;
const LIVE_SIDE = 1280;
const READER_FAILED = 'The barcode reader did not start. Open Invex again, or type the number.';

const PROBLEMS: Record<string, string> = {
  NotAllowedError: 'The camera is blocked for Invex. Allow it in the settings of your browser, then try again.',
  NotFoundError: 'This device has no camera that Invex can use.',
  NotReadableError: 'Another app is using the camera. Close it, then try again.',
};

/**
 * The rear camera, live. It is off as soon as it is not on screen: another page or step, a hidden tab, a locked phone.
 * Without a camera, or when it is blocked, a photo can still be chosen.
 */
export default function Camera({ onPicture, onCodes }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [torch, setTorch] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [visible, setVisible] = useState(() => !document.hidden);

  useEffect(() => {
    const change = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, []);

  useEffect(() => {
    if (!visible) return;
    let mine: MediaStream | null = null;
    let left = false;
    const failed = (name: string) => { if (!left) setProblem(PROBLEMS[name] ?? 'The camera did not start.'); };
    // Browsers offer the camera only over https (and on localhost).
    if (!navigator.mediaDevices) failed('NotFoundError');
    else navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }).then((opened) => {
      if (left) return opened.getTracks().forEach((track) => track.stop());
      mine = opened;
      opened.getVideoTracks()[0].onended = () => { setStream(null); failed(''); }; // unplugged, or taken by a call
      setProblem('');
      setStream(opened);
    }).catch((e) => failed(e.name));
    return () => {
      left = true;
      mine?.getTracks().forEach((track) => track.stop());
      setStream(null); setTorch(false);
    };
  }, [visible, attempt]);

  useEffect(() => {
    if (!stream || !video.current) return;
    video.current.srcObject = stream;
    video.current.play().catch(() => {}); // it also starts by itself (autoPlay)
  }, [stream]);

  const tell = useRef(onCodes);
  useEffect(() => { tell.current = onCodes; });
  const reads = !!onCodes;
  useEffect(() => {
    if (!stream || !reads) return;
    let on = true;
    void (async () => {
      while (on) {
        const frame = video.current && frameOf(video.current, LIVE_SIDE);
        try {
          const codes = frame ? await readCodes(pixelsOf(frame)) : [];
          if (on && frame) tell.current?.(codes);
        } catch { if (on) setNote(READER_FAILED); return; }
        await new Promise((resolve) => { setTimeout(resolve, PAUSE_MS); });
      }
    })();
    return () => { on = false; };
  }, [stream, reads]);

  async function shoot() {
    const picture = video.current && frameOf(video.current);
    if (!picture) return;
    setBusy(true); setNote('');
    await onPicture!(picture, true);
    setBusy(false);
  }

  async function choose(file?: File) {
    if (!file) return;
    setBusy(true); setNote('');
    try {
      const picture = await pictureOf(file);
      if (onPicture) await onPicture(picture, false);
      else {
        const codes = await readCodes(pixelsOf(picture)).catch(() => { throw new Error(READER_FAILED); });
        if (codes.length) onCodes?.(codes);
        else setNote('There is no barcode in this photo that can be read. Try another photo, or type the number.');
      }
    } catch (e: any) { setNote(e.message); }
    setBusy(false);
  }

  const track = stream?.getVideoTracks()[0];
  const hasTorch = !!(track?.getCapabilities?.() as { torch?: boolean } | undefined)?.torch;
  async function light() {
    // `torch` is missing from TypeScript's list.
    await track!.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] }).then(() => setTorch(!torch), () => {});
  }

  return (
    <div className="camera">
      <div className="camera-view">
        {stream ? <video ref={video} autoPlay muted playsInline aria-label="Live camera" />
          : <p role="status">{problem || 'Starting the camera…'}</p>}
        {stream && hasTorch && <button type="button" className="btn btn-secondary camera-torch" aria-pressed={torch} onClick={light}><SideIcon><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" /></SideIcon>Light</button>}
        {!stream && problem && navigator.mediaDevices && <button type="button" className="btn btn-secondary" onClick={() => { setProblem(''); setAttempt(attempt + 1); }}>Try the camera again</button>}
      </div>
      <div className="camera-actions">
        <button type="button" className="btn btn-secondary btn-lg camera-file" disabled={busy} onClick={() => files.current?.click()}>
          <SideIcon><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" /></SideIcon>{busy ? 'Opening…' : 'Choose a photo'}
        </button>
        {onPicture && <button type="button" className="shutter" aria-label="Take the photo" disabled={!stream || busy} onClick={shoot} />}
        <input ref={files} type="file" accept="image/*" hidden aria-label="Choose a photo"
          onChange={(e) => { const [file] = e.target.files ?? []; e.target.value = ''; void choose(file); }} />
      </div>
      <p className="field-hint warn" role="status">{note}</p>
    </div>
  );
}

/** For the buttons at the side of the camera on a phone. Elsewhere they are words only. */
export const SideIcon = ({ children }: { children: ReactNode }) => (
  <svg className="side-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
);
