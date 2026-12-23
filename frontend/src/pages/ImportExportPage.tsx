import { useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { apiJson, newSubmitKey } from '@/lib/api';
import { downloadFile, saveFile } from '@/lib/download';
import { humanize } from '@/lib/format';
import { PICK, stillWrong, whatHappens, whatStays, type Known } from '@/lib/importRows';
import { can } from '@/lib/session';
import { ErrorText, DiscardBar } from '@/components/Modal';
import Select from '@/components/Select';

type Ref = { id: number; name: string };
type Refs = { locations: Ref[]; categories: Ref[]; suppliers: Ref[] };
/** A parsed row as edited in the review dialog; inputs keep their text and the picks their option value ('' = none). */
type Row = {
  /** Its number in the file. */
  row: number;
  name: string; strength?: string | null; initial_quantity: number | string; unit_of_measure: string;
  /** At the site of the row. Empty: a product that is there already keeps its own. */
  low_level: number | string | null; fill_level: number | string | null;
  unit_price: number | string; expiry_date: string | null; location_id: string; category_id: string; supplier_id: string;
  /** The product with this name, when Invex has it. */
  product: Known | null;
};
/** `unknown`: columns that are not read. `note`: how the file was read, when that can be wrong. `warnings` need a tick. `file` is its fingerprint, so Invex knows it when it comes again. */
type Parsed = { data: (Row & { errors: string[] })[]; fields: string[]; unknown: string[]; note: string | null; warnings: string[]; file: string };
type Result = { ok: boolean; message: string; /** Pieces came in: a delivery at each site. */ delivered?: boolean };

const TEMPLATE_FIELDS = ['name', 'strength', 'initial_quantity', 'unit_of_measure', 'low_level', 'fill_level', 'unit_price', 'expiry_date'];
const TEMPLATE_ROWS = [
  ['Sample Product', '250 mg', '50', 'pcs', '10', '30', '25.50', ''],
  ['Expiry Tracked Item', '', '20', 'box', '5', '15', '150.00', '2030-12-31'],
];
const EXPORTS = [
  ['products', 'Products catalog', 'All active products with categories and suppliers'],
  ['stock-report', 'Stock report', 'Current stock by product and site'],
  ['movement-log', 'Movement log', 'Everything that changed the stock, since the start'],
] as const;
const PICKS = [['location_id', 'Site', 'locations'], ['category_id', 'Category', 'categories'], ['supplier_id', 'Supplier', 'suppliers']] as const;

/** What a date or number field can show. Anything else from the file stands in a text field, as it was written. */
const FITS: Record<string, (v: string) => boolean> = {
  date: (v) => v.length === 10 && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v),
  number: (v) => !Number.isNaN(Number(v)),
};
const id = (v: string) => (v === '' ? null : parseInt(v, 10));

const DownloadIcon = () => (
  <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" /></svg>
);

function downloadTemplate(e: MouseEvent) {
  e.preventDefault();
  const csv = [TEMPLATE_FIELDS, ...TEMPLATE_ROWS].map((r) => r.join(',')).join('\n');
  void saveFile(new File([csv], 'invex_product_template.csv', { type: 'text/csv' }));
}

