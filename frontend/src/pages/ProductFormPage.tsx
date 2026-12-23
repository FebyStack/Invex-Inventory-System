import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useBlocker, useNavigate, useParams } from 'react-router-dom';
import { ApiError, apiJson, newSubmitKey } from '@/lib/api';
import { changed } from '@/lib/changed';
import { codeKey, codeText, productNumber, readCodes } from '@/lib/barcode';
import { fullName } from '@/lib/format';
import { clearFieldErrors, fieldError } from '@/lib/formErrors';
import type { Site } from '@/lib/offline/db';
import { syncNow } from '@/lib/offline/sync';
import { useOnline } from '@/lib/online';
import { photoOf, pixelsOf, toBase64, type Photo } from '@/lib/photo';
import { getUser } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ConfirmDialog, ErrorText } from '@/components/Modal';
import ProductPhoto, { BlobImage } from '@/components/ProductPhoto';
import Camera from '@/components/scan/Camera';
import Select from '@/components/Select';
import { Skeleton } from '@/components/Skeleton';
import { toast } from '@/components/Toast';
import type { ProductDetails } from '@/pages/ProductPage';

type Option = { id: number; name: string };
type Refs = { categories: Option[]; suppliers: Option[]; sites: Site[] };
type Side = 'front' | 'back';
type Named = { id: number; name: string; strength: string | null };
/** `pack` is text, as typed; `savedPack` what Invex has. `read`: taken from the photo. `owners`: other products have this code too; `shared`: that is right. */
type Code = { code: string; pack: string; savedPack?: string; read?: boolean; owners?: Named[]; shared?: boolean; error?: string };
/** The restock levels of one site, as typed. */
type SiteLevels = { site: Site; low: string; fill: string };
const READ_FIELDS = ['name', 'strength', 'form', 'maker'] as const;
type ReadField = (typeof READ_FIELDS)[number];
type Reading = Record<ReadField | 'barcode' | 'front_text' | 'back_text', string | null>;
type Values = Record<ReadField | 'category_id' | 'supplier_id' | 'sku' | 'unit_of_measure' | 'unit_price' | 'notes', string>;
type Form = {
  values: Values; track: boolean; controlled: boolean; codes: Code[]; levels: SiteLevels[];
  /** New photos only; the saved ones stay on the server. */
  photos: Partial<Record<Side, Photo>>;
  /** What is printed on the new photos, for recognizing the box later. */
  texts: Partial<Record<Side, string | null>>;
  /** Fields that hold what was read from the photo and that nobody has changed. */
  read: ReadField[];
  /** Somebody compared the strength that was read with the box. */
  strengthChecked: boolean;
};

const SIDES: Side[] = ['front', 'back'];
const READ_MS = 25_000; // the server gives up after 8, the rest is for sending the photos
const SAVE_MS = 60_000;
const UNITS = [
  ['pcs', 'Pieces (pcs)'], ['units', 'Units'], ['sets', 'Sets'], ['pairs', 'Pairs'], ['dozen', 'Dozen'], ['gross', 'Gross'],
  ['ream', 'Ream (Paper)'], ['sheet', 'Sheet'], ['pad', 'Pad'], ['box', 'Box / Case'], ['pack', 'Pack / Sachet'],
  ['bundle', 'Bundle / Crate'], ['roll', 'Roll / Spool'], ['bag', 'Bag / Pouch'], ['carton', 'Carton'], ['pallet', 'Pallet'],
  ['tray', 'Tray'], ['tube', 'Tube'], ['bottle', 'Bottle / Vial'], ['can', 'Can / Jar'], ['drum', 'Drum / Barrel'], ['bin', 'Bin / Tank'],
  ['kg', 'Kilograms (kg)'], ['g', 'Grams (g)'], ['mg', 'Milligrams (mg)'], ['ton', 'Metric Ton (t)'], ['lb', 'Pounds (lb)'], ['oz', 'Ounces (oz)'],
  ['L', 'Liters (L)'], ['ml', 'Milliliters (ml)'], ['gal', 'Gallons (gal)'], ['fl-oz', 'Fluid Ounces (fl oz)'], ['cup', 'Cup'], ['pint', 'Pint'], ['qt', 'Quart'],
  ['m', 'Meters (m)'], ['cm', 'Centimeters (cm)'], ['mm', 'Millimeters (mm)'], ['km', 'Kilometers (km)'], ['ft', 'Feet (ft)'], ['in', 'Inches (in)'], ['yd', 'Yards (yd)'],
  ['sq-m', 'Square Meters (sq m)'], ['sq-ft', 'Square Feet (sq ft)'], ['acre', 'Acre'],
];

