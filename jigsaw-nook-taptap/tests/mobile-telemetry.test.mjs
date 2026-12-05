import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
 detectIsOldUser,
 GAMEALGO_AD_PLACEMENTS,
 GameTelemetry,
 normalizeExperimentIntegrationVersion,
 resolveTelemetryAppVersion,
} from '../mobile/telemetry.ts';

function memoryStorage(initial = {}) {
 const map = new Map(Object.entries(initial));
 return {
  get: key => map.get(key) ?? null,
  set: (key, value) => map.set(key, String(value)),
  remove: key => map.delete(key),
 };
}

function brandNewProfile(overrides = {}) {
 return {
  code: 'PLAYER01',
  name: '拼图朋友',
  level: 0,
  xp: 0,
  totalXp: 0,
  xpToNext: 100,
  energy: 0,
  energyCap: 50,
  giftProgress: 0,
  giftCount: 0,
  supply: { energy: 0, create: 3 },
  autoSupply: false,
  adEligible: false,
  newcomer: true,
  firstRoomId: null,
  ownedRooms: [],
  collection: {
   coins: 0,
   fragments: 0,
   ownedPackIds: [],
   ownedImageIds: [],
   equipped: null,
  },
  ...overrides,
 };
}

test('detectIsOldUser returns false for confirmed brand-new profile with clean storage', () => {
 const storage = memoryStorage();
 assert.equal(detectIsOldUser(brandNewProfile(), storage), false);
});

test('detectIsOldUser returns true for server-side veteran progress signals', () => {
 const storage = memoryStorage();
 assert.equal(detectIsOldUser(brandNewProfile({ level: 1 }), storage), true);
 assert.equal(detectIsOldUser(brandNewProfile({ totalXp: 12 }), storage), true);
 assert.equal(detectIsOldUser(brandNewProfile({ xp: 5 }), storage), true);
 assert.equal(detectIsOldUser(brandNewProfile({ newcomer: false }), storage), true);
 assert.equal(detectIsOldUser(brandNewProfile({ firstRoomId: 'a'.repeat(32) }), storage), true);
 assert.equal(detectIsOldUser(brandNewProfile({ supply: { energy: 1, create: 3 } }), storage), true);
 assert.equal(detectIsOldUser(brandNewProfile({ giftProgress: 1 }), storage), true);
 assert.equal(detectIsOldUser(brandNewProfile({ giftCount: 1 }), storage), true);
 assert.equal(
  detectIsOldUser(brandNewProfile({ ownedRooms: [{ id: 'a'.repeat(32) }] }), storage),
  true,
 );
 assert.equal(
  detectIsOldUser(
   brandNewProfile({
    collection: { coins: 10, fragments: 0, ownedPackIds: [], ownedImageIds: [], equipped: null },
   }),
   storage,
  ),
  true,
 );
 assert.equal(
  detectIsOldUser(
   brandNewProfile({
    collection: { coins: 0, fragments: 0, ownedPackIds: ['pack1'], ownedImageIds: [], equipped: null },
   }),
   storage,
  ),
  true,
 );
 assert.equal(
  detectIsOldUser(
   brandNewProfile({
    collection: {
     coins: 0,
     fragments: 0,
     ownedPackIds: [],
     ownedImageIds: [],
     equipped: { id: 'dec1', artKey: 'hairpin', color: '#f4a6c0' },
    },
   }),
   storage,
  ),
  true,
 );
});

test('detectIsOldUser returns true when disconnected with local offline or cached clears', () => {
 const withPendingClear = memoryStorage({
  'jigsaw:offline-clears:v1': JSON.stringify([
   {
    levelId: 'ch1-1',
    roomId: 'a'.repeat(32),
    completedAt: 1700000000000,
    elapsedMs: 12000,
    pieces: 12,
    clearId: 'b'.repeat(32),
   },
  ]),
 });
 assert.equal(detectIsOldUser(null, withPendingClear), true);

 const withCachedLevels = memoryStorage({
  'jigsaw:levels-cache:v1': JSON.stringify({
   firstClearEnergy: 10,
   current: null,
   chapters: [
    {
     id: 'ch1',
     title: '第一章',
     albumId: 'album1',
     status: 'available',
     coverImageId: null,
     coverSrc: null,
     levels: [
      {
       id: 'ch1-1',
       imageId: 'img1',
       title: '第一关',
       pieces: 12,
       status: 'cleared',
      },
     ],
    },
   ],
  }),
 });
 assert.equal(detectIsOldUser(undefined, withCachedLevels), true);
});

test('detectIsOldUser returns undefined when disconnected with no local cleared progress', () => {
 assert.equal(detectIsOldUser(null, memoryStorage()), undefined);
 assert.equal(detectIsOldUser(undefined, memoryStorage()), undefined);
});

