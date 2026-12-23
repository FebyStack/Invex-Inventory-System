import { apiFetch, friendlyError } from './api';

/**
 * Downloads a file from the API with the signed-in token (a plain <a href> cannot send it).
 * Throws an Error with the server's message when the request fails.
 *
 *   await downloadFile(`/export/products?format=xlsx&location_id=${id}`, 'products.xlsx');
 */
export async function downloadFile(path: string, fallbackName = 'export') {
  const res = await apiFetch(path);
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.message || friendlyError(res.status));
  }
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const name = match ? decodeURIComponent(match[1]) : fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Labels in one PDF, at most. */
export const PER_PDF = 100;
/** Downloads the stickers of these labels, at most PER_PDF of them. */
export const labelsPdf = (ids: number[]) => downloadFile(`/labels.pdf?ids=${ids.join(',')}`, 'labels.pdf');