/** Two-step product import (upload, review, commit) and bulk exports. */
export default function ImportExportPage() {
  const canImport = can('products.edit');
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [review, setReview] = useState<{ parsed: Parsed; refs: Refs } | null>(null);
  const [exportError, setExportError] = useState('');

  function selectFile(f: File) {
    setFileError('');
    const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
    if (!['csv', 'xlsx'].includes(ext)) return setFileError('Choose a .csv or .xlsx file.');
    if (f.size > 5 * 1024 * 1024) return setFileError('That file is over 5 MB. Split it and try again.');
    setFile(f);
    setResult(null);
  }

  function clearFile() {
    setFile(null);
    setResult(null);
    if (inputRef.current) inputRef.current.value = '';
  }

  function onDrag(e: DragEvent, over: boolean) {
    e.preventDefault();
    setDragOver(over);
  }

  async function upload() {
    if (!file) return;
    setParsing(true);
    setResult(null);
    const body = new FormData();
    body.append('file', file);
    try {
      const parsed = await apiJson<Parsed>('/import/products', { method: 'POST', body });
      const [l, c, s] = await Promise.all(['/locations', '/categories', '/suppliers'].map((p) => apiJson<any>(p)));
      setReview({ parsed, refs: { locations: l.data ?? [], categories: c.data ?? [], suppliers: s.data ?? [] } });
    } catch (e: any) {
      setResult({ ok: false, message: e.message || 'Could not read the file. Try again.' });
    } finally {
      setParsing(false);
    }
  }

  function exportData(type: string) {
    setExportError('');
    downloadFile(`/export/${type}?format=csv`, `${type}.csv`).catch((e) => setExportError(e.message || 'Could not export. Try again.'));
  }

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>{canImport ? 'Import / Export' : 'Export'}</h1>
          <p>{canImport ? 'Add products from a file, or download your data' : 'Download products, stock and movements'}</p>
        </div>
      </header>

      <section className="page-pad">
        <div className="ie-row">
          {canImport && (
          <div>
            <div className="section-head" style={{ padding: 0 }}>
              <div><div className="title">Import data</div><div className="sub">Upload a CSV or Excel file to add products in bulk</div></div>
            </div>
            <div className={`ie-drop ${dragOver ? 'dragover' : ''}`} role="button" tabIndex={0}
              onClick={() => inputRef.current?.click()}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click(); } }}
              onDragEnter={(e) => onDrag(e, true)} onDragOver={(e) => onDrag(e, true)} onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { onDrag(e, false); if (e.dataTransfer.files.length) selectFile(e.dataTransfer.files[0]); }}>
              <div className="ie-drop-icon">
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12" /></svg>
              </div>
              <div className="ie-drop-title">Drop a CSV or Excel file here</div>
              <div className="ie-drop-sub">or click to browse · .csv or .xlsx · max 5 MB</div>
              <button type="button" className="btn btn-secondary btn-sm" tabIndex={-1}>Choose file</button>
            </div>
            {/* Outside the drop zone so its click doesn't bubble back into the zone's handler. */}
            <input ref={inputRef} type="file" accept=".csv,.xlsx" style={{ display: 'none' }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) selectFile(f); }} />

            <div className="ie-template-link">
              <span style={{ color: 'var(--fg-2)' }}>Need a template?</span>{' '}
              <a href="#" onClick={downloadTemplate}>products.csv</a>
            </div>
            {fileError && <div style={{ marginTop: 12 }}><ErrorText message={fileError} /></div>}

            {file && (
              <>
                <div className="ie-file-preview">
                  <div className="file-name">{file.name}</div>
                  <button className="btn btn-ghost btn-sm" onClick={clearFile} aria-label="Remove file">X</button>
                </div>
                <button className="btn btn-primary" style={{ width: '100%', marginTop: 12 }} disabled={parsing} onClick={upload}>
                  {parsing ? 'Reading…' : 'Upload and review'}
                </button>
              </>
            )}

            {result && (
              <div style={{ marginTop: 16 }}>
                {result.ok ? <div className="import-success" role="status">{result.message}{result.delivered && <> What came in is in <Link to="/records" className="link">Records</Link>: you can undo it there.</>}</div> : (
                  <div className="import-errors" role="alert">
                    <h4>Import failed</h4>
                    <p style={{ color: 'var(--fg-2)', fontSize: 12 }}>{result.message}</p>
                  </div>
                )}
              </div>
            )}
          </div>
          )}

          <div>
            <div className="section-head" style={{ padding: 0 }}>
              <div><div className="title">Export data</div><div className="sub">The list, the stock and the movements as a file</div></div>
            </div>
            <div className="ie-export-list">
              {EXPORTS.map(([type, title, sub]) => (
                <div key={type} className="ie-export-item" role="button" tabIndex={0} onClick={() => exportData(type)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); exportData(type); } }}>
                  <div className="ie-icon-tile"><DownloadIcon /></div>
                  <div style={{ flex: 1 }}><div className="ie-export-title">{title}</div><div className="ie-export-sub">{sub}</div></div>
                  <span className="ie-format">CSV</span>
                </div>
              ))}
            </div>
            {exportError && <div style={{ marginTop: 12 }}><ErrorText message={exportError} /></div>}
          </div>
        </div>
      </section>

      {review && (
        <ReviewDialog parsed={review.parsed} refs={review.refs} onClose={() => setReview(null)}
          onImported={(done) => { setReview(null); clearFile(); setResult({ ok: true, ...done }); }} />
      )}
    </>
  );
}