test('GAMEALGO_AD_PLACEMENTS matches registered ad placement config', () => {
 const expected = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../config/gamealgo-ad-placement-ids.json'), 'utf8'),
 );
 assert.deepEqual(GAMEALGO_AD_PLACEMENTS, expected.ids);
 for (const key of [
  'supply_energy',
  'supply_create_ticket',
  'room_hint',
  'room_underlay',
  'daily_ad_reward',
  'unlock_album_image',
 ]) {
  assert.match(GAMEALGO_AD_PLACEMENTS[key], /^gap_[a-z0-9]+$/);
 }
});

test('GameTelemetry stays an isolated no-op outside TapTap H5', async () => {
 for (const platformId of ['web', 'wechat']) {
  const telemetry = new GameTelemetry({
   config: {
    id: platformId,
    gameName: '拼图小窝',
    apiBase: 'https://example.com',
    assetBase: 'https://example.com/assets',
    gamePropel: {
     baseUrl: 'https://game-algo-sdk.dictapis.cn',
     gameKey: 'ga_live_example123456',
     experimentIntegrationVersion: 0,
    },
   },
   storage: memoryStorage(),
  });
  telemetry.init(brandNewProfile());
  assert.equal(telemetry.adEnabled, false);
  telemetry.prepareAd('1054324');
  assert.equal(await telemetry.watchRewardedAd('supply_energy', '1054324'), 'unavailable');
  telemetry.startAttempt({
   levelId: 'ch1-1',
   levelNo: 1,
   mode: '剧情闯关',
   pieces: 12,
   randomId: () => 'c'.repeat(32),
  });
  telemetry.milestone('new_user', '进入大厅');
  telemetry.endAttempt('win');
  telemetry.close();
 }
});

test('normalizeExperimentIntegrationVersion and resolveTelemetryAppVersion normalize invalid or prefixed values', () => {
 assert.equal(normalizeExperimentIntegrationVersion(undefined), 1);
 assert.equal(normalizeExperimentIntegrationVersion(0), 1);
 assert.equal(normalizeExperimentIntegrationVersion(-3), 1);
 assert.equal(normalizeExperimentIntegrationVersion(1.5), 1);
 assert.equal(normalizeExperimentIntegrationVersion('2'), 1);
 assert.equal(normalizeExperimentIntegrationVersion(1), 1);
 assert.equal(normalizeExperimentIntegrationVersion(4), 4);

 assert.equal(resolveTelemetryAppVersion('v53.63', '0.53.23'), '0.53.63');
 assert.equal(resolveTelemetryAppVersion('V53.64', '0.53.23'), '0.53.64');
 assert.equal(resolveTelemetryAppVersion(undefined, '0.53.63'), '0.53.63');
 assert.equal(resolveTelemetryAppVersion('1.2.3', '0.53.63'), '1.2.3');
 assert.equal(resolveTelemetryAppVersion(undefined, undefined), '0.53.63');
});

test('mobile-platforms.json configures TapTap GameGrowth with positive experimentIntegrationVersion and current appVersion', () => {
 const platforms = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../config/mobile-platforms.json'), 'utf8'),
 );
 const appSource = readFileSync(resolve(import.meta.dirname, '../mobile/app.ts'), 'utf8');
 const pkgVersion = appSource.match(/const CLIENT_PACKAGE_VERSION='(v\d+\.\d+)';/)?.[1];
 assert.ok(pkgVersion, 'CLIENT_PACKAGE_VERSION found in mobile/app.ts');

 const gp = platforms.taptap?.gamePropel;
 assert.ok(gp, 'taptap.gamePropel configured');
 assert.match(gp.gameKey, /^ga_live_[a-zA-Z0-9]+$/);
 assert.match(gp.baseUrl, /^https:\/\//);
 assert.equal(
  Number.isSafeInteger(gp.experimentIntegrationVersion) && gp.experimentIntegrationVersion >= 1,
  true,
  `experimentIntegrationVersion must be a positive integer >= 1, got ${gp.experimentIntegrationVersion}`,
 );
 assert.match(platforms.taptap.appVersion, /^\d+\.\d+\.\d+$/, 'taptap.appVersion is a valid semver string');
 assert.match(
  appSource,
  /this\.telemetry\.init\(profile,\{appVersion:CLIENT_PACKAGE_VERSION\}\)/,
  'app.ts passes CLIENT_PACKAGE_VERSION into telemetry.init so GameGrowth tracks every package bump',
 );
});

async function waitFor(predicate, timeoutMs = 1500) {
 const deadline = Date.now() + timeoutMs;
 while (!predicate()) {
  if (Date.now() > deadline) return false;
  await new Promise(r => setTimeout(r, 15));
 }
 return true;
}

