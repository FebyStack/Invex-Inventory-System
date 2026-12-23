import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { fmtDateTime, fmtTime, humanize, timeAgo } from '@/lib/format';
import { count } from '@/lib/offline/sync';
import { REVIEW_KIND } from '@/lib/records';
import { backupWarnings, bytesText, endOf, longText, outcomeText, pushReason, type Backup, type Run } from '@/lib/system';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import { Skeleton } from '@/components/Skeleton';
import StatusBadge, { type Tone } from '@/components/StatusBadge';
import { toast } from '@/components/Toast';

// Field names follow GET /api/system/health. A block that could not be read has only its status.
type Block<T> = ({ status: 'ok' | 'check' } & T) | { status: 'failed' };
type Person = { user_id: number; username: string; full_name: string; location_name: string | null };
type Health = {
  checked_at: string;
  hourly: Block<{ sender_on: boolean; sites: { location_id: number; location_name: string; open_time: string; close_time: string; last_run: string | null; missed: string[] }[] }>;
  push: Block<{ on: boolean; failed: number; reasons: { reason: string; count: number }[] }>;
  photo_reads: Block<{ used: number; limit: number; outcomes: { outcome: string; count: number }[] }>;
  sign_ins: Block<{
    failed: number; unknown: { count: number; last_at: string | null }; locked: (Person & { until: string })[];
    people: (Person & { sign_in_failed: number; pin_failed: number; pin_locked: number; account_disabled_try: number; last_at: string })[];
  }>;
  errors: Block<{ count: number; latest: { id: number; method: string; path: string; status: number; message: string; username: string | null; created_at: string }[] }>;
  database: Block<{ bytes: number; tables: { name: string; bytes: number; rows: number }[] }>;
  waiting: Block<{ total: number; kinds: { kind: string; count: number; oldest_at: string }[] }>;
  app: Block<{ version: string; node: string; started_at: string; uptime_seconds: number; migration: string | null; missing: string[]; ai: boolean; push: boolean; supabase_sign_in: boolean }>;
  backup: Block<Backup>;
  devices: Block<{ devices: { session_id: number; person: string | null; device: string; location_name: string | null; last_sync_at: string | null; waiting: number | null }[] }>;
};
type Name = Exclude<keyof Health, 'checked_at'>;

const TITLE: Record<Name, string> = {
  backup: 'Backups', waiting: 'Waiting for an admin', sign_ins: 'Sign-ins and PINs', devices: 'Devices not synced for a day', hourly: 'Hourly restock messages',
  push: 'Notifications', photo_reads: 'Photo reading today', errors: 'Errors on the server', database: 'Database', app: 'Invex itself',
};
const STATE: Record<'ok' | 'check' | 'failed', [string, Tone]> = { ok: ['OK', 'ok'], check: ['Check this', 'warn'], failed: ['Could not be read', 'danger'] };
/** How often to look while a backup runs. */
const LOOK_AGAIN = 3000;

