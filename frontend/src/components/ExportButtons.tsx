import { useState, type ReactNode } from 'react';
import { downloadFile } from '@/lib/download';
import { useOnline } from '@/lib/online';
import { ErrorText } from '@/components/Modal';

const FORMATS = [['csv', 'CSV'], ['xlsx', 'Excel']] as const;

/** Exports what the page shows. `path`: the file with the filters of the page (lib/exports.ts). `children`: what to know about it. */
export default function ExportButtons({ path, name, empty, children }: { path: string; name: string; /** There is nothing to export. */ empty?: boolean; children?: ReactNode }) {
  const online = useOnline();
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState({ path: '', message: '' });

  async function save(format: string) {
    setBusy(format); setFailed({ path, message: '' });
    try { await downloadFile(`${path}${path.includes('?') ? '&' : '?'}format=${format}`, `${name}.${format}`); }
    catch (e: any) { setFailed({ path, message: e.message }); }
    setBusy('');
  }
  return (
    <div className="export">
      <div className="export-buttons" role="group" aria-label="Export this list">
        <span aria-hidden="true">Export</span>
        {FORMATS.map(([format, label]) => (
          <button key={format} type="button" className="btn btn-sm btn-secondary" aria-label={`Export as ${label}`} disabled={!online || !!busy || empty} onClick={() => void save(format)}>{busy === format ? 'Making the file…' : label}</button>
        ))}
      </div>
      <p className="sr-only" role="status">{busy && 'Making the file'}</p>
      {!online && <p className="field-hint warn">Exporting needs the internet.</p>}
      {children && <p className="field-hint">{children}</p>}
      <ErrorText message={failed.path === path ? failed.message : ''} />{/* another filter may be fine */}
    </div>
  );
}
