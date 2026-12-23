import { toast } from '@/components/Toast';
import { apiFetch, friendlyError } from './api';
import { isApple, needsHomeScreen } from './homeScreen';

/** A file is ready, but the tap that asked for it is too long ago to open it: FileReady asks for another one. */
export const FILE_READY = 'invex:file-ready';

/** Opens the share sheet of an iPhone or iPad: from there a file can be saved, opened, printed or sent. Only just after a tap. */
export const shareFile = (file: File) => navigator.share({ files: [file] })
  .catch((e) => { if (e.name !== 'AbortError') throw e; }); // closed without choosing something

/** Gives a file to the person. Invex on the Home Screen of an iPhone or iPad has no downloads, so there it is shared. */
export async function saveFile(file: File) {
  if (isApple(navigator) && !needsHomeScreen() && navigator.canShare?.({ files: [file] })) {
    return shareFile(file).catch(() => { window.dispatchEvent(new CustomEvent(FILE_READY, { detail: file })); });
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`${file.name} is in your downloads`);
}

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
  const blob = await res.blob();
  await saveFile(new File([blob], match ? decodeURIComponent(match[1]) : fallbackName, { type: blob.type }));
}

/** Labels in one PDF, at most. */
export const PER_PDF = 100;
/** Downloads the stickers of these labels, at most PER_PDF of them. */
export const labelsPdf = (ids: number[]) => downloadFile(`/labels.pdf?ids=${ids.join(',')}`, 'labels.pdf');
