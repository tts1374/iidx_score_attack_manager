import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reencodeImageToWebp } from './image';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function setup(width: number, height: number, blobs: (Blob | null)[]) {
  const bitmap = { width, height, close: vi.fn() };
  vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
  const draw = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw } as unknown as CanvasRenderingContext2D);
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => callback(blobs.shift() ?? null));
  return { bitmap, draw, encode };
}

const blob = (type: string) => new NodeBlob(['encoded'], { type }) as unknown as Blob;

describe('WebP encoding', () => {
  it.each([[2160, 1080, 1440, 720], [100, 200, 100, 200], [1080, 600, 1080, 600], [900, 2700, 480, 1440]])(
    'scales %i x %i without upscaling', async (w, h, width, height) => {
      const f = setup(w, h, [blob('image/webp')]);
      const result = await reencodeImageToWebp(new Blob());
      expect(result).toMatchObject({ width, height, mimeType: 'image/webp' });
      expect([...result.bytes]).toEqual([...new TextEncoder().encode('encoded')]);
      expect(f.draw).toHaveBeenCalledWith(f.bitmap, 0, 0, width, height);
      expect(f.encode).toHaveBeenCalledWith(expect.any(Function), 'image/webp', 0.85);
      expect(f.bitmap.close).toHaveBeenCalledTimes(1);
    },
  );

  it.each([null, blob('image/png')])('falls back for unsupported WebP (%s)', async (unsupported) => {
    const f = setup(2000, 1000, [unsupported, blob('image/jpeg')]);
    const result = await reencodeImageToWebp(new Blob(), { maxLongEdge: 800, quality: 0.7, jpegFallbackQuality: 0.8 });
    expect(result).toMatchObject({ width: 800, height: 400, mimeType: 'image/jpeg' });
    expect(f.encode.mock.calls.map((c) => c.slice(1))).toEqual([['image/webp', 0.7], ['image/jpeg', 0.8]]);
    expect(f.bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('releases the bitmap on encoding failure', async () => {
    const f = setup(10, 10, [null, null]);
    await expect(reencodeImageToWebp(new Blob())).rejects.toThrow();
    expect(f.bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('releases the bitmap when no canvas context is available', async () => {
    const f = setup(10, 10, []);
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    await expect(reencodeImageToWebp(new Blob())).rejects.toThrow();
    expect(f.bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('releases the bitmap on drawing failure', async () => {
    const f = setup(10, 10, []);
    f.draw.mockImplementation(() => { throw new Error('draw failed'); });
    await expect(reencodeImageToWebp(new Blob())).rejects.toThrow('draw failed');
    expect(f.bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid options before reading the image', async () => {
    const f = setup(10, 10, []);
    await expect(reencodeImageToWebp(new Blob(), { maxLongEdge: 0 })).rejects.toThrow(RangeError);
    expect(f.bitmap.close).not.toHaveBeenCalled();
  });
});
