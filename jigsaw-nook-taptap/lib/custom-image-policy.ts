import { gridForDimensions } from './piece-policy';
import { cleanUserWebP } from './user-image-format';

export const CUSTOM_UPLOAD_ID = '__custom_upload__';
export const CUSTOM_UPLOAD_RAW_MAX_BYTES = 15 * 1024 * 1024;
export const CUSTOM_UPLOAD_TARGET_BYTES = 1024 * 1024;
export const CUSTOM_UPLOAD_MAX_BYTES = 1536 * 1024;
export const CUSTOM_UPLOAD_THUMB_TARGET_BYTES = 96 * 1024;
export const CUSTOM_UPLOAD_THUMB_MAX_BYTES = 128 * 1024;
export const CUSTOM_UPLOAD_MIN_SIDE = 480;
export const CUSTOM_UPLOAD_MAX_SIDE = 2048;
export const CUSTOM_UPLOAD_MAX_ASPECT = 3;
export const CUSTOM_UPLOAD_MAX_PIXELS = 40_000_000;
export const CUSTOM_IMAGE_COUNTS = [48, 108, 300, 500] as const;

export type CustomImageCount = (typeof CUSTOM_IMAGE_COUNTS)[number];

export function validateCustomImageDimensions(
  width: number,
  height: number,
  { allowOversized = false }: { allowOversized?: boolean } = {},
): { ok: true } | { ok: false; code: string; message: string } {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    return { ok: false, code: 'INVALID_IMAGE_DIMENSIONS', message: '无法读取图片尺寸，请换一张 JPG、PNG 或 WebP 图片' };
  }
  const minSide = Math.min(width, height);
  const maxSide = Math.max(width, height);
  if (minSide < CUSTOM_UPLOAD_MIN_SIDE) {
    return {
      ok: false,
      code: 'IMAGE_TOO_SMALL',
      message: `图片清晰度偏低（短边需至少 ${CUSTOM_UPLOAD_MIN_SIDE} 像素），请换一张更清晰的图片`,
    };
  }
  if (!allowOversized && maxSide > CUSTOM_UPLOAD_MAX_SIDE) {
    return {
      ok: false,
      code: 'IMAGE_TOO_LARGE',
      message: `图片尺寸过大（长边不能超过 ${CUSTOM_UPLOAD_MAX_SIDE} 像素），请重新选择`,
    };
  }
  if (width * height > CUSTOM_UPLOAD_MAX_PIXELS) {
    return { ok: false, code: 'IMAGE_TOO_MANY_PIXELS', message: '图片像素过高，请换一张小一些的图片' };
  }
  if (maxSide / minSide > CUSTOM_UPLOAD_MAX_ASPECT) {
    return {
      ok: false,
      code: 'IMAGE_ASPECT_UNSUPPORTED',
      message: '图片比例过于狭长（长宽比需在 1:3 到 3:1 之间），暂不适合制作拼图',
    };
  }
  return { ok: true };
}

export function customImageClarityEligible(width: number, height: number, count: number): boolean {
  const check = validateCustomImageDimensions(width, height);
  if (!check.ok) return false;
  const minSide = Math.min(width, height);
  const maxSide = Math.max(width, height);
  if (count === 48 || count === 108) return minSide >= CUSTOM_UPLOAD_MIN_SIDE;
  if (count === 300) return minSide >= 720;
  if (count === 500) return minSide >= 1000 && maxSide >= 1400;
  return false;
}

export function customGridForDimensions(width: number, height: number, count: number) {
  if (!customImageClarityEligible(width, height, count)) return null;
  const fitted = gridForDimensions(width, height, count);
  if (fitted && fitted.count >= 48 && fitted.count <= 500) return fitted;
  const ratio = width / height;
  const floor = count <= 108 ? 20 : 30;
  const span = Math.ceil(Math.sqrt(count * Math.max(ratio, 1 / ratio))) * 2 + 4;
  let best: { cols: number; rows: number; count: number; pixels: number; exact: boolean; score: number } | null = null;
  for (let rows = 2; rows <= span; rows++) {
    for (let cols = 2; cols <= span; cols++) {
      const total = cols * rows;
      const pixels = Math.min(Math.floor(width / cols), Math.floor(height / rows));
      if (total < 48 || total > 500 || Math.abs(total - count) > count * 0.15 || pixels < floor) continue;
      const target = cols / rows;
      const retained = ratio > target ? target / ratio : ratio / target;
      const tightness = pixels < floor * 1.15 ? (floor * 1.15 - pixels) / (floor * 1.15) : 0;
      const score = Math.abs(total - count) / count + (1 - retained) * 2.6 + tightness * 0.5;
      if (!best || score < best.score - 1e-9) {
        best = { cols, rows, count: total, pixels, exact: total === count, score };
      }
    }
  }
  if (!best) return null;
  const { score: _score, ...grid } = best;
  return grid;
}

export function supportedCustomPieceCounts(width: number, height: number): CustomImageCount[] {
  return CUSTOM_IMAGE_COUNTS.filter(count => customGridForDimensions(width, height, count) !== null);
}