/** How the server is doing, one card for each part: a part that cannot be read leaves the others as they are. */
export default function SystemPage() {
  const { data, error, loading, reload } = useLoad(() => apiJson<{ data: Health }>('/system/health').then((r) => r.data), []);
  const [started, setStarted] = useState<number | null>(null); // the backup somebody started here
  const backup = data?.backup.status === 'failed' ? null : data?.backup;
  const running = !!backup && (!!backup.running || (started !== null && endOf(started, backup) === 'running'));
  useEffect(() => {
    if (!running || loading) return;
    const timer = setTimeout(reload, LOOK_AGAIN);
    return () => clearTimeout(timer);
  }, [running, loading, reload]);

  const look = data && (Object.keys(TITLE) as Name[]).filter((name) => data[name].status !== 'ok').map((name) => TITLE[name]);
  const card = <N extends Name>(name: N, children: (block: Exclude<Health[N], { status: 'failed' }>) => ReactNode) => (
    <Card title={TITLE[name]} status={data?.[name].status}>{data && data[name].status !== 'failed' && children(data[name] as Exclude<Health[N], { status: 'failed' }>)}</Card>
  );
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>System</h1><p>Whether everything of Invex works</p></div>
        <div className="header-actions"><button type="button" className="btn btn-secondary" disabled={loading} onClick={reload}>{loading ? 'Looking…' : 'Refresh'}</button></div>
      </header>
      <section className="page-shell page-pad system-page">
        <ErrorText message={error} onRetry={reload} />
        {(data || !error) && (
          <>
            {data && <p className="system-summary"><b>{look!.length ? `Look at: ${look!.join(', ')}.` : 'Everything is OK.'}</b> Last updated {fmtDateTime(data.checked_at)}.</p>}
            {!data && <p className="sr-only" role="status">Loading…</p>}
            <div className="system-grid">
              {card('backup', (b) => <Backups backup={b} started={started} running={running} onStarted={(id) => { setStarted(id); reload(); }} onBusy={reload} />)}
              {card('waiting', ({ total, kinds }) => (total === 0 ? <p>Nothing waits for an admin.</p> : (
                <>
                  <ul>{kinds.map((k) => (
                    <li key={k.kind}><Link className="link" to={k.kind === 'transfer_short' ? '/transfers?tab=way' : '/reviews'}>{k.kind === 'transfer_short' ? 'Missing pieces of a transfer' : REVIEW_KIND[k.kind] ?? k.kind}</Link><span>{k.count}, the oldest {timeAgo(k.oldest_at)}</span></li>
                  ))}</ul>
                  <p className="field-hint">An admin decides them on To review and on Transfers.</p>
                </>
              )))}
              {card('sign_ins', (s) => <SignIns {...s} reload={reload} />)}
              {card('devices', ({ devices }) => (devices.length === 0 ? <p>Every signed-in device synced in the last day.</p> : (
                <>
                  <ul>{devices.map((d) => (
                    <li key={d.session_id}>
                      <span><b>{d.person ?? d.device}</b><span className="sub">{[d.person ? d.device : 'Shared iPad', d.location_name].filter(Boolean).join(' · ')}</span></span>
                      <span>{d.last_sync_at ? timeAgo(d.last_sync_at) : 'Not synced yet'}{!!d.waiting && <span className="sub warn">{count(d.waiting)} waiting on it</span>}</span>
                    </li>
                  ))}</ul>
                  <p className="field-hint">Ask them to open Invex with the internet on. A device that is gone can be signed out on Accounts or Shared iPads.</p>
                </>
              )))}
              {card('hourly', ({ sender_on, sites }) => (
                <>
                  {!sender_on && <p className="warn">This server does not send them. Another one may.</p>}
                  {sites.length === 0 && <p>There are no sites yet.</p>}
                  <ul>{sites.map((site) => (
                    <li key={site.location_id}>
                      <span><b>{site.location_name}</b><span className="sub">Open {clock(site.open_time)} to {clock(site.close_time)}</span></span>
                      <span>{site.last_run ? `Last ${fmtDateTime(site.last_run)}` : 'None yet'}{site.missed.length > 0 && <span className="sub warn">Missed: {site.missed.map(fmtTime).join(', ')}</span>}</span>
                    </li>
                  ))}</ul>
                </>
              ))}
              {card('push', ({ on, failed, reasons }) => (
                <>
                  <p>{on ? failed ? `${failed} did not arrive in the last 24 hours.` : 'None failed in the last 24 hours.' : 'Notifications on phones and computers are not set up on this server. Messages in the bell work.'}</p>
                  <ul>{reasons.map((r) => <li key={r.reason}><span className="why">{pushReason(r.reason)}</span><span>{r.count}</span></li>)}</ul>
                </>
              ))}
              {card('photo_reads', ({ used, limit, outcomes }) => (
                <>
                  <p>{limit === 0 ? 'Reading photos is turned off. Barcodes and names work.' : `${used} of ${limit} photos.${used >= limit ? ' The limit of today is reached: until tomorrow only barcodes and names work.' : ''}`}</p>
                  <ul>{outcomes.map((o) => <li key={o.outcome}><span className="why">{outcomeText(o.outcome)}</span><span>{o.count}</span></li>)}</ul>
                </>
              ))}
              {card('errors', ({ count: errors, latest }) => (errors === 0 ? <p>None in the last 24 hours.</p> : (
                <>
                  <p>{errors} in the last 24 hours, the last one {timeAgo(latest[0].created_at)}.</p>
                  <details>
                    <summary>{latest.length < errors ? `The last ${latest.length}` : 'See them'}</summary>
                    <ul>{latest.map((e) => <li key={e.id}><span><b>{e.method} {e.path}</b><span className="sub">{e.status}: {e.message}</span><span className="sub">{fmtDateTime(e.created_at)}{e.username && `, ${e.username}`}</span></span></li>)}</ul>
                  </details>
                </>
              )))}
              {card('database', ({ bytes, tables }) => (
                <>
                  <p>{bytesText(bytes)}. The biggest parts:</p>
                  <ul>{tables.map((t) => <li key={t.name}><span>{humanize(t.name)}</span><span>{bytesText(t.bytes)}{t.rows > 0 && `, about ${t.rows.toLocaleString('en-US')} ${t.rows === 1 ? 'row' : 'rows'}`}</span></li>)}</ul>
                </>
              ))}
              {card('app', (a) => (<>
                {a.missing.length > 0 && <div className="warn">
                  <p>The update of Invex is not finished: the database misses {a.missing.length === 1 ? 'a file' : 'files'} of <code>database/migrations</code>. Whoever looks after the server runs {a.missing.length === 1 ? 'it' : 'them in this order'}:</p>
                  <ol>{a.missing.map((file) => <li key={file}><code>{file}</code></li>)}</ol>
                </div>}
                <ul>
                  <li><span>Version</span><span>{a.version}</span></li>
                  <li><span>Running for</span><span>{longText(a.uptime_seconds)}, since {fmtDateTime(a.started_at)}</span></li>
                  <li><span>Last database change</span><span>{a.migration ?? 'Not known'}</span></li>
                  <li><span>Photo reading and Ask Invex</span><span>{a.ai ? 'Set up' : 'Not set up'}</span></li>
                  <li><span>Notifications</span><span>{a.push ? 'Set up' : 'Not set up'}</span></li>
                  <li><span>Sign-in through Supabase</span><span>{a.supabase_sign_in ? 'Set up' : 'Not set up'}</span></li>
                  <li><span>Node</span><span>{a.node}</span></li>
                </ul>
              </>))}
            </div>
          </>
        )}
      </section>
    </>
  );
}