/** Only for a hint to look again: the server decides whether two products are the same. */
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}.%/+]/gu, '');
const differs = (a: string, b: string | null | undefined) => !!a.trim() && !!b && plain(a) !== plain(b);

/** Add a product, or change one: photos of the front and the back, what they say, and the person's check of it. */
export default function ProductFormPage() {
  const { id } = useParams();
  const { data, error, reload } = useLoad(() => Promise.all([
    apiJson<{ data: Option[] }>('/categories'), apiJson<{ data: Option[] }>('/suppliers'),
    id ? apiJson<{ data: ProductDetails }>(`/products/${encodeURIComponent(id)}`) : null, id ? null : apiJson<{ data: Site[] }>('/locations'),
  ]).then(([categories, suppliers, product, sites]) => ({ refs: { categories: categories.data, suppliers: suppliers.data, sites: sites?.data ?? [] }, product: product?.data ?? null })), [id]);
  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>{id ? 'Edit product' : 'New product'}</h1>
          <p>{id ? (data?.product ? fullName(data.product) : '') : 'Two photos, then check what they say'}</p>
        </div>
      </header>
      <section className="page-shell page-pad">
        {data ? (data.refs.categories.length ? <ProductForm key={id} product={data.product} refs={data.refs} /> : (
          <div className="list-empty"><div className="title">Add a category first</div><div>Every product is in a category, for example "Medicines". <Link to="/categories">Go to Categories</Link></div></div>
        )) : error ? <ErrorText message={error} onRetry={reload} />
          : <div role="status"><span className="sr-only">Loading…</span><Skeleton height={320} radius={12} style={{ marginBottom: 12 }} /><Skeleton height={48} radius={8} /></div>}
      </section>
    </>
  );
}

const startForm = (product: ProductDetails | null, refs: Refs): Form => ({
  values: {
    name: product?.name ?? '', strength: product?.strength ?? '', form: product?.form ?? '', maker: product?.maker ?? '',
    category_id: String(product?.category_id ?? (refs.categories.length === 1 ? refs.categories[0].id : '')), supplier_id: String(product?.supplier_id ?? ''),
    sku: product?.sku ?? '', unit_of_measure: product?.unit_of_measure || 'pcs', unit_price: product?.unit_price ?? '',
    notes: product?.notes ?? '',
  },
  track: product?.track_expiry ?? true, controlled: product?.is_controlled ?? false,
  codes: (product?.barcodes ?? []).map((b) => {
    const pack = String(b.pack_size ?? '');
    const owners = product!.shared_barcodes.filter((o) => o.code === b.code);
    return { code: b.code, pack, savedPack: pack, owners, shared: owners.length > 0 };
  }),
  levels: product ? product.levels.map((l) => ({ site: { id: l.location_id, name: l.location_name }, low: String(l.low_level), fill: String(l.fill_level) }))
    : refs.sites.map((site) => ({ site, low: '', fill: '' })),
  photos: {}, texts: {}, read: [], strengthChecked: false,
});

/** What the server gets of the plain fields. */
const fieldsOf = ({ values: { sku: _sku, category_id, supplier_id, unit_price, ...rest }, track, controlled }: Form) => ({
  ...rest, category_id: Number(category_id), supplier_id: Number(supplier_id) || null, unit_price: Number(unit_price), track_expiry: track, is_controlled: controlled,
});