function ReviewDialog({ parsed, refs, onClose, onImported }: {
  parsed: Parsed; refs: Refs; onClose: () => void; onImported: (done: Omit<Result, 'ok'>) => void;
}) {
  const [initial] = useState<Row[]>(() => parsed.data.map(({ errors: _errors, ...r }) => ({ ...r, location_id: '', category_id: '', supplier_id: '' })));
  const [rows, setRows] = useState(initial);
  const [rowErrors, setRowErrors] = useState<Record<number, string[]>>(() => Object.fromEntries(parsed.data.flatMap((r, i) => (r.errors.length ? [[i, r.errors]] : []))));
  const [warnings, setWarnings] = useState(parsed.warnings);
  const [checked, setChecked] = useState(false);
  const [bulk, setBulk] = useState({ location_id: '', category_id: '', supplier_id: '' });
  const [error, setError] = useState('');
  const [submitKey] = useState(newSubmitKey);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false); // "Discard your changes?" after Cancel on edited rows

  function change(next: Row[]) {
    setRows(next);
    setRowErrors((errors) => stillWrong(errors, rows, next));
  }
  const edit = (i: number, field: keyof Row, value: string) => change(rows.map((r, j) => (j === i ? { ...r, [field]: value } : r)));

  function applyBulk() {
    change(rows.map((r) => ({
      ...r,
      location_id: bulk.location_id || r.location_id,
      category_id: bulk.category_id || r.category_id,
      supplier_id: bulk.supplier_id || r.supplier_id,
    })));
  }

  async function confirm() {
    const missing = rows.flatMap((r, i) => (!r.location_id || !r.category_id ? [i] : []));
    if (missing.length) {
      setRowErrors((prev) => ({ ...prev, ...Object.fromEntries(missing.map((i) => [i, [...(prev[i] ?? []).filter((x) => x !== PICK), PICK]])) }));
      return;
    }
    setSaving(true);
    setError('');
    const payload = rows.map(({ product: _product, ...r }) => ({
      ...r,
      location_id: id(r.location_id), category_id: id(r.category_id), supplier_id: id(r.supplier_id),
    }));
    try {
      const res = await apiJson<any>('/import/products/commit', { method: 'POST', headers: { 'Idempotency-Key': submitKey }, body: JSON.stringify({ rows: payload, file: parsed.file, checked: checked ? warnings : [] }) });
      onImported({ message: res.message, delivered: res.records.length > 0 });
    } catch (e: any) {
      // The server numbers what it was sent from 1.
      if (Array.isArray(e.data?.errors)) setRowErrors(Object.fromEntries(e.data.errors.map((x: { row: number; errors: string[] }) => [x.row - 1, x.errors])));
      if (e.data?.warnings) { setWarnings(e.data.warnings); setChecked(false); }
      setError(e.message || 'Some rows are missing required fields.');
      setSaving(false);
    }
  }

  const options = (items: Ref[]) => [{ value: '', label: '—' }, ...items.map((o) => ({ value: String(o.id), label: o.name }))];
  const input = (i: number, field: keyof Row, props: { type: string; min?: string; step?: string }) => {
    const value = String(rows[i][field] ?? '');
    return (
      <input className="form-control" {...props} type={!value || (FITS[props.type]?.(value) ?? true) ? props.type : 'text'} value={value}
        aria-invalid={rowErrors[i]?.some((x) => x.startsWith(field)) || undefined} onChange={(e) => edit(i, field, e.target.value)} aria-label={`${humanize(field)}, row ${rows[i].row}`} />
    );
  };
  const happens = whatHappens(rows, initial);
  const stays = rows.map((r, i) => whatStays(r, initial[i]));
  const kept = stays.filter(Boolean).length;
  const wrong = Object.keys(rowErrors).map((i) => rows[Number(i)].row);

  // On the body, above the sidebar and the + button. No close on a backdrop click: this dialog holds edited rows, and a stray
  // click must not discard them.
  return createPortal(
    <div className="modal" style={{ display: 'flex' }} role="dialog" aria-modal="true" aria-label="Review imported products">
      <div className="modal-content" style={{ maxWidth: 1080 }}>
        <div className="modal-header">
          <h2>Review imported products</h2>
          <p style={{ fontSize: 12, color: 'var(--fg-3)', marginTop: 4 }}>
            Pick a site and a category for each row. The supplier is optional. Codes are filled in when you import.
          </p>
        </div>
        {asking && <DiscardBar onKeep={() => setAsking(false)} onDiscard={onClose} />}
        <div className="modal-body" style={{ padding: 0 }}>
          <div className="bulk-apply">
            <div className="bulk-title">Apply to all</div>
            <div className="bulk-controls">
              {PICKS.map(([field, label, list]) => (
                <Select key={field} ariaLabel={`${label} for all rows`} value={bulk[field]}
                  onChange={(v) => setBulk((b) => ({ ...b, [field]: v }))}
                  options={[{ value: '', label: `${label}…` }, ...refs[list].map((o) => ({ value: String(o.id), label: o.name }))]} />
              ))}
              <button type="button" className="btn btn-secondary btn-sm" onClick={applyBulk}>Apply</button>
            </div>
          </div>
          {error && <div className="review-error"><ErrorText message={error} /></div>}
          {(parsed.note || parsed.unknown.length > 0 || kept > 0 || wrong.length > 0 || warnings.length > 0) && (
            <div className="review-notes">
              {parsed.note && <p><b>{parsed.note}</b></p>}
              {parsed.unknown.length > 0 && <p><b>Not read from this file: {parsed.unknown.join(', ')}.</b> Invex reads {parsed.fields.join(', ')}. To use another column, give it one of these names and upload the file again.</p>}
              {kept > 0 && <p><b>{kept === 1 ? '1 row has' : `${kept} rows have`} other values than Products.</b> For a product that Invex has, an import only adds pieces. Its price, unit, levels and other details stay as they are: change them on Products. What differs is said at the row.</p>}
              {wrong.length > 0 && <p><b>To correct: {wrong.length === 1 ? 'row' : 'rows'} {wrong.join(', ')}.</b> What to write is said at the row.</p>}
              {warnings.length > 0 && (
                <>
                  <p><b>Is this right?</b> If not, correct it here, or cancel and correct the file.</p>
                  <ul>{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
                  <label className="check-row"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /><span>I looked at {warnings.length === 1 ? 'this' : 'these'}: import it as it is</span></label>
                </>
              )}
            </div>
          )}
          <div className="review-table-wrap">
            <table className="review-table">
              <thead>
                <tr>
                  <th>Name</th><th>Strength</th><th className="num">Qty</th><th>Unit</th><th className="num">Low</th><th className="num">Fill up to</th><th className="num">Unit price</th>
                  <th>Expiry</th>{PICKS.map(([, label]) => <th key={label}>{label}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={rowErrors[i] ? 'row-error' : ''}>
                    <td className="name-cell">
                      {input(i, 'name', { type: 'text' })}
                      <div className="sub">{happens[i]} {stays[i]}</div>
                      {rowErrors[i] && <div className="row-error-msg">Row {r.row}: {rowErrors[i].join('\n')}</div>}
                    </td>
                    <td className="strength-cell">{input(i, 'strength', { type: 'text' })}</td>
                    <td className="num num-cell">{input(i, 'initial_quantity', { type: 'number', min: '0' })}</td>
                    <td className="uom-cell">{input(i, 'unit_of_measure', { type: 'text' })}</td>
                    <td className="num num-cell">{input(i, 'low_level', { type: 'number', min: '0' })}</td>
                    <td className="num num-cell">{input(i, 'fill_level', { type: 'number', min: '0' })}</td>
                    <td className="num num-cell">{input(i, 'unit_price', { type: 'number', min: '0', step: '0.01' })}</td>
                    <td className="date-cell">{input(i, 'expiry_date', { type: 'date' })}</td>
                    {PICKS.map(([field, label, list]) => (
                      <td key={field} className="pick-cell">
                        <Select ariaLabel={label} value={r[field]} onChange={(v) => edit(i, field, v)} options={options(refs[list])} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={() => (rows !== initial ? setAsking(true) : onClose())}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={confirm} disabled={saving}>{saving ? 'Importing…' : 'Import'}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