function Card({ title, status, children }: { title: string; status?: 'ok' | 'check' | 'failed'; children: ReactNode }) {
  const id = useId();
  return (
    <section className="system-card" aria-labelledby={id}>
      <div className="system-head"><h2 id={id}>{title}</h2>{status && <StatusBadge tone={STATE[status][1]}>{STATE[status][0]}</StatusBadge>}</div>
      {!status ? <Skeleton height={64} radius={8} /> : status === 'failed' ? <p>Invex could not read this part. The other cards are right. Press Refresh to try again.</p> : children}
    </section>
  );
}

/** "09:00", as the settings have it, like every other time. */
const clock = (time: string) => fmtTime(`2000-01-01T${time}`);
const madeAt = (run: Run) => fmtDateTime(run.finished_at ?? run.started_at);

function Backups({ backup, started, running, onStarted, onBusy }: { backup: Backup; started: number | null; running: boolean; onStarted: (id: number) => void; onBusy: () => void }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const { hour, keep_days, last_good, last, failed } = backup;
  const ready = backup.key && backup.folder;
  const end = started === null || running ? null : endOf(started, backup);

  async function start() {
    setAsking(true); setError('');
    try { onStarted((await apiJson<{ data: Run }>('/system/backup', { method: 'POST' })).data.id); }
    catch (e: any) { setError(e.message); if (e.code === 'BACKUP_RUNNING') onBusy(); }
    setAsking(false);
  }
  return (
    <>
      {backupWarnings(backup).map((line) => <p key={line} className="warn">{line}</p>)}
      <ul>
        {last_good && <li><span>Last good one</span><span>{madeAt(last_good)}{last_good.bytes !== null && `, ${bytesText(last_good.bytes)}`}</span></li>}
        {hour !== null && <li><span>Made every night</span><span>From {clock(`${String(hour).padStart(2, '0')}:00`)} in Manila, kept for {keep_days} days</span></li>}
      </ul>
      <div role="status">
        {running && <p>Making a backup… You can leave this page, it goes on.</p>}
        {end === 'good' && last && <p className="good">The backup is made and checked: {bytesText(last.bytes ?? 0)}.</p>}
      </div>
      <ErrorText message={error || (end === 'failed' ? `The backup failed. ${last?.message ?? ''}` : '')} />
      <button type="button" className="btn btn-primary" disabled={!ready || asking || running} onClick={start}>{asking || running ? 'Backing up…' : 'Back up now'}</button>
      {failed.length > 0 && (
        <details open={last?.ok === false}>
          <summary>Failed in the last 30 days: {failed.length === 10 ? '10 or more' : failed.length}</summary>
          <ul>{failed.map((run) => <li key={run.id}><span><b>{madeAt(run)}</b><span className="sub">{run.manual ? 'Started by hand. ' : ''}{run.message}</span></span></li>)}</ul>
        </details>
      )}
      <p className="field-hint">Putting a backup back is done on the server. The README says how.</p>
    </>
  );
}

