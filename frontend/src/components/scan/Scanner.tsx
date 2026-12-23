import { useEffect, useRef, useState, type ReactNode } from 'react';
import { apiJson, type ApiError } from '@/lib/api';
import { codeText, readCodes } from '@/lib/barcode';
import { clearFieldErrors } from '@/lib/formErrors';
import { fullName } from '@/lib/format';
import type { Snapshot, StockLabel, StockProduct } from '@/lib/offline/db';
import { getSync, syncNow } from '@/lib/offline/sync';
import { isOnline } from '@/lib/online';
import { pixelsOf, scanPhoto } from '@/lib/photo';
import { boxOf, labelCode, makeLook, readOf, refusedLabel, SAME_BOX_MS, type Box, type Read } from '@/lib/scan';
import { useHandScanner } from '@/lib/useHandScanner';
import ItemSearch from '@/components/stock/ItemSearch';
import Camera, { SideIcon } from './Camera';
import ChooseCard from './ChooseCard';
import MatchCard from './MatchCard';
import NotFoundDialog from './NotFoundDialog';

type Props = {
  stock: Snapshot;
  /** One more box was shown. `again`: it is the last one, now with its code, lot or date. */
  onBox: (box: Box, again: boolean) => void;
  /** Why a labelled box cannot be used on this page, in words; empty when it can. */
  refuse: (label: StockLabel) => string;
  /** Something else is on screen: what comes into view meanwhile is not counted. */
  paused: boolean;
  /** What the page did with the last box, in words. */
  status: string;
  /** A button about that box, next to those words. */
  action?: ReactNode;
  /** The product somebody just took off the list: its box counts again at once. */
  removed: number;
  /** What comes in with a transfer, or what is on the shelf, is counted: nothing says how many there are. */
  counting?: 'receive' | 'count';
  /** Only these can be found by name. */
  only?: StockProduct[];
};
/** `sure`: one product, to confirm. Else a few to choose from. `boxes`: they have the barcode that was scanned. */
type Card = { products: StockProduct[]; sure: boolean; read: Pick<Box, 'lot' | 'expiry'>; boxes?: Box[] };

/** Live reading of the barcode gives up after this. */
const GIVE_UP_MS = 10_000;
const clock = () => performance.now();
/** A code Invex does not know gets this long to be followed by one that it does: many boxes have more than one. */
const DOUBT_MS = 600;
/** The server gives the AI 8 seconds. */
const PHOTO_MS = 12_000;

const NO_PHOTO: Record<string, string> = {
  not_recognised: 'Not recognized.',
  needs_barcode: 'This is a controlled product, so its barcode is always needed.',
  AI_NOT_CONFIGURED: 'Reading photos is not set up.',
  AI_LIMIT: 'The limit for reading photos is reached for now.',
  AI_TIMEOUT: 'Reading the photo took too long.',
};
const link = (code: string) => /^https?:/i.test(code);

/**
 * Finds out which product somebody holds: the barcode in view, a photo to confirm, a hand scanner, or the name. Photos
 * and what was read from them are only in memory. For every page that scans.
 */
