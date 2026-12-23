import { useEffect, useState } from 'react';
import { FILE_READY, shareFile } from '@/lib/download';
import { ConfirmDialog } from '@/components/Modal';

/** "Your file is ready": an iPhone or iPad opens it only right after a tap, and making it took too long for that. */
export default function FileReady() {
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => {
    const show = (e: Event) => setFile((e as CustomEvent<File>).detail);
    window.addEventListener(FILE_READY, show);
    return () => window.removeEventListener(FILE_READY, show);
  }, []);
  if (!file) return null;
  return (
    <ConfirmDialog title="Your file is ready" text={`${file.name}: open it, save it in Files, print it or send it.`} confirmLabel="Open or save" onClose={() => setFile(null)}
      onConfirm={() => shareFile(file).catch(() => { throw new Error('This device could not open the file. Open Invex in Safari and make the file there.'); })} />
  );
}
