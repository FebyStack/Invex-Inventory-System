import { useCallback, useEffect, useState, type DependencyList } from 'react';

/**
 * Loads data when `deps` change. A late answer for old deps never overwrites a newer one.
 * `reload()` fetches again (after a save, delete, …). `setData` lets a page update rows locally.
 *
 *   const { data, error, loading, reload } = useLoad(() => apiJson<any>(`/products?search=${q}`).then((r) => r.data), [q]);
 */
export function useLoad<T>(load: () => Promise<T>, deps: DependencyList) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let current = true;
    Promise.resolve()
      .then(() => { if (current) setLoading(true); return load(); })
      .then((d) => { if (current) { setData(d); setError(''); } })
      .catch((e) => { if (current) setError(e?.message || 'Could not load.'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller lists what `load` depends on
  }, [...deps, version]);

  return { data, setData, error, loading, reload };
}
