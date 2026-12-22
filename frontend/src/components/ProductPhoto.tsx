import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { fullName } from '@/lib/format';
import { readPhoto } from '@/lib/offline/db';

/** Shows a photo that is in memory. Its address ends with the image. */
export function BlobImage({ blob, alt }: { blob: Blob; alt: string }) {
  const show = useCallback((img: HTMLImageElement | null) => {
    if (!img) return;
    const url = URL.createObjectURL(blob);
    img.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return <img ref={show} alt={alt} />;
}

type Props = {
  product: { id: number; name: string; strength?: string | null; photo_version?: string | null };
  side?: 'front' | 'back';
  /** The large photo; without it the small one, which also works offline for the products kept on this device. */
  large?: boolean;
};

async function load({ id, version, side, large }: { id: number; version: string; side: string; large: boolean }) {
  const kept = side === 'front' ? () => readPhoto(id, version) : async () => undefined;
  const here = large ? undefined : await kept();
  if (here) return here;
  const res = await apiFetch(`/products/${id}/photos/${side}${large ? '' : '?size=thumb'}`).catch(() => null);
  return res?.ok ? res.blob() : large ? kept() : undefined;
}

/** A photo of a product's box, loaded once it is near the screen. A neutral box stands in while there is none. */
export default function ProductPhoto({ product, side = 'front', large = false }: Props) {
  const { id, photo_version: version } = product;
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const [photo, setPhoto] = useState<Blob>();

  useEffect(() => {
    const watcher = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { setNear(true); watcher.disconnect(); } }, { rootMargin: '200px' });
    watcher.observe(box.current!);
    return () => watcher.disconnect();
  }, []);

  useEffect(() => {
    if (!near || !version) return;
    let left = false;
    void load({ id, version, side, large }).then((loaded) => { if (!left) setPhoto(loaded); });
    return () => { left = true; setPhoto(undefined); };
  }, [near, id, version, side, large]);

  return (
    <span ref={box} className={large ? 'product-photo large' : 'product-photo'}>
      {photo ? <BlobImage blob={photo} alt={`${side === 'front' ? 'Front' : 'Back'} of ${fullName(product)}`} />
        : <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><path d="M3.27 6.96L12 12.01l8.73-5.05M12 22.08V12" /></svg>}
    </span>
  );
}
