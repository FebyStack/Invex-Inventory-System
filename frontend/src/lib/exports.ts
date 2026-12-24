// Which file the export buttons of a page ask for: what the page shows, with its filters. ExportButtons adds the format.

const KINDS: Record<string, string> = { stock_in: 'in', stock_out: 'out', write_off: 'write_off', correction: 'correction', count: 'count' };

const fileOf = (name: string, filters: Record<string, string>) => {
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
  return `/export/${name}${query && `?${query}`}`;
};

export const transfersFile = (filters: { status?: string; location_id: string; from?: string; to?: string }) => fileOf('transfers', filters);

/** Null when no file has what the page shows: transfers have a file of their own, which knows no person. */
export function recordsFile({ kind, user_id, ...filters }: { kind: string; location_id: string; user_id: string; from: string; to: string }) {
  if (kind !== 'transfer') return fileOf('records', { location_id: filters.location_id, user_id, from: filters.from, to: filters.to, kind: KINDS[kind] ?? '' });
  return user_id ? null : transfersFile(filters);
}
