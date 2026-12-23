import { useEffect, useRef, useState } from 'react';
import { apiJson } from '@/lib/api';
import { codeText, parseCode, readCodes } from '@/lib/barcode';
import { fullName } from '@/lib/format';
import type { StockProduct } from '@/lib/offline/db';
import { getSync, syncNow } from '@/lib/offline/sync';
import { isOnline } from '@/lib/online';
import { pixelsOf, scanPhoto } from '@/lib/photo';
import { boxOf, makeSightings, type Box, type Read } from '@/lib/scan';
import { useHandScanner } from '@/lib/useHandScanner';
import ItemSearch from '@/components/stock/ItemSearch';
import Camera from './Camera';
import ChooseCard from './ChooseCard';
import MatchCard from './MatchCard';
import NotFoundDialog from './NotFoundDialog';

type Props = {
  products: StockProduct[]; siteId: number;
  /** One more box was shown. `again`: it is the last one, now with its code, lot or date. */
  onBox: (box: Box, again: boolean) => void;
  /** Something else is on screen: what comes into view meanwhile is not counted. */
  paused: boolean;
  /** What the page did with the last box, in words. */
  status: string;
};
/** `sure`: one product, to confirm. Else a few to choose from. */
type Card = { products: StockProduct[]; sure: boolean; read: Pick<Box, 'lot' | 'expiry'> };

/** Live reading of the barcode gives up after this. */
const GIVE_UP_MS = 10_000;
/** A code Invex does not know gets this long to be followed by one that it does: many boxes have more than one. */
const DOUBT_MS = 600;
/** A box confirmed by its photo often shows its barcode on the way back to the shelf: still the same box. */
const SAME_BOX_MS = 4_000;
/** The server gives the AI 8 seconds. */
const PHOTO_MS = 12_000;

const NO_PHOTO: Record<string, string> = {
  not_recognised: 'Not recognized.',
  needs_barcode: 'This is a controlled product, so its barcode is always needed.',
  AI_NOT_CONFIGURED: 'Reading photos is not set up.',
  AI_LIMIT: 'The limit for reading photos is reached for now.',
  AI_TIMEOUT: 'Reading the photo took too long.',
};
const readOf = (raw: string): Read | null => { const read = parseCode(raw); return read.code ? { ...read, raw, code: read.code } : null; };
const link = (code: string) => /^https?:/i.test(code);

/**
 * Finds out which product somebody holds: the barcode in view, a photo to confirm, a hand scanner, or the name. Photos
 * and what was read from them are only in memory. For every page that scans.
 */
