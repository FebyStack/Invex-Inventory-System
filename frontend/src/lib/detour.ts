import { chooseSite, getSync } from './offline/sync';

// A task of another site changes the site of an admin's device, but only as long as the page of that task is open.
let detour: { from: number; to: number; page: string } | null = null;
const here = () => getSync().snapshot?.site.id;

/** The device works at `site` until somebody leaves `page`, for example /scan/receive (endDetour). */
export async function siteDetour(site: number, page: string) {
  const from = here();
  if (from === site) return;
  await chooseSite(site);
  if (from) detour = { from: detour?.to === from ? detour.from : from, to: site, page };
}

/** Called on every page: back to the site of before, unless somebody chose another one meanwhile. Without a connection the next page tries again. */
export function endDetour(pathname: string) {
  if (!detour || pathname.startsWith(detour.page)) return;
  const { from, to } = detour;
  if (here() !== to) { detour = null; return; }
  chooseSite(from).then(() => { detour = null; }, () => {});
}
