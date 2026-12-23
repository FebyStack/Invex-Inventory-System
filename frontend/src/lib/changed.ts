/**
 * What an edit sends: only what was changed, so it never puts back what somebody else changed meanwhile. `before` holds
 * the same fields as they were when the form opened; without it (something new) everything is sent.
 */
export const changed = <T extends object>(now: T, before: Partial<T> | null | undefined): Partial<T> => (before
  ? Object.fromEntries(Object.entries(now).filter(([key, value]) => value !== before[key as keyof T])) as Partial<T> : now);