export default function Scanner({ products, siteId, onBox, paused, status }: Props) {
  const [step, setStep] = useState<'box' | 'barcode'>('box');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [card, setCard] = useState<Card | null>(null);
  const [missing, setMissing] = useState<{ code?: string } | null>(null);
  const look = useRef<ReturnType<typeof makeSightings>>(null);
  const turn = useRef(0); // goes up with every new question: a late answer to an old one is not used
  const doubt = useRef<ReturnType<typeof setTimeout>>(undefined);
  const byPhoto = useRef({ product: 0, until: 0 });
  useEffect(() => () => { turn.current += 1; clearTimeout(doubt.current); }, []);

  const covered = paused || !!card || !!missing;
  useEffect(() => {
    if (step !== 'barcode' || covered || busy) return;
    const timer = setTimeout(() => setMissing({}), GIVE_UP_MS);
    return () => clearTimeout(timer);
  }, [step, covered, busy]);

  function start(next: typeof step, why = '') {
    turn.current += 1;
    clearTimeout(doubt.current);
    if (next === 'barcode') look.current = null; // a code that is in view already counts now
    setStep(next); setNote(why); setBusy(''); setCard(null); setMissing(null);
  }
  function found(box: Box, again = false) {
    const now = performance.now();
    if (box.raw && byPhoto.current.product === box.product.id && now < byPhoto.current.until) again = true;
    byPhoto.current = { product: !box.raw && box.product.id || 0, until: now + SAME_BOX_MS };
    start('box');
    onBox(box, again);
  }

  /** A code that is not on this device: the list here can be older than the one in Invex. */
  async function ask(read: Read) {
    const mine = (turn.current += 1);
    if (isOnline()) {
      setBusy('Asking Invex about this barcode…');
      const known = await apiJson('/scan/code', { method: 'POST', body: JSON.stringify({ code: read.raw, location_id: siteId }) }).then(() => true, () => false);
      if (known) await syncNow();
      if (mine !== turn.current) return;
      setBusy('');
      const box = known && boxOf(getSync().snapshot?.products ?? [], read);
      if (box) return found(box);
    }
    setMissing({ code: codeText(read.raw) });
  }

  /** Returns whether one of the codes is new and known. */
  function inView(raws: string[]) {
    const fresh = (look.current ??= makeSightings())(raws, performance.now()).map((read) => ({ read, box: boxOf(products, read) }));
    const known = fresh.filter(({ box, read }) => box && (read.again || !covered));
    known.forEach(({ box, read }) => found(box!, read.again));
    const strange = fresh.find(({ box, read }) => !box && !read.again && !link(read.code));
    if (strange && !known.length && !covered && !busy) {
      clearTimeout(doubt.current);
      doubt.current = setTimeout(() => ask(strange.read), DOUBT_MS);
    }
    return known.length > 0;
  }

  /** From a hand scanner or typed: always one more. */
  function typed(raw: string) {
    if (paused || card) return;
    const read = readOf(raw);
    const box = read && boxOf(products, read);
    if (box) found(box);
    else if (read) void ask(read);
  }
  useHandScanner(typed);

  async function onPicture(picture: HTMLCanvasElement, live: boolean) {
    start('box');
    const mine = turn.current;
    const current = () => mine === turn.current;
    try {
      setBusy('Looking at the photo…');
      // The barcode first: it is certain, and it uses none of the photo limit.
      const raws = await readCodes(pixelsOf(picture)).catch(() => []);
      if (!current()) return;
      const boxes = raws.map(readOf).flatMap((read) => (read && boxOf(products, read)) ?? []);
      if (boxes.length) {
        if (!live) found(boxes.find((b) => b.lot || b.expiry) ?? boxes[0]);
        else if (!inView(raws)) setNote('This box is on the list already. Take it away, then show it again to count one more.');
        return;
      }
      if (!isOnline()) return start('barcode', 'Reading photos needs the internet.');
      const photo = await scanPhoto(picture);
      if (!current()) return;
      const answer = await apiJson('/scan/photo', { method: 'POST', body: JSON.stringify({ photo, location_id: siteId }), signal: AbortSignal.timeout(PHOTO_MS) });
      if (!current()) return;
      if (answer.result === 'none') return start('barcode', NO_PHOTO[answer.reason]);
      const ids: number[] = answer.product_ids ?? [answer.product_id];
      const pick = (from: StockProduct[]) => ids.flatMap((id) => from.find((p) => p.id === id) ?? []);
      let shown = pick(products);
      if (shown.length < ids.length) { // a new product: this device's list is older
        await syncNow();
        if (!current()) return;
        shown = pick(getSync().snapshot?.products ?? []);
      }
      if (!shown.length) return start('barcode', NO_PHOTO.not_recognised);
      setCard({ products: shown, sure: answer.result === 'match', read: answer.read });
    } catch (e: any) {
      if (current()) start('barcode', NO_PHOTO[e.code] ?? 'The photo could not be read.');
    } finally {
      picture.width = 0; // gives the memory back at once
      if (current()) setBusy('');
    }
  }
  const byName = (product: StockProduct) => (product.is_controlled
    ? start('barcode', `${fullName(product)} is a controlled product, so its barcode is always needed.`)
    : found({ product, raw: null, barcode: null, lot: null, expiry: null, count: null }));
  const confirm = (product: StockProduct) => found({ product, raw: null, barcode: null, count: null, lot: card!.read.lot, expiry: card!.read.expiry });

  function search() {
    start('box');
    const field = document.getElementById('item-search');
    field?.focus(); // in the tap itself, or iOS shows no keyboard
    setTimeout(() => field?.focus()); // and once more after the dialog gave the focus back
  }

  return (
    <div className="scanner">
      <p className="scan-step" role="status">
        {busy || (step === 'barcode' ? <><strong>Scan the barcode</strong>{note}</> : note || status || 'Hold the barcode in view, or take a photo of the box.')}
      </p>
      <Camera onCodes={inView} onPicture={step === 'box' ? onPicture : undefined} />
      <ItemSearch products={products} onPick={byName} onCode={typed} />
      {card && (card.sure
        ? <MatchCard product={card.products[0]} onYes={() => confirm(card.products[0])} onNo={() => start('barcode')} />
        : <ChooseCard products={card.products} onPick={confirm} onNone={() => start('barcode')} />)}
      {missing && <NotFoundDialog code={missing.code} onRetry={() => start('box', 'Try the other side of the box.')} onSearch={search} />}
    </div>
  );
}
