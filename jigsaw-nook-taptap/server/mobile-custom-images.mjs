import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CUSTOM_ID_PATTERN = /^custom-[a-f0-9]{32}$/;
const ROOM_ID_PATTERN = /^[a-f0-9]{32}$/;
const REQUEST_ID_PATTERN = /^[a-f0-9]{32}$/;
const SIG_PATTERN = /^[a-f0-9]{64}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/=\s]+$/;

export const CUSTOM_IMAGE_UNBOUND_TTL_MS = 30 * 60 * 1000;
export const CUSTOM_IMAGE_COMPLETED_KEEP_MS = 30 * 86400000;
export const CUSTOM_IMAGE_URL_WINDOW_MS = 6 * 3600000;
export const CUSTOM_IMAGE_OWNER_CAP = 20;
export const CUSTOM_IMAGE_HOURLY_LIMIT = 20;

const fail = (status, code, message, extra = {}) => {
  throw Object.assign(new Error(message), { status, code, ...extra });
};

function decodeBase64(raw, maxBytes, label) {
  if (typeof raw !== 'string' || !raw.length) fail(400, 'INVALID_IMAGE_DATA', `${label}内容为空，请重新选择图片`);
  const stripped = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
  const maxEncoded = Math.ceil((maxBytes * 4) / 3) + 64;
  if (stripped.length > maxEncoded) fail(413, 'IMAGE_TOO_LARGE', `${label}体积超过限制，请重新选择小一些的图片`);
  if (!BASE64_PATTERN.test(stripped)) fail(400, 'INVALID_IMAGE_DATA', `${label}编码无效，请重新选择图片`);
  const bytes = Buffer.from(stripped, 'base64');
  if (!bytes.length || bytes.length > maxBytes) fail(413, 'IMAGE_TOO_LARGE', `${label}体积超过限制，请重新选择小一些的图片`);
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

const extOf = contentType => (contentType === 'image/jpeg' ? 'jpg' : 'webp');

export function createMobileCustomImages({
  db,
  engine,
  enabled = true,
  imageDir = null,
  secret = null,
  moderation = null,
  now: clock = Date.now,
} = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_custom_image_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mobile_custom_images(
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      room_id TEXT,
      request_id TEXT,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      content_type TEXT NOT NULL,
      thumb_content_type TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      thumb_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      moderation_status TEXT NOT NULL,
      moderation_provider TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      bound_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS mobile_custom_images_owner ON mobile_custom_images(owner, created_at DESC);
    CREATE INDEX IF NOT EXISTS mobile_custom_images_room ON mobile_custom_images(room_id);
    CREATE UNIQUE INDEX IF NOT EXISTS mobile_custom_images_owner_req ON mobile_custom_images(owner, request_id) WHERE request_id IS NOT NULL;
  `);

  const resolveSigningSecret = () => {
    const configured = typeof secret === 'string' && secret.trim().length >= 16 ? secret.trim() : null;
    if (configured) return configured;
    const row = db.prepare("SELECT value FROM mobile_custom_image_meta WHERE key='signing_secret'").get();
    if (row?.value) return row.value;
    const generated = randomBytes(32).toString('hex');
    db.prepare("INSERT OR IGNORE INTO mobile_custom_image_meta VALUES('signing_secret',?)").run(generated);
    return db.prepare("SELECT value FROM mobile_custom_image_meta WHERE key='signing_secret'").get().value;
  };
  const signingSecret = resolveSigningSecret();

  const resolvedDir = imageDir ? resolve(imageDir) : null;
  if (resolvedDir) mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  const memoryStore = resolvedDir ? null : new Map();
  const uploadRates = new Map();

  // Plan A default: notice-only on client + pluggable server moderation hook ready for cloud provider integration.
  const moderator =
    typeof moderation === 'function'
      ? moderation
      : async () => ({ status: 'approved', provider: 'notice-only' });

  const filePath = (id, contentType, preview = false) => {
    if (!CUSTOM_ID_PATTERN.test(id)) throw Error('Invalid custom image id');
    return resolve(resolvedDir, `${id}${preview ? '.thumb' : ''}.${extOf(contentType)}`);
  };

  const writeFiles = (id, main, thumb) => {
    if (memoryStore) {
      memoryStore.set(id, { main: Buffer.from(main.bytes), thumb: Buffer.from(thumb.bytes) });
      return;
    }
    const writeAtomic = (target, bytes) => {
      const tmp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
      writeFileSync(tmp, bytes, { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, target);
    };
    writeAtomic(filePath(id, main.contentType, false), main.bytes);
    writeAtomic(filePath(id, thumb.contentType, true), thumb.bytes);
  };

  const readFileBytes = (row, preview) => {
    if (memoryStore) {
      const hit = memoryStore.get(row.id);
      return hit ? (preview ? hit.thumb : hit.main) : null;
    }
    const target = filePath(row.id, preview ? row.thumb_content_type : row.content_type, preview);
    if (!existsSync(target)) return null;
    return readFileSync(target);
  };

  const removeFiles = row => {
    if (memoryStore) {
      memoryStore.delete(row.id);
      return;
    }
    for (const target of [
      filePath(row.id, row.content_type, false),
      filePath(row.id, row.thumb_content_type, true),
    ]) {
      try {
        unlinkSync(target);
      } catch (error) {
        if (error?.code !== 'ENOENT') console.warn('custom image delete failed:', error.message);
      }
    }
  };

  const sign = (imageId, roomId, preview, expSec) =>
    createHmac('sha256', signingSecret)
      .update(`v1:${imageId}:${roomId}:${preview ? '1' : '0'}:${expSec}`)
      .digest('hex');

  const signedUrls = (imageId, roomId, now = clock()) => {
    const expMs = Math.ceil((now + CUSTOM_IMAGE_URL_WINDOW_MS) / CUSTOM_IMAGE_URL_WINDOW_MS) * CUSTOM_IMAGE_URL_WINDOW_MS;
    const expSec = Math.floor(expMs / 1000);
    const sigMain = sign(imageId, roomId, false, expSec);
    const sigThumb = sign(imageId, roomId, true, expSec);
    return {
      src: `/api/mobile/custom-images/${imageId}?room=${roomId}&exp=${expSec}&sig=${sigMain}`,
      thumbSrc: `/api/mobile/custom-images/${imageId}?room=${roomId}&preview=1&exp=${expSec}&sig=${sigThumb}`,
    };
  };

  const checkRateLimit = (owner, now) => {
    const cutoff = now - 3600000;
    if (uploadRates.size > 5000) {
      for (const [k, times] of uploadRates) {
        const recent = times.filter(t => t > cutoff);
        if (recent.length) uploadRates.set(k, recent);
        else uploadRates.delete(k);
      }
    }
    const recent = (uploadRates.get(owner) ?? []).filter(t => t > cutoff);
    if (recent.length >= CUSTOM_IMAGE_HOURLY_LIMIT) {
      fail(429, 'CUSTOM_UPLOAD_RATE_LIMIT', '上传图片过于频繁，请稍后再试');
    }
    recent.push(now);
    uploadRates.set(owner, recent);
  };

  async function upload({ owner, input, now = clock() }) {
    if (!enabled) fail(503, 'CUSTOM_UPLOAD_DISABLED', '自定义传图功能暂未开放');
    if (typeof owner !== 'string' || !/^[a-f0-9]{64}$/.test(owner)) fail(401, 'IDENTITY_REQUIRED', '连接身份无效');
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'INVALID_JSON', '上传数据格式无效');
    const requestId = typeof input.requestId === 'string' && REQUEST_ID_PATTERN.test(input.requestId) ? input.requestId : null;
    if (!requestId) fail(400, 'REQUEST_ID_REQUIRED', '缺少有效请求编号，请重试');

    const existing = db
      .prepare('SELECT id, width, height, content_type, bytes, created_at, moderation_status, moderation_provider FROM mobile_custom_images WHERE owner=? AND request_id=?')
      .get(owner, requestId);
    if (existing) {
      return {
        image: {
          id: existing.id,
          width: existing.width,
          height: existing.height,
          contentType: existing.content_type,
          bytes: existing.bytes,
          supportedPieces: engine.supportedCustomPieceCounts(existing.width, existing.height),
          createdAt: existing.created_at,
        },
        moderation: {
          status: existing.moderation_status,
          provider: existing.moderation_provider,
        },
      };
    }

    const rawMain = decodeBase64(input.imageBase64, engine.CUSTOM_UPLOAD_MAX_BYTES, '图片');
    const rawThumb = decodeBase64(input.thumbBase64, engine.CUSTOM_UPLOAD_THUMB_MAX_BYTES, '缩略图');

    let cleanedMain;
    let cleanedThumb;
    try {
      cleanedMain = engine.cleanCustomImageBytes(rawMain, engine.CUSTOM_UPLOAD_MAX_BYTES, engine.CUSTOM_UPLOAD_MAX_SIDE);
    } catch (error) {
      fail(400, 'INVALID_IMAGE_FORMAT', error instanceof Error ? error.message : '图片格式无效，请重新选择 JPG、PNG 或 WebP 图片');
    }
    try {
      cleanedThumb = engine.cleanCustomImageBytes(rawThumb, engine.CUSTOM_UPLOAD_THUMB_MAX_BYTES, 640);
    } catch {
      fail(400, 'INVALID_THUMB_FORMAT', '图片预览生成无效，请重新选择图片');
    }

    const dimCheck = engine.validateCustomImageDimensions(cleanedMain.width, cleanedMain.height);
    if (!dimCheck.ok) fail(400, dimCheck.code, dimCheck.message);
    const supportedPieces = engine.supportedCustomPieceCounts(cleanedMain.width, cleanedMain.height);
    if (!supportedPieces.length) fail(400, 'UNSUPPORTED_RESOLUTION', '图片清晰度暂不支持制作拼图，请换一张更清晰的图片');

    const activeCount = db
      .prepare('SELECT COUNT(*) n FROM mobile_custom_images WHERE owner=?')
      .get(owner).n;
    if (activeCount >= CUSTOM_IMAGE_OWNER_CAP) {
      prune(now);
      const afterPrune = db.prepare('SELECT COUNT(*) n FROM mobile_custom_images WHERE owner=?').get(owner).n;
      if (afterPrune >= CUSTOM_IMAGE_OWNER_CAP) {
        fail(409, 'CUSTOM_UPLOAD_QUOTA', '自定义图片保存数量已达上限，请先完成或清理旧的自建房间');
      }
    }

    checkRateLimit(owner, now);

    const sha256 = createHash('sha256').update(cleanedMain.bytes).digest('hex');
    let modResult;
    try {
      modResult = await moderator({
        owner,
        bytes: cleanedMain.bytes,
        contentType: cleanedMain.contentType,
        width: cleanedMain.width,
        height: cleanedMain.height,
        sha256,
      });
    } catch (error) {
      if (error?.status) throw error;
      fail(503, 'CONTENT_MODERATION_UNAVAILABLE', '图片安全检测暂时不可用，请稍后再试');
    }
    if (!modResult || modResult.status === 'rejected') {
      fail(422, 'CONTENT_MODERATION_REJECTED', modResult?.reason || '图片未通过内容安全检测，请换一张合规图片');
    }
    if (modResult.status !== 'approved') {
      fail(503, 'CONTENT_MODERATION_UNAVAILABLE', '图片安全检测暂时不可用，请稍后再试');
    }

    const id = 'custom-' + randomBytes(16).toString('hex');
    const provider = String(modResult.provider || 'notice-only').slice(0, 64);

    writeFiles(id, cleanedMain, cleanedThumb);
    try {
      db.prepare(
        `INSERT INTO mobile_custom_images(
          id, owner, room_id, request_id, width, height, content_type, thumb_content_type,
          bytes, thumb_bytes, sha256, moderation_status, moderation_provider, created_at, bound_at
        ) VALUES(?,?,NULL,?,?,?,?,?,?,?,?,?,?,?,NULL)`,
      ).run(
        id,
        owner,
        requestId,
        cleanedMain.width,
        cleanedMain.height,
        cleanedMain.contentType,
        cleanedThumb.contentType,
        cleanedMain.bytes.length,
        cleanedThumb.bytes.length,
        sha256,
        'approved',
        provider,
        now,
      );
    } catch (error) {
      removeFiles({ id, content_type: cleanedMain.contentType, thumb_content_type: cleanedThumb.contentType });
      // Handle concurrent duplicate requestId race gracefully.
      const raced = db
        .prepare('SELECT id, width, height, content_type, bytes, created_at, moderation_status, moderation_provider FROM mobile_custom_images WHERE owner=? AND request_id=?')
        .get(owner, requestId);
      if (raced) {
        return {
          image: {
            id: raced.id,
            width: raced.width,
            height: raced.height,
            contentType: raced.content_type,
            bytes: raced.bytes,
            supportedPieces: engine.supportedCustomPieceCounts(raced.width, raced.height),
            createdAt: raced.created_at,
          },
          moderation: { status: raced.moderation_status, provider: raced.moderation_provider },
        };
      }
      throw error;
    }

    return {
      image: {
        id,
        width: cleanedMain.width,
        height: cleanedMain.height,
        contentType: cleanedMain.contentType,
        bytes: cleanedMain.bytes.length,
        supportedPieces,
        createdAt: now,
      },
      moderation: { status: 'approved', provider },
    };
  }

  function findForOwner(imageId, owner) {
    if (!CUSTOM_ID_PATTERN.test(imageId)) return null;
    return db
      .prepare('SELECT id, owner, room_id, width, height, moderation_status FROM mobile_custom_images WHERE id=? AND owner=?')
      .get(imageId, owner);
  }

  function bindToRoom(imageId, owner, roomId, now) {
    if (!CUSTOM_ID_PATTERN.test(imageId)) fail(400, 'INVALID_CUSTOM_IMAGE', '请选择有效的自定义图片');
    const row = findForOwner(imageId, owner);
    if (!row) fail(404, 'CUSTOM_IMAGE_NOT_FOUND', '自定义图片不存在或已过期，请重新选择');
    if (row.moderation_status !== 'approved') fail(403, 'CONTENT_MODERATION_REJECTED', '图片未通过内容安全检测');
    if (row.room_id && row.room_id !== roomId) fail(409, 'CUSTOM_IMAGE_ALREADY_USED', '这张上传图片已创建过房间，请重新选择图片');
    db.prepare('UPDATE mobile_custom_images SET room_id=?, bound_at=? WHERE id=? AND owner=? AND room_id IS NULL').run(roomId, now, imageId, owner);
    return { id: row.id, title: '自定义拼图', width: row.width, height: row.height };
  }

  function hasImage(imageId, roomId) {
    if (!CUSTOM_ID_PATTERN.test(imageId) || !ROOM_ID_PATTERN.test(roomId)) return false;
    return Boolean(
      db
        .prepare("SELECT 1 FROM mobile_custom_images WHERE id=? AND room_id=? AND moderation_status='approved'")
        .get(imageId, roomId),
    );
  }

  function decorateRoomView(room, now) {
    const custom = room.customImage;
    if (!custom || !CUSTOM_ID_PATTERN.test(custom.id)) return null;
    if (!hasImage(custom.id, room.id)) return null;
    const urls = signedUrls(custom.id, room.id, now);
    return {
      customImage: { ...custom, h5Src: urls.src, h5ThumbSrc: urls.thumbSrc },
      photo: {
        id: custom.id,
        title: room.title || custom.title || '自定义拼图',
        category: '自定义',
        width: custom.width,
        height: custom.height,
        src: urls.src,
        thumbSrc: urls.thumbSrc,
      },
    };
  }

  function readSigned({ id, roomId, preview = false, exp, sig, now = clock() }) {
    if (!CUSTOM_ID_PATTERN.test(id || '') || !ROOM_ID_PATTERN.test(roomId || '') || !SIG_PATTERN.test(sig || '')) {
      return { status: 403, error: '图片访问凭证无效' };
    }
    const expSec = Number(exp);
    if (!Number.isSafeInteger(expSec) || expSec <= 0 || expSec * 1000 <= now) {
      return { status: 403, error: '图片访问凭证已过期，请刷新房间' };
    }
    const expected = sign(id, roomId, Boolean(preview), expSec);
    if (!timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'))) {
      return { status: 403, error: '图片访问凭证无效' };
    }
    const row = db
      .prepare(
        "SELECT id, room_id, content_type, thumb_content_type FROM mobile_custom_images WHERE id=? AND room_id=? AND moderation_status='approved'",
      )
      .get(id, roomId);
    if (!row) return { status: 404, error: '图片不存在或已清理' };
    const roomRow = db
      .prepare("SELECT visibility, closed_at FROM mobile_rooms WHERE id=?")
      .get(roomId);
    if (!roomRow || roomRow.closed_at !== null || roomRow.visibility !== 'private') {
      return { status: 404, error: '房间不存在或已关闭' };
    }
    const bytes = readFileBytes(row, Boolean(preview));
    if (!bytes) return { status: 404, error: '图片文件不存在或已清理' };
    return {
      status: 200,
      contentType: preview ? row.thumb_content_type : row.content_type,
      bytes,
    };
  }

  function prune(now = clock()) {
    const rows = db
      .prepare(
        `SELECT i.id, i.room_id, i.content_type, i.thumb_content_type, i.created_at,
                r.id AS existing_room, r.closed_at, r.completed_at, r.data AS room_data
         FROM mobile_custom_images i
         LEFT JOIN mobile_rooms r ON r.id = i.room_id`,
      )
      .all();
    let removed = 0;
    for (const row of rows) {
      let stale = false;
      if (!row.room_id) {
        stale = row.created_at < now - CUSTOM_IMAGE_UNBOUND_TTL_MS;
      } else if (!row.existing_room || row.closed_at !== null) {
        stale = true;
      } else if (row.completed_at !== null) {
        stale = row.completed_at < now - CUSTOM_IMAGE_COMPLETED_KEEP_MS;
      } else if (row.room_data) {
        try {
          const parsed = JSON.parse(row.room_data);
          if (Number.isFinite(parsed.expiresAt) && parsed.expiresAt <= now) stale = true;
        } catch {
          stale = true;
        }
      }
      if (!stale) continue;
      removeFiles(row);
      db.prepare('DELETE FROM mobile_custom_images WHERE id=?').run(row.id);
      removed++;
    }
    return removed;
  }

  return {
    enabled,
    upload,
    findForOwner,
    bindToRoom,
    hasImage,
    decorateRoomView,
    readSigned,
    signedUrls,
    prune,
  };
}
