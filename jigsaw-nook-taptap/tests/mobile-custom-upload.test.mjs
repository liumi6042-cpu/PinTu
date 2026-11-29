import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { createMobileService } from '../server/mobile-service.mjs';
import { createH5Gateway } from '../server/h5-gateway.mjs';
import * as engine from '../outputs/mobile/engine.mjs';

const rid = () => randomBytes(16).toString('hex');
const actor = name => createHash('sha256').update(name).digest('hex');

const built = await build({
  stdin: {
    contents: `
      export { GameApp } from "./mobile/app";
      export { CUSTOM_UPLOAD_ID } from "./lib/custom-image-policy";
      export { preparePickedCustomImage } from "./mobile/custom-image-picker";
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
});
const { GameApp, CUSTOM_UPLOAD_ID, preparePickedCustomImage } = await import(
  'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64')
);

/** Build a valid minimal lossy VP8 WebP image with exact width & height (plus optional EXIF chunk). */
function makeWebP(width, height, { withExif = false } = {}) {
  const vp8Payload = Buffer.alloc(16);
  // Frame tag (keyframe, version 0, show_frame 1)
  vp8Payload[0] = 0x10;
  vp8Payload[1] = 0x00;
  vp8Payload[2] = 0x00;
  // Start code 9d 01 2a
  vp8Payload[3] = 0x9d;
  vp8Payload[4] = 0x01;
  vp8Payload[5] = 0x2a;
  vp8Payload.writeUInt16LE(width & 0x3fff, 6);
  vp8Payload.writeUInt16LE(height & 0x3fff, 8);

  const chunks = [];
  const vp8Header = Buffer.alloc(8);
  vp8Header.write('VP8 ', 0, 'ascii');
  vp8Header.writeUInt32LE(vp8Payload.length, 4);
  chunks.push(vp8Header, vp8Payload);

  if (withExif) {
    const exifData = Buffer.from('Exif\0\0GPS_SECRET_COORDS_39.9N_116.4E', 'ascii');
    const pad = exifData.length % 2 ? Buffer.from([0]) : Buffer.alloc(0);
    const exifHeader = Buffer.alloc(8);
    exifHeader.write('EXIF', 0, 'ascii');
    exifHeader.writeUInt32LE(exifData.length, 4);
    chunks.push(exifHeader, exifData, pad);
  }

  const body = Buffer.concat(chunks);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write('WEBP', 8, 'ascii');
  return Buffer.concat([riff, body]);
}

/** Build a valid minimal baseline JPEG with exact width & height plus EXIF APP1 + COM secret metadata. */
function makeJpeg(width, height, { withExif = true } = {}) {
  const parts = [Buffer.from([0xff, 0xd8])];
  if (withExif) {
    const exifPayload = Buffer.from('Exif\0\0SECRET_GPS_LOCATION', 'ascii');
    const app1 = Buffer.alloc(4 + exifPayload.length);
    app1[0] = 0xff;
    app1[1] = 0xe1;
    app1.writeUInt16BE(2 + exifPayload.length, 2);
    exifPayload.copy(app1, 4);
    parts.push(app1);

    const comPayload = Buffer.from('CAMERA_SERIAL_12345', 'ascii');
    const com = Buffer.alloc(4 + comPayload.length);
    com[0] = 0xff;
    com[1] = 0xfe;
    com.writeUInt16BE(2 + comPayload.length, 2);
    comPayload.copy(com, 4);
    parts.push(com);
  }
  // Minimal DQT segment
  const dqt = Buffer.alloc(4 + 65);
  dqt[0] = 0xff;
  dqt[1] = 0xdb;
  dqt.writeUInt16BE(67, 2);
  dqt.fill(1, 5);
  parts.push(dqt);
  // SOF0 segment (8-bit, 3 components)
  const sof0 = Buffer.alloc(2 + 17);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(17, 2);
  sof0[4] = 8;
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 3;
  sof0[10] = 1;
  sof0[11] = 0x11;
  sof0[12] = 0;
  sof0[13] = 2;
  sof0[14] = 0x11;
  sof0[15] = 0;
  sof0[16] = 3;
  sof0[17] = 0x11;
  sof0[18] = 0;
  parts.push(sof0);
  // Minimal SOS + entropy payload + EOI
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x00, 0x03, 0x00, 0x00, 0x3f, 0x00, 0x12, 0x34, 0xff, 0xd9]);
  parts.push(sos);
  return Buffer.concat(parts);
}

function setupService(t, options = {}, { gatewayOwnsClose = false } = {}) {
  mkdirSync(resolve('work'), { recursive: true });
  const dir = mkdtempSync(resolve('work/custom-upload-'));
  const databasePath = resolve(dir, 'mobile.sqlite');
  let now = 1800000000000;
  const service = createMobileService({
    databasePath,
    now: () => now,
    randomInt: min => min,
    adEnabled: true,
    publicTestPolicy: { privateMessages: false, customNames: false },
    ...options,
  });
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA busy_timeout=5000');
  t.after(() => {
    db.close();
    if (!gatewayOwnsClose) service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = (owner, path, body, token, method) =>
    service.handle({
      identity: owner,
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      url: path,
      body: body === undefined ? undefined : { requestId: rid(), ...body },
      authorization: token ? 'Bearer ' + token : undefined,
      artworkSnapshot: true,
    });
  const upload = (owner, mainBuf, thumbBuf = makeWebP(320, 240), reqId = rid()) =>
    service.uploadCustomImage({
      identity: owner,
      body: {
        requestId: reqId,
        imageBase64: mainBuf.toString('base64'),
        thumbBase64: thumbBuf.toString('base64'),
      },
    });
  return {
    dir,
    db,
    service,
    call,
    upload,
    getNow: () => now,
    advance: ms => {
      now += ms;
    },
  };
}

test('cleanCustomImageBytes strips EXIF/GPS from WebP & JPEG and enforces clarity-to-piece-count limits', () => {
  const webp = makeWebP(1600, 1200, { withExif: true });
  const cleanWebp = engine.cleanCustomImageBytes(new Uint8Array(webp), engine.CUSTOM_UPLOAD_MAX_BYTES);
  assert.equal(cleanWebp.contentType, 'image/webp');
  assert.equal(cleanWebp.width, 1600);
  assert.equal(cleanWebp.height, 1200);
  assert.equal(Buffer.from(cleanWebp.bytes).includes('GPS_SECRET_COORDS'), false);

  const jpeg = makeJpeg(1280, 960, { withExif: true });
  const cleanJpeg = engine.cleanCustomImageBytes(new Uint8Array(jpeg), engine.CUSTOM_UPLOAD_MAX_BYTES);
  assert.equal(cleanJpeg.contentType, 'image/jpeg');
  assert.equal(cleanJpeg.width, 1280);
  assert.equal(cleanJpeg.height, 960);
  assert.equal(Buffer.from(cleanJpeg.bytes).includes('SECRET_GPS_LOCATION'), false);
  assert.equal(Buffer.from(cleanJpeg.bytes).includes('CAMERA_SERIAL_12345'), false);

  assert.deepEqual(engine.supportedCustomPieceCounts(600, 600), [48, 108]);
  assert.deepEqual(engine.supportedCustomPieceCounts(900, 800), [48, 108, 300]);
  assert.deepEqual(engine.supportedCustomPieceCounts(1600, 1200), [48, 108, 300, 500]);
  assert.deepEqual(engine.supportedCustomPieceCounts(400, 400), []);
  assert.deepEqual(engine.supportedCustomPieceCounts(1800, 500), []); // aspect > 3:1
});

test('custom private room enforces private isolation, creation ticket without starter-free, pure entertainment rewards, and energy deduction', async t => {
  const f = setupService(t);
  const owner = actor('custom-owner');
  const friend = actor('custom-friend');
  const outsider = actor('custom-outsider');

  // Enable starterSelectionAvailable on owner to verify custom rooms NEVER use newcomer free selection.
  const initProfile = f.call(owner, '/api/mobile/profile');
  assert.equal(initProfile.status, 200);
  assert.equal(initProfile.data.capabilities.customUpload, true);
  f.db
    .prepare("UPDATE mobile_profiles SET data=json_set(data,'$.starterSelectionAvailable',json('true'),'$.energy',200,'$.level',12) WHERE id=?")
    .run(owner);

  const beforeProfile = f.call(owner, '/api/mobile/profile').data;
  const ticketsBefore = beforeProfile.supply.create;
  const coinsBefore = beforeProfile.collection.coins;
  const fragmentsBefore = beforeProfile.collection.fragments;
  const xpBefore = beforeProfile.totalXp;
  const giftBefore = beforeProfile.giftProgress;

  // Reject too small image
  const smallUpload = await f.upload(owner, makeWebP(320, 320));
  assert.equal(smallUpload.status, 400);
  assert.equal(smallUpload.data.code, 'IMAGE_TOO_SMALL');

  // Upload 800x600 image (supports 48 & 108 only)
  const uploaded = await f.upload(owner, makeWebP(800, 600, { withExif: true }));
  assert.equal(uploaded.status, 201);
  assert.deepEqual(uploaded.data.image.supportedPieces, [48, 108]);
  const imageId = uploaded.data.image.id;

  // Reject public room creation with custom image
  const pubAttempt = f.call(owner, '/api/rooms', { mode: 'custom', customImageId: imageId, pieces: 48, visibility: 'public' });
  assert.equal(pubAttempt.status, 400);
  assert.equal(pubAttempt.data.code, 'CUSTOM_IMAGE_PRIVATE_ONLY');

  // Reject unsupported piece count for image clarity
  const highPieces = f.call(owner, '/api/rooms', { mode: 'custom', customImageId: imageId, pieces: 300, visibility: 'private' });
  assert.equal(highPieces.status, 400);
  assert.equal(highPieces.data.code, 'UNSUPPORTED_RESOLUTION');

  // Create valid private custom room (48 pieces)
  const created = f.call(owner, '/api/rooms', { mode: 'custom', customImageId: imageId, pieces: 48, visibility: 'private' });
  assert.equal(created.status, 201);
  const ticket = created.data;
  assert.equal(ticket.room.visibility, 'private');
  assert.ok(ticket.inviteCode);
  assert.ok(ticket.room.customImage.h5Src.startsWith('/api/mobile/custom-images/' + imageId + '?room=' + ticket.room.id));
  assert.ok(ticket.room.photo.thumbSrc.includes('preview=1'));

  // Ticket deducted, starterSelectionAvailable untouched, firstRoomId NOT bound to custom room
  const afterCreate = f.call(owner, '/api/mobile/profile').data;
  assert.equal(afterCreate.supply.create, ticketsBefore - 1);
  assert.equal(afterCreate.starterSelectionAvailable, true);
  assert.equal(afterCreate.firstRoomId, null);

  // Never appears in public lobby
  const lobby = f.call(outsider, '/api/lobby');
  assert.equal(lobby.status, 200);
  assert.equal(lobby.data.rooms.some(r => r.id === ticket.room.id), false);

  // Outsider blocked without invite code; invited friend joins cleanly and receives signed image URL
  const blocked = f.call(outsider, '/api/rooms/' + ticket.room.id + '/join', {});
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, 'INVITE_REQUIRED');

  const joined = f.call(friend, '/api/rooms/' + ticket.room.id + '/join', { inviteCode: ticket.inviteCode });
  assert.equal(joined.status, 200);
  assert.ok(joined.data.room.customImage.h5Src.includes('sig='));

  // Assistance tools (hint & underlay) work identically on custom rooms
  const aidBefore = f.call(owner, '/api/rooms/' + ticket.room.id + '/assistance?lasting=1', undefined, ticket.token);
  assert.equal(aidBefore.status, 200);
  assert.equal(aidBefore.data.freeRemaining.hint, 2);
  const hintUse = f.call(owner, '/api/rooms/' + ticket.room.id + '/assistance', { kind: 'hint', lasting: true, toolAd: true }, ticket.token);
  assert.equal(hintUse.status, 200);
  assert.equal(hintUse.data.grants.length, 1);

  // Finish the puzzle: energy MUST decrease on snaps, while XP / coins / fragments / giftProgress / album collection MUST NOT increase
  const energyBeforePlay = f.call(owner, '/api/mobile/profile').data.energy;
  let lastReply = null;
  for (const group of ticket.room.puzzle.groups) {
    assert.equal(f.call(owner, '/api/rooms/' + ticket.room.id, { type: 'claim', groupId: group.id }, ticket.token).status, 200);
    lastReply = f.call(owner, '/api/rooms/' + ticket.room.id, { type: 'drop', groupId: group.id, dx: 0, dy: 0, seq: 1 }, ticket.token);
    assert.equal(lastReply.status, 200);
    if (lastReply.data.mobileContribution) {
      assert.equal(lastReply.data.mobileContribution.creditedXp, 0);
      assert.equal(lastReply.data.mobileContribution.creditedCoins, 0);
    }
  }

  assert.ok(lastReply.data.completedAt);
  assert.equal(lastReply.data.mobileResult.customEntertainment, true);
  assert.equal(lastReply.data.mobileResult.coins, 0);
  assert.equal(lastReply.data.mobileResult.fragments, 0);
  assert.equal(lastReply.data.mobileResult.xp, 0);
  assert.equal(lastReply.data.mobileResult.energy, 0);
  assert.ok(lastReply.data.mobileResult.ranking.length >= 1);

  const afterFinish = f.call(owner, '/api/mobile/profile').data;
  assert.ok(afterFinish.energy < energyBeforePlay, 'energy should be consumed during custom puzzle play');
  assert.equal(afterFinish.totalXp, xpBefore, 'custom room must not award XP');
  assert.equal(afterFinish.giftProgress, giftBefore, 'custom room must not advance gift progress');
  assert.equal(afterFinish.collection.coins, coinsBefore, 'custom room must not award coins');
  assert.equal(afterFinish.collection.fragments, fragmentsBefore, 'custom room must not award fragments');

  // Completion double-reward challenge is rejected for custom rooms
  const doubleAttempt = f.call(owner, '/api/mobile/completion/double/challenge', { roomId: ticket.room.id });
  assert.equal(doubleAttempt.status, 409);
  assert.equal(doubleAttempt.data.code, 'COMPLETION_DOUBLE_UNAVAILABLE');

  // Room appears in history with signed thumbnail & photo src
  const history = f.call(owner, '/api/room-history');
  assert.equal(history.status, 200);
  const histEntry = history.data.rooms.find(r => r.id === ticket.room.id);
  assert.ok(histEntry);
  assert.ok(histEntry.thumbSrc.includes('preview=1'));
  assert.ok(histEntry.photo.src.includes('sig='));

  // Stale completed custom image is pruned from disk & DB after 30 days
  const customDir = resolve(f.dir, 'custom-images');
  assert.ok(readdirSync(customDir).some(name => name.startsWith(imageId)));
  f.advance(31 * 86400000);
  await f.service.pruneRequests();
  assert.equal(readdirSync(customDir).some(name => name.startsWith(imageId)), false);
});

test('pluggable moderation hook rejects flagged images and feature flag disables custom upload cleanly', async t => {
  const fMod = setupService(t, {
    moderateCustomImage: async () => ({ status: 'rejected', provider: 'test-cloud', reason: '检测到违规内容' }),
  });
  const owner = actor('mod-owner');
  const rejected = await fMod.upload(owner, makeWebP(800, 600));
  assert.equal(rejected.status, 422);
  assert.equal(rejected.data.code, 'CONTENT_MODERATION_REJECTED');
  assert.equal(readdirSync(resolve(fMod.dir, 'custom-images')).length, 0);

  const fOff = setupService(t, { customUploadEnabled: false });
  assert.equal(fOff.service.capabilities.customUpload, false);
  const disabledUpload = await fOff.upload(owner, makeWebP(800, 600));
  assert.equal(disabledUpload.status, 503);
  assert.equal(disabledUpload.data.code, 'CUSTOM_UPLOAD_DISABLED');
});

test('h5-gateway uploads custom image and strictly verifies signed URLs on download', async t => {
  const f = setupService(t, {}, { gatewayOwnsClose: true });
  const gateway = createH5Gateway({
    mobileService: f.service,
    upstream: 'http://127.0.0.1:3211',
    allowedOrigins: ['https://taptap.test'],
    databasePath: ':memory:',
  });
  await new Promise(resolveListen => gateway.listen(0, '127.0.0.1', resolveListen));
  const base = 'http://127.0.0.1:' + gateway.address().port;
  try {
    const sesRes = await fetch(base + '/h5/session', { method: 'POST', headers: { Origin: 'https://taptap.test' }, body: '{}' });
    const { token: session } = await sesRes.json();

    // Upload via gateway
    const jpegBuf = makeJpeg(1024, 768, { withExif: true });
    const thumbBuf = makeJpeg(320, 240, { withExif: true });
    const upRes = await fetch(base + '/h5/api/mobile/custom-images', {
      method: 'POST',
      headers: { Origin: 'https://taptap.test', 'Content-Type': 'application/json', 'X-Jigsaw-H5-Session': session },
      body: JSON.stringify({ requestId: rid(), imageBase64: jpegBuf.toString('base64'), thumbBase64: thumbBuf.toString('base64') }),
    });
    const upBody = await upRes.json();
    assert.equal(upRes.status, 201, JSON.stringify(upBody));
    const { image } = upBody;

    // Create private room via gateway
    const roomRes = await fetch(base + '/h5/api/rooms', {
      method: 'POST',
      headers: { Origin: 'https://taptap.test', 'Content-Type': 'application/json', 'X-Jigsaw-H5-Session': session, 'X-Jigsaw-Artwork-Snapshot': '1' },
      body: JSON.stringify({ requestId: rid(), mode: 'custom', customImageId: image.id, pieces: 108, visibility: 'private' }),
    });
    const ticket = await roomRes.json();
    assert.equal(roomRes.status, 201, JSON.stringify(ticket));
    const signedSrc = ticket.room.customImage.h5Src;
    assert.ok(signedSrc.startsWith('/api/mobile/custom-images/'));

    // Signed image download works without session header (supports <img>) and returns CORS header + stripped JPEG
    const imgRes = await fetch(base + '/h5' + signedSrc, { headers: { Origin: 'https://taptap.test' } });
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get('content-type'), 'image/jpeg');
    assert.equal(imgRes.headers.get('access-control-allow-origin'), 'https://taptap.test');
    const downloaded = Buffer.from(await imgRes.arrayBuffer());
    assert.equal(downloaded.includes('SECRET_GPS_LOCATION'), false);

    // Tampered signature or missing query rejected with 403
    const tampered = signedSrc.replace(/sig=[a-f0-9]{64}/, 'sig=' + '0'.repeat(64));
    const badRes = await fetch(base + '/h5' + tampered, { headers: { Origin: 'https://taptap.test' } });
    await badRes.text();
    assert.equal(badRes.status, 403);
    const noQuery = await fetch(base + '/h5/api/mobile/custom-images/' + image.id);
    await noQuery.text();
    assert.equal(noQuery.status, 403);
  } finally {
    gateway.closeAllConnections?.();
    await new Promise(done => gateway.close(done));
  }
});

test('Gallery UI renders upload card at slot #1 on TapTap only, shows notice modal, and locks create panel to private + clarity pieces', () => {
  const photos = [
    { id: 'p-1', title: '古董玩具店', src: '/img/1.webp', thumbSrc: '/img/1-t.webp', category: '风景', width: 1200, height: 900 },
  ];
  const makeApp = ({ platformId = 'taptap', customUpload = true, layout = 'desktop' } = {}) => {
    const app = Object.create(GameApp.prototype);
    const hits = [];
    const texts = [];
    const segmentsCalls = [];
    const notes = [];
    Object.defineProperty(app, 'layout', { value: layout, configurable: true });
    Object.defineProperty(app, 'colors', {
      value: { ink: '#642238', muted: '#8a5a5f', cream: '#fff9f0', placeholder: '#efdfcc', onAccent: '#fffaf0', berry: '#c7808b', line: '#cda394', gold: '#d7ad68', disabled: '#8b6868', overlay: '#3c203c80' },
      configurable: true,
    });
    Object.defineProperty(app, 'pieceCounts', { value: [48, 108, 300, 500], configurable: true });
    Object.defineProperty(app, 'usesCreationTickets', { value: true, configurable: true });
    Object.defineProperty(app, 'ticketClaimAvailable', { value: true, configurable: true });
    Object.defineProperty(app, 'ownedRoomCount', { value: 0, configurable: true });
    Object.defineProperty(app, 'ownRoomLimit', { value: 5, configurable: true });
    Object.defineProperty(app, 'formalWeb', { value: false, configurable: true });
    Object.assign(app, {
      route: 'gallery',
      scroll: 0,
      extent: 0,
      modal: null,
      modalScroll: 0,
      modalExtent: 0,
      modalArea: { x: 0, y: 0, w: 0, h: 0 },
      bodyTop: 80,
      bodyBottom: 680,
      contentOrigin: { x: 0, y: 0 },
      direction: 'all',
      category: '全部',
      search: '',
      source: 'all',
      unplayedOnly: false,
      packId: null,
      selected: null,
      pieces: 108,
      visibility: 'public',
      customDraft: null,
      rooms: [],
      sharedPhotos: photos,
      galleryIds: new Set(['p-1']),
      freeGalleryIds: new Set(['p-1']),
      completedGalleryIds: new Set(),
      collection: null,
      busy: false,
      platform: {
        config: { id: platformId },
        viewport: () => ({ width: 1280, height: 720, top: 0, bottom: 0 }),
        pickImage: async () => null,
      },
      client: {
        config: { capabilities: { customUpload, createTickets: true } },
        profile: { level: 12, supply: { create: 2, energy: 0 }, firstSelectionAvailable: true, collection: { ownedImageIds: [] } },
        asset: src => src,
      },
      stage: {
        w: 1280,
        h: 720,
        ctx: {
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          fillRect() {},
          strokeRect() {},
          save() {},
          restore() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          closePath() {},
          arc() {},
          fill() {},
          stroke() {},
          setLineDash() {},
        },
        measure: t => String(t).length * 10,
        color: v => v,
        icon() {},
        frame() {},
        panel() {},
        image() {},
        button(r, label, fn) {
          texts.push(label);
          hits.push({ r, label, fn });
        },
        text(value) {
          texts.push(String(value));
        },
        segments(r, options, value, change, muted) {
          segmentsCalls.push({ options, value, change, muted });
        },
        hit(r, fn) {
          hits.push({ r, fn });
        },
        clip(_r, draw) {
          draw();
        },
      },
      currentViewport() {
        return { width: 1280, height: 720, top: 0, bottom: 0 };
      },
      scrolled(draw) {
        draw();
      },
      paragraph(text, _x, y) {
        texts.push(text);
        return y + 20;
      },
      drawChips(_x, y) {
        return y + 34;
      },
      drawPictureButton(r, label, fn) {
        texts.push(label);
        hits.push({ r, label, fn });
      },
      drawPhotoCard(photo) {
        texts.push('PHOTO:' + photo.id);
      },
      pieceLevel() {
        return 0;
      },
      note(msg) {
        notes.push(msg);
      },
      invalidate() {},
      showModal(m) {
        app.modal = m;
      },
    });
    return { app, hits, texts, segmentsCalls, notes };
  };

  // 1. TapTap renders upload card BEFORE gallery photos
  const tap = makeApp({ platformId: 'taptap', customUpload: true });
  tap.app.drawGallery();
  const uploadIdx = tap.texts.indexOf('上传自己的图片');
  const photoIdx = tap.texts.indexOf('PHOTO:p-1');
  assert.ok(uploadIdx >= 0, 'TapTap gallery should render custom upload card');
  assert.ok(photoIdx > uploadIdx, 'Custom upload card must appear at slot #1 before gallery photos');

  // 2. WeChat does NOT render custom upload card
  const wx = makeApp({ platformId: 'wechat', customUpload: true });
  wx.app.drawGallery();
  assert.equal(wx.texts.includes('上传自己的图片'), false);

  // 3. Notice modal renders warning bullets and confirm button
  tap.app.openCustomUploadNotice();
  assert.equal(tap.app.modal, 'customUploadNotice');
  tap.texts.length = 0;
  tap.app.drawModal();
  assert.ok(tap.texts.includes('上传图片须知'));
  assert.ok(tap.texts.includes('我知道了，去选图'));

  // 4. After choosing an 800x600 draft, create panel locks private, disables 300/500, and ignores firstSelectionAvailable
  tap.app.modal = null;
  tap.app.customDraft = {
    width: 800,
    height: 600,
    sourceWidth: 800,
    sourceHeight: 600,
    contentType: 'image/webp',
    bytes: 50000,
    imageBase64: '',
    thumbBase64: '',
    previewDataUrl: 'data:image/webp;base64,AA==',
    supportedPieces: [48, 108],
    clarityLabel: '800 × 600 · 清晰度适合 48/108 片',
  };
  tap.app.selected = CUSTOM_UPLOAD_ID;
  tap.texts.length = 0;
  tap.segmentsCalls.length = 0;
  tap.app.drawGallery();

  assert.ok(tap.texts.includes('自定义拼图'));
  assert.ok(tap.texts.includes('需要 1 张建房券 · 纯娱乐无金币与图集奖励'));
  assert.ok(tap.texts.includes('开一桌（私人房）'));
  assert.equal(tap.texts.some(t => t.includes('首次开桌免费')), false);

  const piecesSeg = tap.segmentsCalls[0];
  const visSeg = tap.segmentsCalls[1];
  assert.deepEqual(piecesSeg.muted, [300, 500]);
  assert.equal(visSeg.value, 'private');
  assert.deepEqual(visSeg.muted, ['public']);
  // Attempting to switch to public shows private-only notice
  visSeg.change('public');
  assert.ok(tap.notes.some(n => n.includes('仅限私人房间')));
  // Attempting to select 300 pieces shows clarity notice
  piecesSeg.change(300);
  assert.ok(tap.notes.some(n => n.includes('清晰度仅支持 48/108 片')));
});

test('preparePickedCustomImage auto-scales >2048px images, falls back to JPEG when WebP unavailable, and rejects invalid inputs', async () => {
  const fakePlatform = ({ w, h, supportWebp = true }) => ({
    createImage() {
      const img = { naturalWidth: w, naturalHeight: h, width: w, height: h, onload: null, onerror: null };
      return new Proxy(img, {
        set(target, prop, value) {
          target[prop] = value;
          if (prop === 'src') queueMicrotask(() => target.onload?.());
          return true;
        },
      });
    },
    createCanvas() {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({ fillStyle: '', fillRect() {}, drawImage() {} }),
        toDataURL(mime) {
          if (mime === 'image/webp' && !supportWebp) return 'data:image/png;base64,AA==';
          const buf = mime === 'image/webp' ? makeWebP(canvas.width || 100, canvas.height || 100) : makeJpeg(canvas.width || 100, canvas.height || 100, { withExif: false });
          return `data:${mime};base64,${buf.toString('base64')}`;
        },
      };
      return canvas;
    },
  });

  // Oversized 4096x3072 auto-scaled down to 2048x1536, supports all 4 counts
  let disposed = false;
  const scaled = await preparePickedCustomImage(fakePlatform({ w: 4096, h: 3072, supportWebp: false }), {
    url: 'blob:test-1',
    size: 8 * 1024 * 1024,
    mimeType: 'image/jpeg',
    dispose: () => {
      disposed = true;
    },
  });
  assert.equal(disposed, true);
  assert.equal(scaled.width, 2048);
  assert.equal(scaled.height, 1536);
  assert.equal(scaled.contentType, 'image/jpeg');
  assert.deepEqual(scaled.supportedPieces, [48, 108, 300, 500]);

  // Rejects raw file > 15MB
  await assert.rejects(
    preparePickedCustomImage(fakePlatform({ w: 1200, h: 900 }), { url: 'blob:big', size: 16 * 1024 * 1024, mimeType: 'image/jpeg' }),
    /15 MB/,
  );

  // Rejects extreme aspect ratio > 3:1
  await assert.rejects(
    preparePickedCustomImage(fakePlatform({ w: 3600, h: 900 }), { url: 'blob:tall', size: 500000, mimeType: 'image/png' }),
    /长宽比/,
  );
});

test('custom room blocks creation without tickets and stops play when energy is empty', async t => {
  const f = setupService(t);
  const owner = actor('custom-empty-owner');
  f.call(owner, '/api/mobile/profile');
  f.db.prepare("UPDATE mobile_profiles SET data=json_set(data,'$.supply.create',0,'$.starterSelectionAvailable',json('true'),'$.energy',0,'$.autoSupply',json('false')) WHERE id=?").run(owner);

  const up = await f.upload(owner, makeWebP(900, 700));
  assert.equal(up.status, 201);
  const noTicket = f.call(owner, '/api/rooms', { mode: 'custom', customImageId: up.data.image.id, pieces: 48, visibility: 'private' });
  assert.equal(noTicket.status, 402);
  assert.equal(noTicket.data.code, 'CREATE_TICKET_REQUIRED');

  // Grant 1 ticket, create room, then try dropping with 0 energy
  f.db.prepare("UPDATE mobile_profiles SET data=json_set(data,'$.supply.create',1) WHERE id=?").run(owner);
  const created = f.call(owner, '/api/rooms', { mode: 'custom', customImageId: up.data.image.id, pieces: 48, visibility: 'private' });
  assert.equal(created.status, 201);
  const g0 = created.data.room.puzzle.groups[0];
  assert.equal(f.call(owner, '/api/rooms/' + created.data.room.id, { type: 'claim', groupId: g0.id }, created.data.token).status, 200);
  const noEnergy = f.call(owner, '/api/rooms/' + created.data.room.id, { type: 'drop', groupId: g0.id, dx: 0, dy: 0, seq: 1 }, created.data.token);
  assert.equal(noEnergy.status, 402);
  assert.equal(noEnergy.data.code, 'ENERGY_EMPTY');
});