export default function Scanner({ stock, onBox, refuse, paused, status, action, removed, counting, only }: Props) {
  const { products } = stock;
  const [step, setStep] = useState<'box' | 'barcode'>('box');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [card, setCard] = useState<Card | null>(null);
  const [missing, setMissing] = useState<{ code?: string; why?: string; title?: string } | null>(null);
  const look = useRef<ReturnType<typeof makeLook>>(null);
  const turn = useRef(0); // goes up with every new question: a late answer to an old one is not used
  const doubt = useRef<ReturnType<typeof setTimeout>>(undefined);
  const last = useRef({ product: 0, photo: false, at: -Infinity });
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
  function found(box: Box, again = false, asked = false): void {
    if (box.choices) return choose(box.choices, again);
    if (box.raw && last.current.photo && isLast(box, clock())) again = true;
    if (!again || box.label || !card?.boxes) start('box'); // else the question is about another box
    const why = box.label && refuse(box.label);
    if (why) return isOnline() && !asked ? void ask(readOf(box.label!.code)!, why) : setMissing({ code: box.label!.code, why });
    last.current = { product: box.product.id, photo: !box.raw, at: clock() };
    onBox(box, again);
    clearFieldErrors(document.getElementById('item-search')!.parentElement!); // "Add an item first": scanned, so no field was edited
  }
  /** One of the same product came a moment ago. */
  const isLast = (box: Box, now: number) => last.current.product === box.product.id && now - last.current.at < SAME_BOX_MS && removed !== box.product.id;

  /** Several products have this barcode: somebody says which one it is, unless that was said about this very box. */
  function choose(boxes: Box[], again: boolean) {
    const said = boxes.find((b) => (again ? last.current.product === b.product.id : last.current.photo && isLast(b, clock())));
    if (said) return found({ ...said, chosen: true }, again);
    if (!again) {
      start('box');
      last.current = { product: 0, photo: false, at: -Infinity };
    }
    // Seen again: its lot or date is readable too. Without its card somebody already said "None of these".
    setCard((c) => (!again || c?.boxes?.[0].barcode!.id === boxes[0].barcode!.id ? { products: boxes.map((b) => b.product), sure: false, read: boxes[0], boxes } : c));
  }
  function noneOf(boxes: Box[]) {
    start('box');
    setMissing({
      code: codeText(boxes[0].raw!), title: 'This barcode is on other products',
      why: `Invex has it for ${boxes.map((b) => fullName(b.product)).join(' and ')}. Search for the product by name, and ask an admin to add this barcode to it.`,
    });
  }

  /** A code that is not on this device, or a label that cannot be used says it (`trouble`): the list here can be older than the one in Invex. */
  async function ask(read: Read, trouble = ''): Promise<void> {
    const mine = (turn.current += 1);
    const label = labelCode(read.raw);
    const at = clock();
    let why = trouble || (label ? 'This device does not know this label. It can be new, or the box is empty, cancelled or at another site. Search for the product by name, or scan the label again when there is a connection.' : undefined);
    if (isOnline()) {
      setBusy(`Asking Invex about this ${label ? 'label' : 'barcode'}…`);
      const answer = await apiJson('/scan/code', { method: 'POST', body: JSON.stringify({ code: read.raw, location_id: stock.site.id, for: counting }) }).catch((e: ApiError) => e);
      const known = !(answer instanceof Error);
      if (known) await syncNow();
      if (mine !== turn.current) return;
      setBusy('');
      const box = known && getSync().snapshot && boxOf(getSync().snapshot!, read);
      if (box) return found(box, !!label && isLast(box, at), true); // its barcode was readable first
      if (label && known) why = refuse(answer.label) || why;
      else if (label && answer.status) why = refusedLabel({ ...answer.data, code: answer.code, message: answer.message }, stock.site.name);
    }
    setMissing({ code: label ?? codeText(read.raw), why });
  }

  /** Returns whether one of the codes is new and known. */
  function inView(raws: string[]) {
    const fresh = (look.current ??= makeLook())(stock, raws, performance.now());
    const known = fresh.filter(({ box, again }) => box && (again || !covered));
    known.sort((a, b) => Number(!!a.box!.choices) - Number(!!b.box!.choices)).forEach(({ box, again }) => found(box!, again)); // the one that asks comes last
    const others = fresh.filter(({ box, again, read }) => !box && !again && !link(read.code));
    const strange = others.find(({ read }) => labelCode(read.raw)) ?? others[0];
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
    const box = read && boxOf(stock, read);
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
      const reads = raws.flatMap((raw) => readOf(raw) ?? []);
      const boxes = reads.flatMap((read) => boxOf(stock, read) ?? []);
      const strange = reads.find((read) => labelCode(read.raw) && !boxOf(stock, read));
      if (strange) return void ask(strange);
      if (boxes.length) {
        if (!live) found(boxes.find((b) => b.label) ?? boxes.find((b) => b.lot || b.expiry) ?? boxes[0]);
        else if (!inView(raws)) {
          const gone = boxes.find((b) => (b.choices ?? [b]).some((c) => c.product.id === removed));
          if (gone) found(gone);
          else setNote('This box is on the list already. Take it away, then show it again to count one more.');
        }
        return;
      }
      if (!isOnline()) return start('barcode', 'Reading photos needs the internet.');
      const photo = await scanPhoto(picture);
      if (!current()) return;
      const answer = await apiJson('/scan/photo', { method: 'POST', body: JSON.stringify({ photo, location_id: stock.site.id }), signal: AbortSignal.timeout(PHOTO_MS) });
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
      <div className="scan-said">
        <p className="scan-step" role="status">
          {busy || (step === 'barcode' ? <><strong>Scan the barcode</strong>{note}</> : note || status || 'Hold the barcode in view, or take a photo of the box.')}
        </p>
        {!busy && step === 'box' && !note && status && action}
      </div>
      <Camera onCodes={inView} onPicture={step === 'box' ? onPicture : undefined} />
      <button type="button" className="btn btn-secondary scan-search" onClick={() => document.getElementById('item-search')!.focus()}>
        <SideIcon><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></SideIcon>Search by name
      </button>
      <ItemSearch products={only ?? products} onHand={!counting} onPick={byName} onCode={typed} />
      {card && (card.sure
        ? <MatchCard product={card.products[0]} onYes={() => confirm(card.products[0])} onNo={() => start('barcode')} />
        : <ChooseCard products={card.products} shared={!!card.boxes} onNone={() => (card.boxes ? noneOf(card.boxes) : start('barcode'))}
          onPick={(product) => (card.boxes ? found({ ...card.boxes.find((b) => b.product.id === product.id)!, chosen: true }) : confirm(product))} />)}
      {missing && <NotFoundDialog {...missing} onRetry={() => start('box', missing.why ? '' : 'Try the other side of the box.')} onSearch={search} />}
    </div>
  );
}