function SignIns({ failed, people, unknown, locked, reload }: Exclude<Health['sign_ins'], { status: 'failed' }> & { reload: () => void }) {
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState('');
  async function unlock({ user_id, full_name }: Person) {
    setBusy(user_id); setError('');
    try { await apiJson(`/users/${user_id}/pin/unlock`, { method: 'POST' }); toast(`The PIN of ${full_name} is unlocked`); reload(); }
    catch (e: any) { setError(e.message); }
    setBusy(0);
  }
  return (
    <>
      <ErrorText message={error} />
      {locked.map((p) => (
        <div key={p.user_id} className="system-locked">
          <span><b>The PIN of {p.full_name} is locked</b><span className="sub">{[p.location_name, `until ${fmtTime(p.until)}`].filter(Boolean).join(', ')}</span></span>
          <button type="button" className="btn btn-secondary" disabled={!!busy} aria-label={`Unlock the PIN of ${p.full_name}`} onClick={() => unlock(p)}>{busy === p.user_id ? 'Unlocking…' : 'Unlock'}</button>
        </div>
      ))}
      <p>{failed ? `${failed} wrong ${failed === 1 ? 'try' : 'tries'} in the last 24 hours.` : 'Nothing went wrong in the last 24 hours.'}</p>
      <ul>
        {people.map((p) => (
          <li key={p.user_id}>
            <span><b>{p.full_name}</b><span className="sub">{[p.username, p.location_name].filter(Boolean).join(' · ')}</span></span>
            <span>{([['wrong password', p.sign_in_failed], ['wrong PIN', p.pin_failed], ['PIN locked', p.pin_locked], ['tried a disabled account', p.account_disabled_try]] as const)
              .filter(([, n]) => n).map(([what, n]) => `${n} × ${what}`).join(', ')}<span className="sub">{timeAgo(p.last_at)}</span></span>
          </li>
        ))}
        {unknown.count > 0 && <li><span><b>A name Invex does not know</b></span><span>{unknown.count} × <span className="sub">{timeAgo(unknown.last_at)}</span></span></li>}
      </ul>
    </>
  );
}