export function customClaritySummary(width: number, height: number, supported = supportedCustomPieceCounts(width, height)): string {
  if (supported.includes(500)) return `${width} × ${height} · 清晰度充足`;
  if (supported.length) return `${width} × ${height} · 清晰度适合 ${supported.join('/')} 片`;
  return `${width} × ${height} · 清晰度偏低`;
}

/** Rebuild a baseline/progressive JPEG stripping all EXIF/GPS/XMP/IPTC/COM metadata segments. */
export function cleanUserJpeg(input: Uint8Array, maxBytes: number, maxSide = CUSTOM_UPLOAD_MAX_SIDE) {
  const bad = () => {
    throw new Error('图片格式无效，请重新选择 JPG、PNG 或 WebP 图片');
  };
  if (input.length < 32 || input.length > maxBytes) bad();
  if (input[0] !== 0xff || input[1] !== 0xd8) bad();

  const kept: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];
  let at = 2;
  let width = 0;
  let height = 0;
  let foundSof = false;
  let foundSos = false;
  let foundEoi = false;

  while (at < input.length) {
    if (input[at] !== 0xff) bad();
    while (at < input.length && input[at] === 0xff) at++;
    if (at >= input.length) bad();
    const marker = input[at++];
    if (marker === 0xd9) {
      kept.push(new Uint8Array([0xff, 0xd9]));
      foundEoi = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) bad();
    if (at + 2 > input.length) bad();
    const segLen = (input[at] << 8) | input[at + 1];
    if (segLen < 2 || at + segLen > input.length) bad();
    const segEnd = at + segLen;

    // SOF0 / SOF1 / SOF2 frame headers hold authoritative pixel dimensions.
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (foundSof || segLen < 8) bad();
      const precision = input[at + 2];
      height = (input[at + 3] << 8) | input[at + 4];
      width = (input[at + 5] << 8) | input[at + 6];
      const components = input[at + 7];
      if (precision !== 8 || (components !== 1 && components !== 3)) bad();
      foundSof = true;
      const chunk = new Uint8Array(2 + segLen);
      chunk[0] = 0xff;
      chunk[1] = marker;
      chunk.set(input.subarray(at, segEnd), 2);
      kept.push(chunk);
      at = segEnd;
      continue;
    }

    // Keep quantization, Huffman tables, and restart interval only; drop APP0..APP15 and COM (EXIF/GPS/XMP/comments).
    if (marker === 0xdb || marker === 0xc4 || marker === 0xdd) {
      const chunk = new Uint8Array(2 + segLen);
      chunk[0] = 0xff;
      chunk[1] = marker;
      chunk.set(input.subarray(at, segEnd), 2);
      kept.push(chunk);
      at = segEnd;
      continue;
    }

    // Strip all APPn (0xE0..0xEF) and COM (0xFE) segments so no EXIF, GPS, XMP, ICC or comments survive.
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      at = segEnd;
      continue;
    }

    // SOS starts entropy-coded image data until the next non-stuffed non-RST marker (next SOS/DHT/EOI).
    if (marker === 0xda) {
      if (!foundSof) bad();
      foundSos = true;
      let scan = segEnd;
      while (scan < input.length) {
        if (input[scan] !== 0xff) {
          scan++;
          continue;
        }
        let next = scan + 1;
        while (next < input.length && input[next] === 0xff) next++;
        if (next >= input.length) bad();
        const m = input[next];
        if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) {
          scan = next + 1;
          continue;
        }
        break;
      }
      if (scan >= input.length) bad();
      const chunk = new Uint8Array(2 + (scan - at));
      chunk[0] = 0xff;
      chunk[1] = 0xda;
      chunk.set(input.subarray(at, scan), 2);
      kept.push(chunk);
      at = scan;
      continue;
    }

    // Reject unsupported or unexpected JPEG markers.
    bad();
  }

  if (!foundSof || !foundSos || !foundEoi || width < 1 || height < 1 || width > maxSide || height > maxSide) bad();
  const totalLen = kept.reduce((sum, part) => sum + part.length, 0);
  if (totalLen > maxBytes) bad();
  const bytes = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of kept) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return { bytes, width, height, contentType: 'image/jpeg' as const };
}

/** Verify and strip metadata from either a clean WebP or clean JPEG upload. */
export function cleanCustomImageBytes(input: Uint8Array, maxBytes: number, maxSide = CUSTOM_UPLOAD_MAX_SIDE) {
  if (input.length >= 12 && input[0] === 0x52 && input[1] === 0x49 && input[2] === 0x46 && input[3] === 0x46) {
    const cleaned = cleanUserWebP(input, maxBytes, maxSide);
    return { ...cleaned, contentType: 'image/webp' as const };
  }
  if (input.length >= 4 && input[0] === 0xff && input[1] === 0xd8) {
    return cleanUserJpeg(input, maxBytes, maxSide);
  }
  throw new Error('图片格式无效，请重新选择 JPG、PNG 或 WebP 图片');
}