function ProductForm({ product, refs }: { product: ProductDetails | null; refs: Refs }) {
  const navigate = useNavigate();
  const online = useOnline();
  const [start] = useState(() => startForm(product, refs));
  const [form, setForm] = useState(start);
  const [step, setStep] = useState<Side | 'barcode' | 'form'>(product ? 'form' : 'front');
  const [stepNote, setStepNote] = useState('');
  const [reading, setReading] = useState<'no' | 'busy' | 'done' | 'failed' | 'off'>('no');
  const [seen, setSeen] = useState<Reading | null>(null);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; same?: Named } | null>(null);
  const latestReading = useRef(0);
  const busy = useRef(false); // a double tap comes before React has disabled the button
  const sent = useRef({ body: '', key: '' });
  const more = useRef<HTMLDetailsElement>(null);

  const { values, codes, photos, read } = form;
  const seenName = seen?.name && fullName({ name: seen.name, strength: seen.strength });
  const set = (key: keyof Values, value: string) => setForm((f) => ({ ...f, values: { ...f.values, [key]: value }, read: f.read.filter((r) => r !== key) }));
  const setLevel = (at: SiteLevels, next: Partial<SiteLevels>) => setForm((f) => ({ ...f, levels: f.levels.map((l) => (l === at ? { ...l, ...next } : l)) }));
  const setCode = (code: string, next: Partial<Code>) => setForm((f) => ({ ...f, codes: f.codes.map((c) => (c.code === code ? { ...c, ...next } : c)) }));

  // ---- Leaving ----
  const saved = useRef(false);
  const unsaved = form !== start || !!typed;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => unsaved && !saved.current && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => { if (getUser()) e.preventDefault(); }; // signing out has been decided already
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  // The camera and its buttons go with each step, so the focus moves on to the title of the next one.
  const title = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(step);
  const focusOn = useRef(''); // or on this field
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    const target = document.getElementById(focusOn.current) ?? title.current;
    focusOn.current = '';
    target?.focus();
    target?.scrollIntoView({ block: 'center' });
  }, [step]);
  const go = (next: typeof step) => { setStepNote(''); setStep(next); };

  // ---- Photos and what they say ----
  async function take(side: Side, picture: HTMLCanvasElement) {
    try {
      const photo = await photoOf(picture);
      const all = { ...photos, [side]: photo };
      setForm((f) => ({ ...f, photos: { ...f.photos, [side]: photo }, texts: { ...f.texts, [side]: null } }));
      const missing = product ? undefined : SIDES.find((s) => !all[s]);
      go(missing ?? 'form');
      // Without a valid product number it may be a link or a serial number, which other boxes do not share.
      readCodes(pixelsOf(picture)).then((found) => found.filter(productNumber).forEach((code) => addCode(code, true)), () => {});
      if (!missing) void readBox(all);
    } catch (e: any) { setStepNote(e.message); }
  }

  async function readBox(all: Form['photos']) {
    const mine = ++latestReading.current;
    setReading('busy');
    try {
      const images: Partial<Record<Side, string>> = {};
      for (const side of SIDES) if (all[side]) images[side] = await toBase64(all[side].image);
      const { data } = await Promise.race([
        apiJson<{ data: Reading }>('/products/read-photos', { method: 'POST', body: JSON.stringify(images) }),
        new Promise<never>((_, reject) => { setTimeout(reject, READ_MS, new Error('Too slow')); }),
      ]);
      if (mine !== latestReading.current) return; // a newer photo is being read
      setSeen(data);
      setForm((f) => {
        const next = { ...f, values: { ...f.values }, read: [...f.read], texts: { ...f.texts } };
        for (const side of SIDES) if (images[side]) next.texts[side] = data[`${side}_text`];
        for (const key of READ_FIELDS) {
          // What somebody typed or checked stays.
          if (!data[key] || (f.values[key].trim() && !f.read.includes(key)) || (key === 'strength' && f.strengthChecked)) continue;
          next.values[key] = data[key];
          if (!f.read.includes(key)) next.read.push(key);
        }
        if (differs(f.values.strength, data.strength)) next.strengthChecked = false; // a new photo says something else: compare again
        return next;
      });
      if (data.barcode) addCode(data.barcode, true, true);
      setReading(READ_FIELDS.some((key) => data[key]) ? 'done' : 'failed');
    } catch (e) {
      if (mine === latestReading.current) setReading(e instanceof ApiError && e.code === 'AI_NOT_CONFIGURED' ? 'off' : 'failed');
    }
  }

  // ---- Barcodes ----
  /** `ifNone`: the AI's reading of the digits counts only when the barcode itself could not be read. */
  function addCode(code: string, isRead = false, ifNone = false) {
    setForm((f) => (f.codes.some((c) => codeKey(c.code) === codeKey(code)) || (ifNone && f.codes.length) ? f
      : { ...f, codes: [...f.codes, { code, pack: '', read: isRead }] }));
    void findOwners(code);
  }
  async function findOwners(code: string) {
    const number = productNumber(code);
    if (!number) return; // the server looks at any other code when it saves
    const found = await apiJson<{ data: Named[] }>(`/products?search=${number}`).catch(() => null);
    if (found) setCode(code, { owners: found.data.filter((p) => p.id !== product?.id) });
  }
  function scanned(found: string[]) {
    if (!found.length) return;
    const code = found.find(productNumber) ?? found.find((c) => !/^https?:/i.test(c));
    if (!code) return setStepNote('This is a link to a website, not a product barcode. Look for the one with stripes.');
    if (codes.some((c) => codeKey(c.code) === codeKey(code))) toast(`${codeText(code)} is already in the list`);
    else { addCode(code); focusOn.current = `pack-${code}`; }
    go('form');
  }
  function addTyped() {
    const code = typed.trim();
    if (!code) return fieldError('barcode-typed', 'Type the number under the barcode.');
    if (codes.some((c) => codeKey(c.code) === codeKey(code))) return fieldError('barcode-typed', 'This barcode is already in the list.');
    addCode(code);
    setTyped('');
  }

  // ---- Saving ----
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy.current) return;
    clearFieldErrors(e.currentTarget);
    const missing = product ? [] : SIDES.filter((side) => !photos[side]);
    missing.forEach((side) => fieldError(`photo-${side}`, `Add a photo of the ${side}.`));
    if (missing.length) return;
    // A number typed but not added yet counts too.
    const last = typed.trim();
    const all: Code[] = last && !codes.some((c) => codeKey(c.code) === codeKey(last)) ? [...codes, { code: last, pack: '' }] : codes;
    if (last) { setForm((f) => ({ ...f, codes: all })); setTyped(''); }

    busy.current = true;
    setSaving(true); setError(null);
    try {
      const images: Record<string, object> = {};
      for (const side of SIDES) {
        const photo = photos[side];
        if (photo) images[side] = { image: await toBase64(photo.image), thumb: await toBase64(photo.thumb) };
      }
      const body = JSON.stringify({
        ...changed(fieldsOf(form), product && fieldsOf(start)), ...(!product && values.sku.trim() && { sku: values.sku.trim() }),
        levels: form.levels.filter((l) => !start.levels.includes(l)).map((l) => ({ location_id: l.site.id, low_level: Number(l.low), fill_level: Number(l.fill) })),
        photos: images,
        ...(photos.front && { front_text: form.texts.front ?? null }), ...(photos.back && { back_text: form.texts.back ?? null }),
        ...(all !== start.codes && { barcodes: all.map(({ code, pack, savedPack, shared }) => ({ code, shared, ...(pack !== savedPack && { pack_size: Number(pack) || null }) })) }),
      });
      // One form adds one product, also when an answer got lost and something was changed since. Each edit is its own save.
      if (!sent.current.key || (product && sent.current.body !== body)) sent.current = { body, key: newSubmitKey() };
      const answer = await apiJson<{ data?: { id: number } }>(product ? `/products/${product.id}` : '/products', {
        method: product ? 'PUT' : 'POST', headers: { 'Idempotency-Key': sent.current.key }, body, signal: AbortSignal.timeout(SAVE_MS),
      });
      saved.current = true;
      toast(`${fullName({ name: values.name.trim(), strength: values.strength.trim() })} ${product ? 'saved' : 'added'}`);
      void syncNow(); // so this device has it, with its photo
      const id = product?.id ?? answer.data?.id;
      navigate(id ? `/products/${id}` : '/products', { replace: true });
      return;
    } catch (err: any) { refused(err, all); }
    busy.current = false;
    setSaving(false);
  }
  function refused(err: ApiError, all: Code[]) {
    const { code, data, message } = err;
    const other: Named | undefined = data?.product_id && { id: data.product_id, name: data.name, strength: data.strength };
    const row = all[data?.item];
    if (err.status === 0) setError({ message: 'This needs the internet. Everything you entered is still here: press Save again when the connection is back.' });
    else if (code === 'SAME_PRODUCT') setError({ message, same: other });
    else if (row) {
      setCode(row.code, code === 'BARCODE_TAKEN' ? { owners: data.products, shared: false } : { error: message });
      setError({ message: 'Not saved. Check the barcode marked above.' });
      document.getElementById(`code-${codeKey(row.code)}`)?.scrollIntoView({ block: 'center' });
    } else {
      setError({ message: `Not saved. ${message}` });
      if (code === 'CODE_TAKEN') { more.current!.open = true; setTimeout(fieldError, 0, 'sku', message); }
    }
  }

  // ---- Screen ----
  const text = (key: ReadField, label: string, max: number, props: { required?: boolean; placeholder?: string } = {}) => {
    const isRead = read.includes(key);
    return (
      <div className={isRead ? 'form-group from-photo' : 'form-group'}>
        <label htmlFor={key}>{label}</label>
        <input id={key} type="text" className="form-control" maxLength={max} autoComplete="off" aria-describedby={`${key}-hint`} {...props} value={values[key]} onChange={(e) => set(key, e.target.value)} />
        <div id={`${key}-hint`} role="status">
          {isRead && <p className="field-hint read">Read from the photo. Check it.</p>}
          {(key === 'name' || key === 'strength') && differs(values[key], seen?.[key]) && <p className="field-hint warn">The photo says "{seen![key]}". Check the box.</p>}
          {key === 'strength' && reading === 'done' && !values.strength.trim() && <p className="field-hint warn">No strength was read. If the box shows one, type it.</p>}
        </div>
        {isRead && key === 'strength' && (
          <label className="check-row">
            <input id="strength-checked" type="checkbox" ref={(box) => box?.setCustomValidity(form.strengthChecked ? '' : 'Compare it with the box, then tick this.')} aria-label={`The box says ${values.strength}`} checked={form.strengthChecked} onChange={(e) => { const strengthChecked = e.target.checked; setForm((f) => ({ ...f, strengthChecked })); }} />
            <span>The box says <b>{values.strength}</b></span>
          </label>
        )}
      </div>
    );
  };
  const units = UNITS.some(([value]) => value === values.unit_of_measure) ? UNITS : [[values.unit_of_measure, values.unit_of_measure], ...UNITS];
  const number = SIDES.indexOf(step as Side) + 1;

  return (
    <form className={step === 'form' ? 'product-form' : 'product-form capturing'} onSubmit={save}>
      <div className="product-photos">
        {step === 'form' ? (
          <>
            <h2 ref={title} tabIndex={-1} className="sr-only">Photos and details</h2>
            <div className="photo-pair">{SIDES.map((side) => <PhotoCard key={side} side={side} photo={photos[side]} product={product} onTake={() => go(side)} />)}</div>
          </>
        ) : (
          <>
            <h2 ref={title} tabIndex={-1}>{step === 'barcode' ? 'Scan the barcode' : product ? `Photo of the ${step}` : `${number}. Photo of the ${step}`}</h2>
            <p className="field-hint">{step === 'barcode' ? 'Hold it in front of the camera. Invex reads it by itself.' : step === 'front' ? 'Fill the picture with the box, so that the name can be read.' : 'The other side, with the small print and the barcode.'}</p>
            {step === 'barcode' ? <Camera key="barcode" onCodes={scanned} /> : <Camera key="photo" onPicture={(picture) => take(step, picture)} />}
            <p className="field-hint warn" role="status">{stepNote}</p>
            {step === 'back' && photos.front && !product && !photos.back && <PhotoCard side="front" photo={photos.front} product={null} onTake={() => go('front')} />}
            <button type="button" className="btn btn-ghost" onClick={() => go('form')}>{step === 'barcode' ? 'Type the number instead' : product || unsaved ? 'Back to the details' : 'Type the details first'}</button>
          </>
        )}
      </div>

      <div className="product-fields">
        <p className="reading" role="status">
          {reading === 'busy' && 'Reading the box… You can type already.'}
          {reading === 'done' && 'Compare every field with the box before you save.'}
          {(reading === 'failed' || reading === 'off') && "Couldn't read the box. Type the details."}
          {reading === 'failed' && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { void readBox(photos); }}>Read again</button>}
        </p>
        <fieldset disabled={saving}>
          {text('name', 'Product name', 100, { required: true })}
          {text('strength', 'Strength (if it has one)', 60, { placeholder: '250 mg' })}
          <div className="form-row">{text('form', 'Form (optional)', 60, { placeholder: 'Tablet, cream, vial' })}{text('maker', 'Maker (optional)', 100)}</div>
          <div className="form-group">
            <label htmlFor="category_id">Category</label>
            <Select id="category_id" required value={values.category_id} onChange={(v) => set('category_id', v)} placeholder="Choose a category" options={refs.categories.map((c) => ({ value: String(c.id), label: c.name }))} />
          </div>

          <fieldset className="barcodes">
            <legend>Barcodes</legend>
            <ul className="barcode-list">
              {codes.map((c) => (
                <li key={c.code} id={`code-${codeKey(c.code)}`}>
                  <span className="mono">{codeText(c.code)}</span>
                  <button type="button" className="btn btn-ghost btn-sm" aria-label={`Remove barcode ${codeText(c.code)}`} onClick={() => setForm((f) => ({ ...f, codes: f.codes.filter((x) => x !== c) }))}>Remove</button>
                  <label htmlFor={`pack-${c.code}`}>How many inside?</label>
                  <input id={`pack-${c.code}`} type="number" inputMode="numeric" className="form-control" min={1} max={100000} step={1} aria-describedby="pack-hint" value={c.pack} onChange={(e) => setCode(c.code, { pack: e.target.value, error: undefined })} />
                  {c.read && (!c.owners?.length || c.shared) && <p className="field-hint read">Read from the photo. Check it.</p>}
                  {/^\d{8,}$/.test(c.code) && !productNumber(c.code) && <p className="field-hint warn">This is not a complete product number. Compare it with the box.</p>}
                  {!!c.owners?.length && (c.shared ? <p className="field-hint">Also on {c.owners.map(fullName).join(' and ')}. A scan asks which one it is.</p> : (
                    <>
                      <p className="field-error" role="alert"><span>
                        This barcode belongs to {c.owners.map(fullName).join(' and ')} in Invex. {c.owners.every((o) => differs(fullName(o), seenName)) && `The photo says ${seenName}. `}
                        Check that you have the right box. Some makers print the same code on two strengths.
                        {c.owners.map((o) => <Link key={o.id} to={`/products/${o.id}`}>Open {fullName(o)}</Link>)}
                      </span></p>
                      <button type="button" className="btn btn-secondary btn-lg both-have" onClick={() => { setCode(c.code, { shared: true }); document.getElementById(`pack-${c.code}`)?.focus(); }}>Yes, {c.owners.length > 1 ? 'all' : 'both'} have this code</button>
                    </>
                  ))}
                  {c.error && <p className="field-error" role="alert">{c.error}</p>}
                </li>
              ))}
            </ul>
            <p className="field-hint" id="pack-hint">{codes.length ? 'One piece is 1. Leave it empty to be asked at the first scan.' : 'None yet. With a barcode, a scan finds this product at once.'}</p>
            <button type="button" className="btn btn-secondary btn-lg" onClick={() => go('barcode')}>Scan a barcode</button>
            <div className="form-group barcode-typed">
              <label htmlFor="barcode-typed">Or type the number</label>
              <div>
                <input id="barcode-typed" type="text" className="form-control" maxLength={500} autoComplete="off" autoCapitalize="none" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); addTyped(); } }} />
                <button type="button" className="btn btn-secondary" onClick={addTyped}>Add</button>
              </div>
            </div>
          </fieldset>

          <label className="switch-row">
            <span>Track lot and expiry<span className="field-hint">Stock in asks for the date on the box.{product && !product.track_expiry && form.track && ' Pieces that are here already go into a lot without a date. Enter it on the Batches page.'}</span></span>
            <input type="checkbox" role="switch" checked={form.track} onChange={(e) => { const track = e.target.checked; setForm((f) => ({ ...f, track })); }} />
          </label>
          <label className="switch-row">
            <span>Controlled: always scan the barcode
              {form.controlled && !codes.length ? <span className="field-hint warn">Add a barcode, or nobody can take this product out.</span> : <span className="field-hint">A photo or the name alone is not enough.</span>}
            </span>
            <input type="checkbox" role="switch" checked={form.controlled} onChange={(e) => { const controlled = e.target.checked; setForm((f) => ({ ...f, controlled })); }} />
          </label>

          <fieldset className="levels">
            <legend>Restock levels</legend>
            <p className="field-hint">With "Low" or less in stock, the product comes on the restock list, to be filled up again. Leave both at 0 to keep it off the list.</p>
            {form.levels.map((l) => (
              <div key={l.site.id} role="group" aria-label={l.site.name}>
                <b>{l.site.name}</b>
                <div className="form-group">
                  <label htmlFor={`low-${l.site.id}`}>Low</label>
                  <input id={`low-${l.site.id}`} type="number" inputMode="numeric" className="form-control" min={0} step={1} placeholder="0" value={l.low} onChange={(e) => setLevel(l, { low: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor={`fill-${l.site.id}`}>Fill up to</label>
                  <input id={`fill-${l.site.id}`} type="number" inputMode="numeric" className="form-control" min={Number(l.low)} step={1} required={Number(l.low) > 0} placeholder="0" value={l.fill} onChange={(e) => setLevel(l, { fill: e.target.value })} />
                </div>
              </div>
            ))}
          </fieldset>

          <details ref={more} onInvalidCapture={(e) => { e.currentTarget.open = true; }}>
            <summary>More details (optional)</summary>
            <div className="form-row">
              <div className="form-group">
                <label htmlFor="unit_of_measure">Counted in</label>
                <Select id="unit_of_measure" value={values.unit_of_measure} onChange={(v) => set('unit_of_measure', v)} options={units.map(([value, label]) => ({ value, label }))} />
              </div>
              <div className="form-group">
                <label htmlFor="unit_price">Unit price (₱)</label>
                <input id="unit_price" type="number" inputMode="decimal" className="form-control" min={0} step="0.01" value={values.unit_price} onChange={(e) => set('unit_price', e.target.value)} />
              </div>
              <div className="form-group">
                <label htmlFor="supplier_id">Supplier</label>
                <Select id="supplier_id" value={values.supplier_id} onChange={(v) => set('supplier_id', v)} options={[{ value: '', label: 'None' }, ...refs.suppliers.map((s) => ({ value: String(s.id), label: s.name }))]} />
              </div>
              <div className="form-group">
                <label htmlFor="sku">Invex code{!product && ' (made for you if empty)'}</label>
                <input id="sku" type="text" className="form-control" autoComplete="off" readOnly={!!product} value={values.sku} onChange={(e) => set('sku', e.target.value)} />
              </div>
            </div>
            <div className="form-group">
              <label htmlFor="notes">Notes</label>
              <textarea id="notes" className="form-control" rows={3} maxLength={2000} value={values.notes} onChange={(e) => set('notes', e.target.value)} />
            </div>
          </details>
        </fieldset>

        <div className="done-bar">
          <span role="alert">
            {error ? <>{error.message} {error.same && <Link to={`/products/${error.same.id}`}>Open {fullName(error.same)}</Link>}</>
              : !online && 'This needs the internet. What you entered stays here.'}
          </span>
          <button type="submit" className="btn btn-primary btn-lg" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>

      {blocker.state === 'blocked' && (
        <ConfirmDialog title="Leave without saving?" text="The photos and everything you entered here will be lost." confirmLabel="Leave" danger
          onConfirm={() => { saved.current = true; blocker.proceed(); }} onClose={() => { if (!saved.current) blocker.reset(); }} />
      )}
    </form>
  );
}

function PhotoCard({ side, photo, product, onTake }: { side: Side; photo?: Photo; product: ProductDetails | null; onTake: () => void }) {
  const has = !!photo || !!product?.has_photos;
  return (
    <div className="photo-card">
      {photo ? <span className="product-photo large"><BlobImage blob={photo.image} alt={`Your photo of the ${side}`} /></span>
        : <ProductPhoto product={product ?? { id: 0, name: '' }} side={side} large />}
      <button type="button" id={`photo-${side}`} className="btn btn-secondary" onClick={onTake}>{has ? 'Retake' : 'Add'} the {side}</button>
    </div>
  );
}
