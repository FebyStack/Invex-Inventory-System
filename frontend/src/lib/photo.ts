/** A photo ready to show and to send: upright JPEGs, without the place and camera data the original may hold. */
export type Photo = { image: Blob; thumb: Blob };

const IMAGE = { side: 1280, bytes: 1_500_000 };
const THUMB = { side: 320, bytes: 100_000 };
/** Large enough for small barcodes, small enough for the memory of an old phone. */
const PICTURE_SIDE = 2560;

const NOT_READABLE = 'This photo cannot be opened here. Choose a JPEG or PNG photo, or take one with the camera.';
const NOT_KEPT = 'This device could not prepare the photo. Close other apps, then try again.';

function draw(source: CanvasImageSource, width: number, height: number, longest: number): HTMLCanvasElement {
  const scale = Math.min(1, longest / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error(NOT_KEPT);
  context.fillStyle = '#fff'; // a JPEG has no see-through parts
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** The picture a video shows now. Null until it has one. */
export function frameOf(video: HTMLVideoElement, longest = PICTURE_SIDE) {
  return video.videoWidth ? draw(video, video.videoWidth, video.videoHeight, longest) : null;
}

/** An image file, turned the right way up. Throws an error with a message to show when this browser cannot open it. */
export async function pictureOf(file: Blob): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error(NOT_READABLE); });
    if (!img.naturalWidth) throw new Error(NOT_READABLE);
    return draw(img, img.naturalWidth, img.naturalHeight, PICTURE_SIDE);
  } finally { URL.revokeObjectURL(url); }
}

/** For lib/barcode.ts. */
export const pixelsOf = (picture: HTMLCanvasElement) => picture.getContext('2d')!.getImageData(0, 0, picture.width, picture.height);

async function jpeg(picture: HTMLCanvasElement, { side, bytes }: typeof IMAGE): Promise<Blob> {
  const canvas = draw(picture, picture.width, picture.height, side);
  for (const quality of [0.85, 0.7, 0.5, 0.3]) {
    const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/jpeg', quality); });
    if (blob && blob.size <= bytes) return blob;
  }
  throw new Error(NOT_KEPT);
}

export async function photoOf(picture: HTMLCanvasElement): Promise<Photo> {
  return { image: await jpeg(picture, IMAGE), thumb: await jpeg(picture, THUMB) };
}

/** A box to recognize, ready to send. It is kept nowhere. */
export const scanPhoto = async (picture: HTMLCanvasElement) => toBase64(await jpeg(picture, IMAGE));

/** As the server takes it: base64 without the `data:` part. */
export const toBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve((reader.result as string).split(',')[1]);
  reader.onerror = () => reject(new Error(NOT_KEPT));
  reader.readAsDataURL(blob);
});
