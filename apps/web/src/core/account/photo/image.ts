/**
 * The photo is cut to a square and scaled in the browser before it is uploaded. The preview and the
 * upload are the same drawing, so what is seen is what is sent.
 */

export const PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
/** Side of the uploaded square; a smaller image is never enlarged. */
const SIDE = 512;

/** Zoom from 1 (the whole short side) and where the square is, from -1 to 1 on each axis. */
export type Crop = { zoom: number; x: number; y: number };
export const WHOLE: Crop = { zoom: 1, x: 0, y: 0 };

const limit = (value: number) => Math.min(1, Math.max(-1, value));

/** Decodes the file with the orientation the camera recorded. Rejects what is not a photo. */
export async function openImage(file: File): Promise<ImageBitmap> {
  if (!PHOTO_TYPES.includes(file.type)) throw new Error('not a photo');
  return createImageBitmap(file, { imageOrientation: 'from-image' });
}

const sideOf = (image: ImageBitmap, crop: Crop) => Math.min(image.width, image.height) / crop.zoom;

export function draw(canvas: HTMLCanvasElement, image: ImageBitmap, crop: Crop): void {
  const context = canvas.getContext('2d');
  if (!context) return;
  const side = sideOf(image, crop);
  // A transparent image would come out black in a JPEG.
  context.fillStyle = 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(
    image,
    ((image.width - side) / 2) * (1 + crop.x),
    ((image.height - side) / 2) * (1 + crop.y),
    side,
    side,
    0,
    0,
    canvas.width,
    canvas.height,
  );
}

/** The crop after moving the picture `dx`, `dy` pixels of a preview `shown` pixels wide. */
export function moved(image: ImageBitmap, crop: Crop, dx: number, dy: number, shown: number): Crop {
  const side = sideOf(image, crop);
  const along = (at: number, pixels: number, length: number) => {
    const room = (length - side) / 2;
    return room > 0 ? limit(at - (pixels * side) / shown / room) : 0;
  };
  return { ...crop, x: along(crop.x, dx, image.width), y: along(crop.y, dy, image.height) };
}

export function photoFile(image: ImageBitmap, crop: Crop): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.min(SIDE, Math.round(sideOf(image, crop)));
  draw(canvas, image, crop);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no image'))), 'image/jpeg', 0.9),
  );
}
