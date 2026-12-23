import { chooseSite, getSync } from './offline/sync';

// "Count this item" about another site changes the site of this device, but only for that count.
let detour: { from: number; to: number } | null = null;
const here = () => getSync().snapshot?.site.id;

/** The device works at `site` until the pages of a count are left (endDetour). */
export async function siteDetour(site: number) {
  const from = here();
  if (from === site) return;
  await chooseSite(site);
  if (from) detour = { from: detour?.to === from ? detour.from : from, to: site };
}

/** Called on every page: back to the site of before, unless somebody chose another one meanwhile. Without a connection the next page tries again. */
export function endDetour(pathname: string) {
  if (!detour || pathname.startsWith('/scan/count')) return;
  const { from, to } = detour;
  if (here() !== to) { detour = null; return; }
  chooseSite(from).then(() => { detour = null; }, () => {});
}
