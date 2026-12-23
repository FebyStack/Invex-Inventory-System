type Sent = { id: string; made_at: string; data: string };

// Lists sent to Invex without an answer, by person, kind and site. In memory, like the lists themselves (drafts.ts).
const sent = new Map<string, Sent>();

export const isUnanswered = (key: string) => sent.has(key);
export const answered = (key: string) => { sent.delete(key); };

/**
 * The id and time to send this list with. Until Invex answers, every next try has the same id, also after going to
 * another page and back: the server then saves it once, and says so when the list was changed in between.
 */
export function sameRecord(key: string, data: object, newId: () => string): Pick<Sent, 'id' | 'made_at'> {
  const text = JSON.stringify(data);
  const last = sent.get(key);
  const next = last?.data === text ? last : { id: last?.id ?? newId(), made_at: new Date().toISOString(), data: text };
  sent.set(key, next);
  return { id: next.id, made_at: next.made_at };
}
