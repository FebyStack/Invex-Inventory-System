import { createContext, useContext, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { apiJson } from './api';
import { restockList, type RestockRow } from './offline/stock';
import { useStock } from './offline/useStock';
import { useOnline } from './online';
import { isShared } from './session';
import { useLoad } from './useLoad';

/** Fired after something was ordered or a level changed: the list and its badges load again. */
export const RESTOCK_EVENT = 'invex:restock';

/**
 * The restock list: the server's, with every site this person sees; without a connection and on a shared device the one
 * of this device's own stock (`fromDevice`). AppLayout loads it once for the page and the badges.
 */
export function useLoadRestock(allowed: boolean) {
  const online = useOnline();
  const stock = useStock();
  const { pathname } = useLocation();
  const ask = allowed && online && !isShared();
  const { data, error, reload } = useLoad(() => (ask ? apiJson<{ data: RestockRow[] }>('/restock').then((r) => r.data) : Promise.resolve(null)), [ask, pathname, stock]);
  useEffect(() => { window.addEventListener(RESTOCK_EVENT, reload); return () => window.removeEventListener(RESTOCK_EVENT, reload); }, [reload]);
  const fromDevice = !ask || (!data && !!error);
  const rows = fromDevice ? stock && restockList(stock) : data;
  return { rows, fromDevice, error: ask ? error : '', reload, toOrder: rows?.filter((r) => r.state !== 'ordered').length ?? 0 };
}

export const Restock = createContext<ReturnType<typeof useLoadRestock> | null>(null);
export const useRestock = () => useContext(Restock)!; // every page is inside AppLayout
