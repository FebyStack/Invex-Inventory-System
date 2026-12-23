// The words and numbers of the System page and of the comparison of the sites. No screen in here. Field names follow
// GET /api/system/health.

export type Run = { id: number; manual: boolean; started_at: string; finished_at: string | null; ok: boolean | null; bytes: number | null; file: string | null; message: string | null };
export type Backup = { hour: number | null; keep_days: number; key: boolean; folder: boolean; running: Run | null; last_good: Run | null; last: Run | null; failed: Run[] };

export function bytesText(bytes: number) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  const step = bytes < 1024 ? 0 : Math.min(Math.floor(Math.log2(bytes) / 10), units.length - 1);
  const n = bytes / 1024 ** step;
  return `${n < 10 && step ? n.toFixed(1) : Math.round(n)} ${units[step]}`;
}

const many = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
/** "3 days", "5 hours", "12 minutes". */
export function longText(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return many(minutes, 'minute');
  return minutes < 48 * 60 ? many(Math.floor(minutes / 60), 'hour') : many(Math.floor(minutes / 1440), 'day');
}

/** Why a notification did not arrive, from the short code the server keeps. */
export function pushReason(reason: string) {
  if (reason === 'TIMEOUT') return 'no answer in time';
  return reason.startsWith('HTTP') ? `refused by the notification service (${reason})` : `the notification service could not be reached (${reason})`;
}

const OUTCOME: Record<string, string> = { ok: 'read', started: 'still running', timeout: 'no answer in time', unavailable: 'the reader did not work', limit: 'not tried, the limit of the day was reached' };
export const outcomeText = (outcome: string) => OUTCOME[outcome] ?? outcome;

/** What is wrong with the setup of the backups, in plain words. Empty when nothing is. */
export function backupWarnings({ hour, key, folder, last_good }: Pick<Backup, 'hour' | 'key' | 'folder' | 'last_good'>) {
  const missing = [!folder && 'no folder', !key && 'no key'].filter(Boolean).join(' and ');
  return [
    missing && `This server cannot make backups: ${missing} is set for them. Whoever looks after the server sets it. The README says how.`,
    hour === null && 'The nightly backup is off on this server.',
    last_good ? last_good.message : 'There is no good backup yet.',
  ].filter((line): line is string => !!line);
}

/** How a backup that was started by hand ended. `last` is the newest one the server knows. */
export function endOf(started: number, { running, last }: Pick<Backup, 'running' | 'last'>): 'running' | 'good' | 'failed' {
  if (running || !last || last.id < started || last.ok === null) return 'running';
  return last.ok ? 'good' : 'failed';
}

export const accuracyText = ({ counts, counts_matched }: { counts: number; counts_matched: number }) => (counts ? `${Math.floor((counts_matched / counts) * 100)}%` : 'No counts');
