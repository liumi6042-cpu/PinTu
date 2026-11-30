import {
  CUSTOM_UPLOAD_MAX_BYTES,
  CUSTOM_UPLOAD_MAX_SIDE,
  CUSTOM_UPLOAD_RAW_MAX_BYTES,
  CUSTOM_UPLOAD_TARGET_BYTES,
  CUSTOM_UPLOAD_THUMB_MAX_BYTES,
  CUSTOM_UPLOAD_THUMB_TARGET_BYTES,
  customClaritySummary,
  supportedCustomPieceCounts,
  validateCustomImageDimensions,
  type CustomImageCount,
} from '../lib/custom-image-policy';
import type { PickedImageSource, Platform } from './ports';

export type PreparedCustomImage = {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  contentType: 'image/webp' | 'image/jpeg';
  bytes: number;
  imageBase64: string;
  thumbBase64: string;
  previewDataUrl: string;
  supportedPieces: CustomImageCount[];
  clarityLabel: string;
  /** Cleared whenever the player picks a different image; avoids duplicate uploads on retry. */
  uploadedId?: string;
};

const ALLOWED_RAW_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const BASE64_PREFIX = /^data:(image\/(?:webp|jpeg));base64,/;

function loadImageElement(platform: Pick<Platform, 'createImage'>, url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = platform.createImage();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error('读取图片超时，请重新选择'))), 15000);
    img.onload = () => finish(() => resolve(img));
    img.onerror = () => finish(() => reject(new Error('无法读取这张图片，请换一张 JPG、PNG 或 WebP 图片')));
    img.src = url;
  });
}

function encodedByteLength(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function encodeCanvasDataUrl(
  canvas: HTMLCanvasElement,
  mime: 'image/webp' | 'image/jpeg',
  quality: number,
): { dataUrl: string; base64: string; bytes: number; contentType: 'image/webp' | 'image/jpeg' } | null {
  try {
    const dataUrl = canvas.toDataURL(mime, quality);
    const match = BASE64_PREFIX.exec(dataUrl);
    if (!match || match[1] !== mime) return null;
    const base64 = dataUrl.slice(match[0].length);
    if (!base64.length) return null;
    return { dataUrl, base64, bytes: encodedByteLength(base64), contentType: mime };
  } catch {
    return null;
  }
}

function encodeWithinBudget(
  canvas: HTMLCanvasElement,
  targetBytes: number,
  maxBytes: number,
  preferredMime?: 'image/webp' | 'image/jpeg',
) {
  const candidates: Array<{ mime: 'image/webp' | 'image/jpeg'; qualities: number[] }> =
    preferredMime === 'image/jpeg'
      ? [{ mime: 'image/jpeg', qualities: [0.88, 0.8, 0.72, 0.62, 0.52] }]
      : [
          { mime: 'image/webp', qualities: [0.9, 0.84, 0.76, 0.68, 0.58] },
          { mime: 'image/jpeg', qualities: [0.88, 0.8, 0.72, 0.62, 0.52] },
        ];

  let smallest: { dataUrl: string; base64: string; bytes: number; contentType: 'image/webp' | 'image/jpeg' } | null = null;
  for (const { mime, qualities } of candidates) {
    let formatSupported = false;
    for (const q of qualities) {
      const encoded = encodeCanvasDataUrl(canvas, mime, q);
      if (!encoded) break;
      formatSupported = true;
      if (!smallest || encoded.bytes < smallest.bytes) smallest = encoded;
      if (encoded.bytes <= targetBytes) return encoded;
    }
    if (formatSupported) break;
  }
  if (smallest && smallest.bytes <= maxBytes) return smallest;
  throw new Error('图片细节过多，压缩后仍偏大，请换一张小一些的图片');
}

export async function preparePickedCustomImage(
  platform: Pick<Platform, 'createImage' | 'createCanvas'>,
  picked: PickedImageSource,
): Promise<PreparedCustomImage> {
  if (picked.mimeType && !ALLOWED_RAW_MIME.has(picked.mimeType.toLowerCase())) {
    picked.dispose?.();
    throw new Error('仅支持 JPG、PNG 或 WebP 静态图片');
  }
  if (typeof picked.size === 'number' && picked.size > CUSTOM_UPLOAD_RAW_MAX_BYTES) {
    picked.dispose?.();
    throw new Error('原图不能超过 15 MB，请选择小一些的图片');
  }

  const mainCanvas = platform.createCanvas();
  const thumbCanvas = platform.createCanvas();
  try {
    const img = await loadImageElement(platform, picked.url);
    const sourceWidth = Math.round(Number(img.naturalWidth || img.width || 0));
    const sourceHeight = Math.round(Number(img.naturalHeight || img.height || 0));

    const sourceCheck = validateCustomImageDimensions(sourceWidth, sourceHeight, { allowOversized: true });
    if (!sourceCheck.ok) throw new Error(sourceCheck.message);

    const scale = Math.min(1, CUSTOM_UPLOAD_MAX_SIDE / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));

    const scaledCheck = validateCustomImageDimensions(width, height);
    if (!scaledCheck.ok) throw new Error(scaledCheck.message);

    const supportedPieces = supportedCustomPieceCounts(width, height);
    if (!supportedPieces.length) {
      throw new Error('图片清晰度暂不支持制作拼图，请换一张更清晰的图片');
    }

    mainCanvas.width = width;
    mainCanvas.height = height;
    const mainCtx = mainCanvas.getContext('2d');
    if (!mainCtx) throw new Error('当前设备暂时无法处理这张图片');
    // Paint opaque paper background so transparent PNGs become solid puzzle tiles and EXIF metadata is stripped.
    mainCtx.fillStyle = '#f6f0e3';
    mainCtx.fillRect(0, 0, width, height);
    mainCtx.drawImage(img, 0, 0, width, height);

    const mainEncoded = encodeWithinBudget(mainCanvas, CUSTOM_UPLOAD_TARGET_BYTES, CUSTOM_UPLOAD_MAX_BYTES);

    const thumbScale = Math.min(1, 480 / Math.max(width, height));
    const thumbW = Math.max(1, Math.round(width * thumbScale));
    const thumbH = Math.max(1, Math.round(height * thumbScale));
    thumbCanvas.width = thumbW;
    thumbCanvas.height = thumbH;
    const thumbCtx = thumbCanvas.getContext('2d');
    if (!thumbCtx) throw new Error('当前设备暂时无法生成预览图');
    thumbCtx.fillStyle = '#f6f0e3';
    thumbCtx.fillRect(0, 0, thumbW, thumbH);
    thumbCtx.drawImage(mainCanvas, 0, 0, thumbW, thumbH);

    const thumbEncoded = encodeWithinBudget(
      thumbCanvas,
      CUSTOM_UPLOAD_THUMB_TARGET_BYTES,
      CUSTOM_UPLOAD_THUMB_MAX_BYTES,
      mainEncoded.contentType,
    );

    return {
      width,
      height,
      sourceWidth,
      sourceHeight,
      contentType: mainEncoded.contentType,
      bytes: mainEncoded.bytes,
      imageBase64: mainEncoded.base64,
      thumbBase64: thumbEncoded.base64,
      previewDataUrl: thumbEncoded.dataUrl,
      supportedPieces,
      clarityLabel: customClaritySummary(width, height, supportedPieces),
    };
  } finally {
    try {
      picked.dispose?.();
    } catch {}
    mainCanvas.width = 0;
    mainCanvas.height = 0;
    thumbCanvas.width = 0;
    thumbCanvas.height = 0;
  }
}
