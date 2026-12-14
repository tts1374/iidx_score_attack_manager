import jsQR from 'jsqr';
import { AppError } from '@iidx/shared';

export interface EncodedImageResult {
  bytes: Uint8Array;
  width: number;
  height: number;
  blob: Blob;
}

export interface EncodedWebpImageResult extends EncodedImageResult {
  mimeType: 'image/webp' | 'image/jpeg';
}

export async function reencodeImageToWebp(
  file: File | Blob,
  { maxLongEdge = 1080, quality = 0.82, jpegFallbackQuality = 0.85 }: {
    maxLongEdge?: number;
    quality?: number;
    jpegFallbackQuality?: number;
  } = {},
): Promise<EncodedWebpImageResult> {
  if (!Number.isFinite(maxLongEdge) || maxLongEdge < 1 ||
      ![quality, jpegFallbackQuality].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) {
    throw new RangeError('Invalid image encoding options.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, Math.floor(maxLongEdge) / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new AppError('IMAGE_CANVAS_CONTEXT_UNAVAILABLE', { message: 'canvas 2d context unavailable' });
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const encode = (type: string, value: number) => new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, type, value);
    });
    let blob = await encode('image/webp', quality);
    let mimeType: EncodedWebpImageResult['mimeType'] = 'image/webp';
    if (!blob || blob.type !== mimeType) {
      blob = await encode('image/jpeg', jpegFallbackQuality);
      mimeType = 'image/jpeg';
    }
    if (!blob || blob.type !== mimeType) {
      throw new AppError('IMAGE_JPEG_ENCODE_FAILED', { message: 'image encode failed' });
    }
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height, blob, mimeType };
  } finally {
    bitmap.close();
  }
}

export function toSafeArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return Uint8Array.from(bytes).buffer;
}

export async function reencodeImageToJpeg(file: File | Blob, quality = 0.92): Promise<EncodedImageResult> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new AppError('IMAGE_CANVAS_CONTEXT_UNAVAILABLE', {
      message: 'canvas 2d context unavailable',
    });
  }

  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (value) => {
        if (value) {
          resolve(value);
          return;
        }
        reject(
          new AppError('IMAGE_JPEG_ENCODE_FAILED', {
            message: 'jpeg encode failed',
          }),
        );
      },
      'image/jpeg',
      quality,
    );
  });

  const bytes = new Uint8Array(await blob.arrayBuffer());
  return {
    bytes,
    width: canvas.width,
    height: canvas.height,
    blob,
  };
}

export async function extractQrTextFromImage(file: File): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new AppError('IMAGE_CANVAS_CONTEXT_UNAVAILABLE', {
      message: 'canvas 2d context unavailable',
    });
  }

  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return extractQrTextFromImageData(imageData);
}

export function extractQrTextFromImageData(imageData: ImageData): string | null {
  const qr = jsQR(imageData.data, imageData.width, imageData.height);
  return qr?.data ?? null;
}

export async function loadImageBitmapFromBytes(bytes: Uint8Array): Promise<ImageBitmap> {
  const blob = new Blob([toSafeArrayBuffer(bytes)], { type: 'image/jpeg' });
  return createImageBitmap(blob);
}