function createMockGameGrowthFetch() {
 const configRequests = [];
 const uploadedEvents = [];
 const fetchImpl = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : {};
  if (/\/v1\/config(?:\?|$)/.test(url)) {
   configRequests.push(body);
   return new Response(
    JSON.stringify({
     contextId: 'ctx-test-001',
     gameId: 'game-0bf51abc61f34db8',
     environment: 'live',
     configVersion: '1',
     ttlSeconds: 300,
     serverTime: '2026-12-06T00:00:00.000Z',
     experiments: [],
     configFiles: [],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
   );
  }
  if (/\/v1\/events\/batch(?:\?|$)/.test(url)) {
   const events = Array.isArray(body.events) ? body.events : [];
   uploadedEvents.push(...events);
   return new Response(
    JSON.stringify({ accepted: events.length, rejected: [] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
   );
  }
  throw new Error('Unexpected fetch URL in telemetry test: ' + url);
 };
 return { fetchImpl, configRequests, uploadedEvents };
}

test('GameTelemetry initializes cleanly on TapTap H5 with real mobile-platforms config and uploads attempts, milestones, and rewarded ads', async () => {
 const platforms = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../config/mobile-platforms.json'), 'utf8'),
 );
 const prevFetch = globalThis.fetch;
 const prevTap = globalThis.tap;
 const { fetchImpl, configRequests, uploadedEvents } = createMockGameGrowthFetch();
 globalThis.fetch = fetchImpl;

 const closeListeners = new Set();
 const loadListeners = new Set();
 const errorListeners = new Set();
 globalThis.tap = {
  createRewardedVideoAd() {
   return {
    onLoad(fn) { loadListeners.add(fn); },
    offLoad(fn) { loadListeners.delete(fn); },
    onClose(fn) { closeListeners.add(fn); },
    offClose(fn) { closeListeners.delete(fn); },
    onError(fn) { errorListeners.add(fn); },
    offError(fn) { errorListeners.delete(fn); },
    load() {
     for (const fn of [...loadListeners]) fn();
     return Promise.resolve();
    },
    show() {
     queueMicrotask(() => {
      for (const fn of [...closeListeners]) fn({ isEnded: true, trackId: 'trk-tap-001' });
     });
     return Promise.resolve();
    },
    destroy() {},
   };
  },
 };

 const initErrors = [];
 const telemetry = new GameTelemetry({
  config: platforms.taptap,
  storage: memoryStorage(),
  onError: msg => initErrors.push(msg),
 });
 try {
  telemetry.init(brandNewProfile(), { appVersion: 'v53.63' });
  assert.equal(telemetry.initError, null, 'TapTap SDK init must succeed without throwing');
  assert.deepEqual(initErrors, []);
  assert.equal(telemetry.adEnabled, true, 'TapTap telemetry ad wrapper is active');

  assert.equal(await waitFor(() => configRequests.length > 0), true, 'SDK fetches /v1/config');
  assert.equal(configRequests[0].experimentIntegrationVersion, 1);
  assert.equal(configRequests[0].appVersion, '0.53.63');
  assert.equal(configRequests[0].isOldUser, false);
  assert.equal(configRequests[0].isDebug, false);
  assert.equal(configRequests[0].platform, 'web');

  telemetry.startAttempt({
   levelId: 'ch1-1',
   levelNo: 1,
   mode: '剧情闯关',
   pieces: 12,
   randomId: () => 'd'.repeat(32),
  });
  telemetry.milestone('new_user', '进入大厅');
  telemetry.endAttempt('win');
  const outcome = await telemetry.watchRewardedAd('supply_energy', '1054324', { supply_kind: 'energy' });
  assert.equal(outcome, 'completed');

  assert.equal(
   await waitFor(() => {
    const types = new Set(uploadedEvents.map(e => e.eventType));
    return types.has('level_start') && types.has('milestone') && types.has('level_end') && types.has('ad_view');
   }),
   true,
   'level_start, milestone, level_end, and ad_view events upload to GameGrowth',
  );
  const adEvent = uploadedEvents.find(e => e.eventType === 'ad_view');
  assert.equal(adEvent.payload?.adPlacementId, GAMEALGO_AD_PLACEMENTS.supply_energy);
  assert.equal(adEvent.payload?.trackId, 'trk-tap-001');
 } finally {
  telemetry.close();
  globalThis.fetch = prevFetch;
  globalThis.tap = prevTap;
 }
});

test('GameTelemetry defensively normalizes legacy experimentIntegrationVersion=0 to 1 instead of failing silently', async () => {
 const prevFetch = globalThis.fetch;
 const { fetchImpl, configRequests } = createMockGameGrowthFetch();
 globalThis.fetch = fetchImpl;
 const telemetry = new GameTelemetry({
  config: {
   id: 'taptap',
   gameName: '拼图小窝',
   apiBase: 'https://jigsawnook.online/h5-mobile-v3',
   assetBase: 'https://jigsawnook.online/h5-mobile-v3/assets',
   appVersion: '0.53.63',
   gamePropel: {
    baseUrl: 'https://game-algo-sdk.dictapis.cn',
    gameKey: 'ga_live_example123456',
    experimentIntegrationVersion: 0,
   },
  },
  storage: memoryStorage(),
 });
 try {
  telemetry.init(brandNewProfile());
  assert.equal(telemetry.initError, null);
  assert.equal(telemetry.adEnabled, true);
  assert.equal(await waitFor(() => configRequests.length > 0), true);
  assert.equal(configRequests[0].experimentIntegrationVersion, 1);
 } finally {
  telemetry.close();
  globalThis.fetch = prevFetch;
 }
});
