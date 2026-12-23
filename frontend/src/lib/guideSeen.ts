import { apiJson } from './api';
import { isGuideDue } from './guide';
import { getUser, ownerId } from './session';

// Who has seen the guide on this device. The server remembers it for people (guide_seen_at), so that it does not come
// again on their next device; a shared device has only this.
const KEY = 'invex_guide';
const seen = (): number[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { return []; } };

export const guideDue = () => { const user = getUser(); return !!user && isGuideDue(user, seen().includes(ownerId(user))); };

/** The guide was read or skipped. */
export function guideSeen() {
  const me = ownerId();
  try { if (!seen().includes(me)) localStorage.setItem(KEY, JSON.stringify([...seen(), me])); } catch { /* storage blocked: the server still knows */ }
  tellGuideSeen();
}
/** Tells the server, also at a later start when there was no connection. */
export function tellGuideSeen() {
  const user = getUser();
  if (!user || user.device || user.guide_seen_at !== null || !seen().includes(ownerId(user))) return;
  apiJson<{ data: { guide_seen_at: string } }>('/auth/guide-seen', { method: 'POST' }).then((r) => { user.guide_seen_at = r.data.guide_seen_at; }).catch(() => {});
}
