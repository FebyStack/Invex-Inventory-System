import { apiFetch } from '@/lib/api';
import { keepPhoto, missingPhotos, StorageError } from './db';

const AT_ONCE = 3;
let busy = false;
let full = false;

/** Gets the front photos (thumbnails) of the products kept on this device, so that Stock shows them without a connection. */
export async function fetchPhotos() {
  if (busy || full) return;
  busy = true;
  try {
    const missing = await missingPhotos();
    const next = async () => {
      for (let photo = missing.pop(); photo; photo = missing.pop()) {
        const res = await apiFetch(`/products/${photo[0]}/photos/front?size=thumb`);
        if (res.ok) await keepPhoto(photo, await res.blob());
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
  } catch (e) {
    full = e instanceof StorageError; // else the connection is gone: the next sync goes on
  }
  busy = false;
}
