import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { MOBILE_COLLECTION_CATALOG, createMobileCollection } from '../../server/mobile-collection.mjs';
import { CHINA_POSTCARD_IDS, DAY, FOOD_ITEM_IDS, HOUR, ITEMS, NPCS, POSTCARD_POOL, ROOM_SCENES, SYNERGIES, TOOL_ITEM_IDS, WISH_ITEM_IDS, getCalendarInfo, matchSynergy } from './catalog.js';
import { classifyTrayGesture, findClusterMerge } from './puzzle.js';
import {
  DEFAULT_START_TS,
  advanceRealClock,
  applyMainGameInboxItems,
  beijingDayKey,
  buyItem,
  claimAdChinaWish,
  claimAdGachaTicket,
  claimAdPuzzleDouble,
  claimAdSillDouble,
  claimAdTripRush,
  claimChinaRegionMilestone,
  claimReunionGift,
  claimSill,
  classifyPetZone,
  clearDust,
  clearWorkbenchProgress,
  completePostcard,
  createInitialState,
  dismissOnboarding,
  equipDecor,
  equipWallPostcard,
  feedSnack,
  formatCountdownCn,
  getAdRemaining,
  getBagRouteForecast,
  getChinaCollectionStats,
  getChinaRegionMilestones,
  getDerivedView,
  getHomeIdlePose,
  getNextSillMs,
  getOnboardingCue,
  getTotalClaimableMilestones,
  getTripCountdown,
  getWorkbenchProgress,
  isDecorAllowedInSlot,
  normalizeWideRoomState,
  packBag,
  playWithWand,
  replyLetter,
  saveWorkbenchProgress,
  sendOffNow,
  setSceneOverride,
  simulateTo,
  spinGacha,
  syncServerAdClaims,
  syncWalletCoins,
  togglePantrySlot,
} from './engine.js';

test('real calendar season advances from early autumn (Oct 18) to early winter snow (Nov 17, +30 days)', () => {
  const day1 = getCalendarInfo(DEFAULT_START_TS);
  assert.equal(day1.season, 'autumn');
  assert.equal(day1.cnDate, '十月十八');

  const day30 = getCalendarInfo(DEFAULT_START_TS + 30 * DAY);
  assert.equal(day30.season, 'winter');
  assert.equal(day30.defaultWeather, 'snow');
  assert.equal(day30.cnDate, '十一月十七');
});

test('packing food + tool detects hidden chemistry synergy and immediate send-off departs cleanly', () => {
  let state = createInitialState();
  state = packBag(state, { food: 'bento', tool: 'camera', wish: 'token-apang' });
  assert.equal(matchSynergy(state.pack)?.id, 'bento-camera');
  assert.equal(state.inventory.bento, 0);

  const sent = sendOffNow(state);
  assert.equal(sent.departed, true);
  assert.equal(sent.state.status, 'away');
  assert.equal(sent.state.trips, 1);
  assert.equal(sent.state.trip.cardId, 'rainy-bookshop');

  // +12 hours brings Tuanzi home with postcard, bond xp, souvenir, and letter
  const after = simulateTo(sent.state, sent.state.now + 12 * HOUR).state;
  assert.equal(after.status, 'home');
  assert.ok(after.postcards.some(c => c.templateId === 'rainy-bookshop'));
  assert.ok(after.bonds.apang.level >= 1);
  assert.ok(after.souvenirs.length >= 1);
});

test('30-day offline lazy simulation evolves room, plant, bonds, scarf, reunion journal with zero punishment', () => {
  let state = createInitialState();
  state = packBag(state, { food: 'bento', tool: 'camera', wish: 'token-apang' });
  state = togglePantrySlot(state, 1, 'osmanthus');
  const initialBondSum = Object.values(state.bonds).reduce((n, b) => n + b.xp, 0);

  const { state: s30 } = simulateTo(state, state.now + 30 * DAY);
  const view = getDerivedView(s30);

  assert.equal(view.daysTogether, 31);
  assert.equal(view.cal.season, 'winter');
  assert.equal(view.weather, 'snow');
  assert.equal(view.isEvolvedRoom, true);
  assert.ok(s30.plantGrowth >= 90, 'plant grows instead of withering');
  assert.equal(s30.apangHouseguest, true);
  assert.equal(s30.winterScarfUnlocked, true);
  assert.ok(s30.dustLevel > 0, 'gentle dust waiting for interactive wipe');
  assert.ok(s30.reunion && s30.reunion.pages.length === 4);
  assert.ok(s30.postcards.length <= 6, 'curated postcards without spam overload');

  const finalBondSum = Object.values(s30.bonds).reduce((n, b) => n + b.xp, 0);
  assert.ok(finalBondSum > initialBondSum, 'bonds only grow, never punished');

  // Claim reunion gift + wipe dust + reply to letter + develop postcard
  const gifted = claimReunionGift(s30);
  assert.ok(gifted.coins >= 120);
  assert.equal(gifted.state.reunion.claimed, true);

  const wiped = clearDust(gifted.state);
  assert.equal(wiped.dustLevel, 0);

  const firstLetter = wiped.letters[0];
  assert.ok(firstLetter);
  const firstChoice = NPCS[firstLetter.npcId].letters.find(l => l.step === firstLetter.step).choices[0].id;
  const replied = replyLetter(wiped, firstLetter.uid, firstChoice);
  assert.equal(replied.ok, true);
  assert.equal(replied.state.letters[0].chosenReplyId, firstChoice);

  const undeveloped = replied.state.postcards.find(c => !c.developed);
  assert.ok(undeveloped);
  const dev = completePostcard(replied.state, undeveloped.uid);
  assert.equal(dev.reward, 30);
});

test('sill harvests dried fish snack, feeding consumes snack, and shop spends main-game Coins', () => {
  const s0 = createInitialState();
  const sillRes = claimSill(s0);
  assert.equal(sillRes.gained, 2);
  assert.equal(sillRes.state.inventory.fish, s0.inventory.fish + 2);
  assert.equal(sillRes.state.coins, s0.coins, 'sill harvests snack, not coins');

  const fed = feedSnack(sillRes.state);
  assert.equal(fed.ok, true);
  assert.equal(fed.state.inventory.fish, sillRes.state.inventory.fish - 1);

  const bought = buyItem(fed.state, 'onigiri');
  assert.equal(bought.ok, true);
  assert.equal(bought.state.coins, fed.state.coins - 20);
  assert.equal(bought.state.inventory.onigiri, s0.inventory.onigiri + 1);
});

test('brass Garapon gacha spends tickets first, guarantees Gold within pity, and equips won in-situ decor', () => {
  let state = createInitialState();
  assert.equal(state.tickets, 3);
  assert.equal(state.gachaPity, 2, 'new players reach first pity gold within 3 free tickets');

  // Force low-tier RNG (0.95) to verify soft pity still triggers Gold on spin #3
  const fixedLow = () => 0.95;
  const r1 = spinGacha(state, 1, fixedLow);
  assert.equal(r1.ok, true);
  assert.equal(r1.costType, 'ticket');
  assert.equal(r1.state.tickets, 2);
  assert.equal(r1.results[0].tier, 'green');
  assert.equal(r1.state.inventory.fish, state.inventory.fish + 3, 'green ball rewards dried fish snacks');

  const r2 = spinGacha(r1.state, 1, fixedLow);
  assert.equal(r2.ok, true);
  assert.equal(r2.state.tickets, 1);

  const r3 = spinGacha(r2.state, 1, fixedLow);
  assert.equal(r3.ok, true);
  assert.equal(r3.state.tickets, 0);
  assert.equal(r3.results[0].tier, 'gold', 'pity guarantees a Gold room decor or outfit on 3rd free ticket');
  assert.equal(r3.state.gachaPity, 0);

  // Immediately equip won gold prize into the room!
  const won = r3.results[0];
  const eq = equipDecor(r3.state, won.slot, won.decorId);
  assert.equal(eq.ok, true);
  assert.equal(eq.state.equippedDecor[won.slot], won.decorId);

  // With 0 tickets, falls back cleanly to main-game Coins (60 coins single spin)
  const r4 = spinGacha(eq.state, 1, fixedLow);
  assert.equal(r4.ok, true);
  assert.equal(r4.costType, 'coins');
  assert.equal(r4.state.coins, eq.state.coins - 60);

  // Clearing a room slot leaves it cleanly bare
  if (won.slot !== 'outfit') {
    const cleared = equipDecor(r4.state, won.slot, null);
    assert.equal(cleared.ok, true);
    assert.equal(cleared.state.equippedDecor[won.slot], null);
  }
});

test('Tuanzi coin earn/spend flows directly through the main game mobile_collection_wallets ledger', () => {
  const db = new DatabaseSync(':memory:');
  const photos = [...new Set(MOBILE_COLLECTION_CATALOG.packs.flatMap(p => p.imageIds))]
    .map(id => ({ id, title: id, src: `/${id}.webp`, thumbSrc: `/${id}-t.webp` }));
  const collection = createMobileCollection({ db, photos });
  const owner = 'shared-player-001';
  const now = DEFAULT_START_TS;

  // 1. Main game puzzle completion credits the shared collection wallet
  collection.awardCoins(owner, 'completion:room-1', 150, now);
  assert.equal(collection.coinsOf(owner), 150);

  // 2. Tuanzi syncs directly from the main game wallet (no separate coin balance!)
  let state = syncWalletCoins(createInitialState(), collection.coinsOf(owner));
  assert.equal(state.coins, 150);

  // 3. Buying in Tuanzi shop spends directly from main game's mobile_collection_wallets
  const bought = buyItem(state, 'bento');
  assert.equal(bought.ok, true);
  assert.equal(bought.coinDelta, -45);
  assert.ok(bought.ledgerSource.startsWith('tuanzi:shop:bento:'));
  assert.equal(collection.spendCoins(owner, bought.ledgerSource, -bought.coinDelta, now + 1000), 45);
  assert.equal(collection.coinsOf(owner), 105);
  // Idempotent replay does not double-spend
  assert.equal(collection.spendCoins(owner, bought.ledgerSource, -bought.coinDelta, now + 2000), 0);
  assert.equal(collection.coinsOf(owner), 105);

  // 4. Developing a postcard credits directly back into the same main game wallet
  const dev = completePostcard(bought.state, bought.state.postcards[0].uid);
  assert.equal(dev.coinDelta, 30);
  assert.equal(collection.awardCoins(owner, dev.ledgerSource, dev.coinDelta, now + 3000), 30);
  assert.equal(collection.coinsOf(owner), 135);

  // 5. Spending more than main game wallet balance is rejected cleanly with COINS_INSUFFICIENT
  assert.throws(
    () => collection.spendCoins(owner, 'tuanzi:gacha:5:overdraft', 280, now + 4000),
    err => err.code === 'COINS_INSUFFICIENT' && err.status === 409,
  );
  assert.equal(collection.coinsOf(owner), 135);
  db.close();
});

test('6 hand-painted storybook room scenes auto-resolve by season/weather and support manual switching', () => {
  assert.equal(ROOM_SCENES.length, 6);

  // Spring morning -> spring-sakura
  const springState = createInitialState(Date.parse('2026-04-08T09:30:00+08:00'));
  assert.equal(getDerivedView(springState).activeSceneId, 'spring-sakura');

  // Summer afternoon -> sunset-veranda; Summer evening -> summer-firefly
  const summerDay = createInitialState(Date.parse('2026-07-15T16:30:00+08:00'));
  assert.equal(getDerivedView(summerDay).activeSceneId, 'sunset-veranda');
  const summerNight = createInitialState(Date.parse('2026-07-15T20:30:00+08:00'));
  assert.equal(getDerivedView(summerNight).activeSceneId, 'summer-firefly');

  // Manual override switches directly to any of the 6 scenes with matching default weather
  let s = createInitialState();
  s = setSceneOverride(s, 'rainy-alley');
  assert.equal(getDerivedView(s).activeSceneId, 'rainy-alley');
  assert.equal(getDerivedView(s).weather, 'rain');

  s = setSceneOverride(s, 'sunset-veranda');
  assert.equal(getDerivedView(s).activeSceneId, 'sunset-veranda');

  s = setSceneOverride(s, 'auto');
  assert.equal(s.sceneOverride, null);
  assert.equal(getDerivedView(s).activeSceneId, 'autumn-day');
});

test('50 China travel postcards collect cleanly via travel synergies and track 6-region album milestones', () => {
  assert.equal(CHINA_POSTCARD_IDS.length, 50);
  assert.equal(new Set(CHINA_POSTCARD_IDS).size, 50);
  for (const id of CHINA_POSTCARD_IDS) {
    const p = POSTCARD_POOL[id];
    assert.ok(p?.isChina && p.province && p.city && p.postmark && p.hint && p.chinaRegion);
  }

  let s = createInitialState();
  const initialStats = getChinaCollectionStats(s);
  assert.equal(initialStats.collected, 1, 'starts with Hangzhou West Lake ready to develop');
  assert.equal(initialStats.developed, 0);

  // Packing Osmanthus Cake + Camera guides Tuanzi to Chengdu Bamboo Teahouse
  s = packBag(s, { food: 'osmanthus', tool: 'camera', wish: null });
  const sent = sendOffNow(s);
  assert.equal(sent.state.trip.cardId, 'cn-chengdu');
  const after = simulateTo(sent.state, sent.state.now + 15 * HOUR).state;
  const stats2 = getChinaCollectionStats(after);
  assert.equal(stats2.collected, 2);
  assert.ok(stats2.items.find(i => i.id === 'cn-chengdu')?.collected);
});

test('24-piece postcard completion unlocks 48-piece & main-game gallery, and all 5 rewarded ads respect daily caps', () => {
  let s = createInitialState();
  const hzUid = s.postcards[0].uid;

  // 1. 24-piece develop grants +30 coins, +1 ticket, and unlocks higher pieces / main gallery
  const dev24 = completePostcard(s, hzUid, 24);
  assert.equal(dev24.reward, 30);
  assert.equal(dev24.unlockedHigherPieces, true);
  assert.ok(dev24.state.unlockedMainGallery.includes('cn-hangzhou'));

  // 2. Completing unlocked 48-piece tier grants +50 bonus coins
  const dev48 = completePostcard(dev24.state, hzUid, 48);
  assert.equal(dev48.reward, 50);
  assert.ok(dev48.state.cleared48Postcards.includes('cn-hangzhou'));

  // 3. Ad P0: Puzzle double reward & Gacha free ticket
  const dbl = claimAdPuzzleDouble(dev48.state, hzUid, 30);
  assert.equal(dbl.ok, true);
  assert.equal(dbl.coinDelta, 30);
  assert.equal(getAdRemaining(dbl.state, 'puzzleDouble'), 2);

  const gAd = claimAdGachaTicket(dbl.state);
  assert.equal(gAd.ok, true);
  assert.equal(gAd.state.tickets, dbl.state.tickets + 1);
  assert.equal(getAdRemaining(gAd.state, 'gachaFree'), 2);

  // 4. Ad P1: China destination wish guarantees next trip goes to Harbin + Gugu express rush settles instantly
  const wished = claimAdChinaWish(gAd.state, 'cn-harbin');
  assert.equal(wished.ok, true);
  assert.equal(wished.state.nextGuaranteedCardId, 'cn-harbin');
  assert.equal(getAdRemaining(wished.state, 'chinaWish'), 0);
  assert.equal(claimAdChinaWish(wished.state, 'cn-beijing').ok, false, 'respects daily cap 1/day');

  const packed = packBag(wished.state, { food: 'onigiri', tool: null, wish: null });
  const sent = sendOffNow(packed);
  assert.equal(sent.state.trip.cardId, 'cn-harbin', 'guaranteed wish overrides default destination');

  const rushed = claimAdTripRush(sent.state);
  assert.equal(rushed.ok, true);
  assert.equal(rushed.state.status, 'home');
  assert.ok(rushed.state.postcards.some(c => c.templateId === 'cn-harbin'));

  // 5. Ad P2: Sill double fish snack
  const sillDbl = claimAdSillDouble(rushed.state);
  assert.equal(sillDbl.ok, true);
  assert.equal(sillDbl.gained, 4);
});

test('real-time clock initialization, monotonic advanceRealClock, trip countdown & Beijing day reset', () => {
  const realStart = Date.parse('2026-11-29T17:10:00+08:00');
  let s = createInitialState(realStart);
  assert.equal(s.now, realStart);
  assert.equal(s.adClaims.dayKey, '2026-11-29');
  assert.equal(beijingDayKey(realStart), '2026-11-29');
  assert.equal(s.postcards[0].cnDate, '十一月廿九');

  // Clock never goes backwards
  const back = advanceRealClock(s, realStart - 30 * 60 * 1000);
  assert.equal(back.changed, false);
  assert.equal(back.state.now, realStart);

  // Send Tuanzi out -> countdown reports live ETA & progress without spoiling exact city before postcard arrives
  s = packBag(s, { food: 'onigiri', tool: null, wish: null });
  const sent = sendOffNow(s);
  assert.equal(sent.departed, true);
  const cd0 = getTripCountdown(sent.state, realStart + 10 * 60 * 1000);
  assert.ok(cd0);
  assert.equal(cd0.cardSent, false);
  assert.ok(cd0.remainingReturnMs > 2 * HOUR);
  assert.match(cd0.etaLabel, /小时|分/);
  assert.equal(formatCountdownCn(75 * 1000), '1 分 15 秒');

  // Advance past postcardAt -> postcardArrived flag fires while Tuanzi is still on return leg
  const midRes = advanceRealClock(sent.state, sent.state.trip.postcardAt + 1000);
  assert.equal(midRes.changed, true);
  assert.equal(midRes.postcardArrived, true);
  assert.equal(midRes.returned, false);
  assert.equal(midRes.state.status, 'away');
  const cdMid = getTripCountdown(midRes.state, midRes.state.now);
  assert.equal(cdMid.cardSent, true);
  assert.match(cdMid.headline, /已寄回/);

  // Advance past returnAt -> returned flag fires & Tuanzi arrives home
  const homeRes = advanceRealClock(midRes.state, midRes.state.trip.returnAt + 1000);
  assert.equal(homeRes.changed, true);
  assert.equal(homeRes.returned, true);
  assert.equal(homeRes.state.status, 'home');
  assert.equal(getTripCountdown(homeRes.state), null);

  // Sill timer reports ms until next dried fish once claimed
  const claimed = claimSill(homeRes.state).state;
  const nextMs = getNextSillMs(claimed, claimed.now + 30 * 60 * 1000);
  assert.equal(nextMs, 2.5 * HOUR);

  // Authoritative server adClaims overwrite tampered local counts cleanly
  const synced = syncServerAdClaims(claimed, { dayKey: beijingDayKey(claimed.now), counts: { gachaFree: 3, chinaWish: 1 } });
  assert.equal(getAdRemaining(synced, 'gachaFree'), 0);
  assert.equal(getAdRemaining(synced, 'chinaWish'), 0);
  assert.equal(getAdRemaining(synced, 'tripRush'), 2);
  const forcedTicket = claimAdGachaTicket(synced, { skipCapCheck: true });
  assert.equal(forcedTicket.ok, true);
  assert.equal(forcedTicket.state.tickets, synced.tickets + 1);
});

test('workbench progress auto-save/resume, mobile tray anti-mistouch gesture, and loose cluster snapping', () => {
  // 1. Mobile tray scroll vs upward lift disambiguation
  assert.equal(classifyTrayGesture({ pointerType: 'touch', dx: 2, dy: 16, scrollDelta: 0, clientY: 650, trayTop: 580, trayCanScroll: true }), 'scroll');
  assert.equal(classifyTrayGesture({ pointerType: 'touch', dx: 0, dy: -6, scrollDelta: 8, clientY: 640, trayTop: 580, trayCanScroll: true }), 'scroll');
  assert.equal(classifyTrayGesture({ pointerType: 'touch', dx: 3, dy: -18, scrollDelta: 0, clientY: 610, trayTop: 580, trayCanScroll: true }), 'lift');
  assert.equal(classifyTrayGesture({ pointerType: 'touch', dx: 2, dy: -10, scrollDelta: 0, clientY: 575, trayTop: 580, trayCanScroll: true }), 'lift');
  assert.equal(classifyTrayGesture({ pointerType: 'mouse', dx: 5, dy: 1, scrollDelta: 0, clientY: 640, trayTop: 580, trayCanScroll: true }), 'lift');

  // 2. Loose piece-to-piece cluster merge detection
  const pw = 60, ph = 60;
  const p0 = { id: 0, row: 0, col: 0, zone: 'table', groupId: 0, x: 100, y: 300 };
  const p1 = { id: 1, row: 0, col: 1, zone: 'table', groupId: 1, x: 168, y: 305 }; // 8px right, 5px down from exact (160,300)
  const pFar = { id: 2, row: 0, col: 2, zone: 'table', groupId: 2, x: 320, y: 300 };
  const merge = findClusterMerge([p1], [p0, p1, pFar], pw, ph, 22);
  assert.ok(merge, 'adjacent loose pieces within tolerance must snap');
  assert.equal(merge.anchorPiece.id, 0);
  assert.equal(merge.shiftX, -8);
  assert.equal(merge.shiftY, -5);
  assert.equal(findClusterMerge([pFar], [p0, p1, pFar], pw, ph, 22), null, 'far pieces must not snap');

  // 3. Workbench progress persistence & automatic clearing on completion
  let s = createInitialState();
  const uid = s.postcards[0].uid;
  assert.equal(getWorkbenchProgress(s, uid, 24), null);
  s = saveWorkbenchProgress(s, uid, 24, {
    lockedIds: [0, 1, 6],
    tablePieces: [
      { id: 2, rx: 1.5, ry: 4.2, groupId: 2 },
      { id: 3, rx: 2.5, ry: 4.2, groupId: 2 },
    ],
    freeHintUsed: true,
  });
  const saved = getWorkbenchProgress(s, uid, 24);
  assert.deepEqual(saved.lockedIds, [0, 1, 6]);
  assert.equal(saved.tablePieces.length, 2);
  assert.equal(saved.tablePieces[0].groupId, saved.tablePieces[1].groupId);
  assert.equal(saved.freeHintUsed, true);

  // Completing the postcard automatically clears its saved workbench breakpoint
  const done = completePostcard(s, uid, 24);
  assert.equal(getWorkbenchProgress(done.state, uid, 24), null);
  assert.equal(getWorkbenchProgress(clearWorkbenchProgress(s, uid, 24), uid, 24), null);
});

test('applyMainGameInboxItems credits tickets, logs expedition boosts, adds visitor thank-you memories, and deduplicates replays', () => {
  const base = createInitialState();
  const baseTickets = base.tickets || 0;
  const items = [
    {
      id: 101,
      kind: 'trip_boost',
      mode: 'expedite',
      boostMs: 3600000,
      tickets: 0,
      roomTitle: '秋日书桌',
      createdAt: base.now + 60000,
    },
    {
      id: 102,
      kind: 'trip_boost',
      mode: 'ticket',
      boostMs: 0,
      tickets: 1,
      roomTitle: '湖畔小屋',
      createdAt: base.now + 120000,
    },
    {
      id: 103,
      kind: 'guest_thanks',
      mode: 'guest_thanks',
      coins: 15,
      tickets: 1,
      guestName: '小橘猫',
      cardId: 'cn-hangzhou',
      cardTitle: '杭州 · 西湖秋月',
      pieces: 108,
      createdAt: base.now + 180000,
    },
  ];

  const first = applyMainGameInboxItems(base, items);
  assert.equal(first.changed, true);
  assert.deepEqual(first.claimedIds, [101, 102, 103]);
  assert.equal(first.totalTickets, 2);
  assert.equal(first.totalCoins, 15);
  assert.equal(first.expeditedCount, 1);
  assert.equal(first.guestNotes.length, 1);
  assert.equal(first.state.tickets, baseTickets + 2);
  assert.equal(first.state.memories[0].id, 'mem-guest-103');
  assert.match(first.state.memories[0].title, /小橘猫/);
  assert.match(first.state.memories[0].summary, /杭州 · 西湖秋月/);
  assert.match(first.summaryToast, /小橘猫/);
  assert.match(first.summaryToast, /提速 1 小时/);

  // Replaying the exact same inbox items is strictly idempotent (no duplicate tickets or memories)
  const replay = applyMainGameInboxItems(first.state, items);
  assert.equal(replay.changed, false);
  assert.equal(replay.totalTickets, 0);
  assert.equal(replay.state.tickets, first.state.tickets);
  assert.equal(replay.state.memories.filter(m => m.id === 'mem-guest-103').length, 1);
});

test('6-region China milestones unlock & claim idempotently, bag forecast steers destinations, and 4-step onboarding advances cleanly', () => {
  // 1. Fresh state onboarding starts at step 1 (sill), advances through mailbox -> bag -> gacha -> null
  let s = createInitialState();
  assert.equal(getOnboardingCue(s)?.target, 'sill');
  s = claimSill(s).state;
  assert.equal(getOnboardingCue(s)?.target, 'mailbox');
  s = completePostcard(s, s.postcards[0].uid, 24).state;
  assert.equal(getOnboardingCue(s)?.target, 'bag');
  s = packBag(s, { food: 'onigiri', tool: 'camera', wish: null });
  s = sendOffNow(s).state;
  assert.equal(getOnboardingCue(s)?.target, 'gacha');
  const dismissed = dismissOnboarding(s);
  assert.equal(getOnboardingCue(dismissed), null);

  // 2. Bag route forecast reacts to empty bag, food affinity, synergy combo, and wish override
  const emptyFc = getBagRouteForecast(createInitialState(), { food: null, tool: null, wish: null });
  assert.equal(emptyFc.mode, 'empty');
  const osmFc = getBagRouteForecast(createInitialState(), { food: 'osmanthus', tool: null, wish: null });
  assert.equal(osmFc.mode, 'forecast');
  assert.ok(osmFc.regions.length >= 1 && osmFc.previewCities.length >= 1);
  assert.match(osmFc.durationLabel, /8~14/);
  const synFc = getBagRouteForecast(createInitialState(), { food: 'osmanthus', tool: 'camera', wish: null });
  assert.equal(synFc.mode, 'synergy');
  assert.match(synFc.headline, /成都/);
  const wishState = { ...createInitialState(), nextGuaranteedCardId: 'cn-beijing' };
  const wishFc = getBagRouteForecast(wishState, { food: 'onigiri', tool: null, wish: null });
  assert.equal(wishFc.mode, 'wish_guaranteed');
  assert.match(wishFc.headline, /故宫/);

  // 3. 6-region milestones track collected counts, light up claimables, award coins/tickets, and block duplicate claims
  let mState = createInitialState();
  assert.equal(getTotalClaimableMilestones(mState).total, 0);
  // Add 2 more Jiangnan cities (already has cn-hangzhou -> 3 Jiangnan & 3 total!)
  mState.postcards.push(
    { uid: 'pc-sz', templateId: 'cn-suzhou', arrivedAt: mState.now, read: true, developed: true },
    { uid: 'pc-nj', templateId: 'cn-nanjing', arrivedAt: mState.now, read: true, developed: true },
  );
  const summary = getTotalClaimableMilestones(mState);
  assert.equal(summary.byRegion.jiangnan, 1);
  assert.equal(summary.byRegion.all, 1);
  assert.equal(summary.total, 2);

  const jnView = getChinaRegionMilestones(mState, 'jiangnan');
  assert.equal(jnView.collected, 3);
  assert.equal(jnView.total, 9);
  assert.equal(jnView.tiers[0].claimable, true);
  assert.equal(jnView.tiers[1].claimable, false);

  const coinsBefore = mState.coins;
  const ticketsBefore = mState.tickets;
  const claimed = claimChinaRegionMilestone(mState, 'jiangnan:3');
  assert.equal(claimed.ok, true);
  assert.equal(claimed.coins, 40);
  assert.equal(claimed.tickets, 1);
  assert.equal(claimed.ledgerSource, 'tuanzi:milestone:jiangnan:3');
  assert.equal(claimed.state.coins, coinsBefore + 40);
  assert.equal(claimed.state.tickets, ticketsBefore + 1);

  // Duplicate claim is blocked cleanly
  const dup = claimChinaRegionMilestone(claimed.state, 'jiangnan:3');
  assert.equal(dup.ok, false);
  // Locked tier (9/9) is blocked cleanly
  const locked = claimChinaRegionMilestone(claimed.state, 'jiangnan:9');
  assert.equal(locked.ok, false);
});

test('Tuanzi interactive poses: zoned petting classifier, daily idle variety, and free feather-wand playtime bonus', () => {
  // 1. Zoned petting classifies head, tail poke, and belly rub accurately
  assert.equal(classifyPetZone(0.35, 0.30, 'nap'), 'head');
  assert.equal(classifyPetZone(0.84, 0.62, 'nap'), 'tail');
  assert.equal(classifyPetZone(0.14, 0.55, 'purr'), 'tail');
  assert.equal(classifyPetZone(0.55, 0.50, 'belly'), 'belly');

  // 2. Daily idle posture sleeps late at night and rotates across stretch/groom/nap during daytime
  const s = createInitialState(Date.parse('2026-11-30T23:30:00+08:00'));
  assert.equal(getHomeIdlePose(s, s.now), 'nap');
  const daytimePoses = new Set();
  for (let slot = 0; slot < 6; slot++) {
    daytimePoses.add(getHomeIdlePose(s, Date.parse('2026-11-30T09:00:00+08:00') + slot * 10 * 60 * 1000));
  }
  assert.ok(daytimePoses.has('stretch') && daytimePoses.has('groom') && daytimePoses.has('nap'));

  // 3. Free feather-wand playtime awards bonus +1 dried fish once on 3rd play per Beijing day
  let st = createInitialState(Date.parse('2026-11-30T14:00:00+08:00'));
  const startFish = st.inventory.fish;
  const p1 = playWithWand(st);
  assert.equal(p1.ok, true);
  assert.equal(p1.bonusFish, 0);
  assert.equal(p1.dayCount, 1);
  const p2 = playWithWand(p1.state);
  assert.equal(p2.bonusFish, 0);
  const p3 = playWithWand(p2.state);
  assert.equal(p3.bonusFish, 1);
  assert.equal(p3.state.inventory.fish, startFish + 1);
  // 4th play same day still works for fun, no duplicate bonus fish
  const p4 = playWithWand(p3.state);
  assert.equal(p4.ok, true);
  assert.equal(p4.bonusFish, 0);
  assert.equal(p4.state.inventory.fish, startFish + 1);

  // Away Tuanzi cannot play wand
  const away = sendOffNow(packBag(p4.state, { food: 'onigiri', tool: null, wish: null })).state;
  assert.equal(playWithWand(away).ok, false);
});

test('2-screen wide room supports free-mix decor across all 5 seasons, postcard wall framing, and legacy state migration', () => {
  // 1. All 5 indoor seasonal scenes use the 2-screen wide layout and preserve customizable decor
  const wideScenes = ROOM_SCENES.filter(s => s.layout === 'wide');
  assert.equal(wideScenes.length, 5);
  assert.ok(wideScenes.every(s => s.supportsDecor === true));

  // 2. Free-mix bookshelf placement moves unique item cleanly between bays without duplication
  let s = createInitialState();
  assert.equal(s.equippedDecor.shelf1L, 's1l-teapot');
  assert.equal(isDecorAllowedInSlot('shelf4R', 's1l-teapot'), true);
  const moved = equipDecor(s, 'shelf4R', 's1l-teapot');
  assert.equal(moved.ok, true);
  assert.equal(moved.state.equippedDecor.shelf4R, 's1l-teapot');
  assert.equal(moved.state.equippedDecor.shelf1L, null, 'moving unique shelf item vacates old bay cleanly');

  // 3. Postcard wall blocks undeveloped postcards, hangs developed China postcards, and moves between frames cleanly
  const blocked = equipWallPostcard(moved.state, 'wallFrame2', 'cn-hangzhou');
  assert.equal(blocked.ok, false, 'undeveloped postcard cannot be framed yet');
  const hzUid = moved.state.postcards.find(c => c.templateId === 'cn-hangzhou').uid;
  const devState = completePostcard(moved.state, hzUid, 24).state;
  const framed = equipWallPostcard(devState, 'wallFrame2', 'cn-hangzhou');
  assert.equal(framed.ok, true);
  assert.equal(framed.state.wallPostcards.wallFrame2, 'cn-hangzhou');
  const shifted = equipWallPostcard(framed.state, 'wallFrame3', 'cn-hangzhou');
  assert.equal(shifted.ok, true);
  assert.equal(shifted.state.wallPostcards.wallFrame3, 'cn-hangzhou');
  assert.equal(shifted.state.wallPostcards.wallFrame2, null);
  const cleared = equipWallPostcard(shifted.state, 'wallFrame3', null);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.state.wallPostcards.wallFrame3, null);

  // 4. Legacy v4 save without rugs/cushions/wallPostcards upgrades gracefully without clobbering existing choices
  const legacy = {
    version: 4,
    ownedDecor: ['win-teru', 's1l-teapot', 'outfit-default'],
    equippedDecor: { desk: null, window: 'win-teru', shelf1L: null, outfit: 'outfit-default' },
    postcards: [{ uid: 'pc-1', templateId: 'grandma-shop', developed: true }],
  };
  const upgraded = normalizeWideRoomState(legacy);
  assert.equal(upgraded.equippedDecor.shelf1L, null, 'preserves explicit player-cleared null slot');
  assert.equal(upgraded.equippedDecor.centerRug, 'rug-tapestry');
  assert.equal(upgraded.equippedDecor.cushion, 'cushion-floral');
  assert.equal(upgraded.wallPostcards.wallFrame1, 'grandma-shop');
  assert.ok(upgraded.ownedDecor.includes('rug-tapestry') && upgraded.ownedDecor.includes('cushion-floral'));
});

test('30 new travel items (14 foods, 12 tools, 13 wishes), synergy routing, halfway postcard delivery, and empty-bag stroll', () => {
  // 1. Exact catalog counts: 4+10=14 foods, 2+10=12 tools, 3+10=13 wishes
  assert.equal(FOOD_ITEM_IDS.length, 14);
  assert.equal(TOOL_ITEM_IDS.length, 12);
  assert.equal(WISH_ITEM_IDS.length, 13);
  assert.ok(SYNERGIES.length >= 20);

  // 2. Shop purchase works for new foods, permanent tools, and permanent wishes (and blocks duplicate permanents)
  let s = syncWalletCoins(createInitialState(), 2000);
  const bFood = buyItem(s, 'food-nang');
  assert.equal(bFood.ok, true);
  assert.equal(bFood.state.inventory['food-nang'], 1);
  const bTool = buyItem(bFood.state, 'tool-compass');
  assert.equal(bTool.ok, true);
  assert.equal(buyItem(bTool.state, 'tool-compass').ok, false, 'permanent tool cannot be bought twice');
  const bWish = buyItem(bTool.state, 'wish-snowflake');
  assert.equal(bWish.ok, true);
  assert.equal(buyItem(bWish.state, 'wish-snowflake').ok, false, 'permanent wish cannot be bought twice');

  // 3. New synergy combo (芝麻烤馕 + 黄铜老罗盘 -> 敦煌) steers forecast & actual trip cleanly
  const packedSyn = packBag(bWish.state, { food: 'food-nang', tool: 'tool-compass', wish: null });
  const fcSyn = getBagRouteForecast(packedSyn, packedSyn.pack);
  assert.equal(fcSyn.mode, 'synergy');
  assert.match(fcSyn.headline, /敦煌/);
  const sentSyn = sendOffNow(packedSyn);
  assert.equal(sentSyn.departed, true);
  assert.equal(sentSyn.isEmptyBag, false);
  assert.equal(sentSyn.state.trip.cardId, 'cn-dunhuang');

  // Postcard stays unsent before 52% mark, arrives at 52% mark while still away, returns home at 100%
  const beforeHalf = advanceRealClock(sentSyn.state, sentSyn.state.trip.postcardAt - 5000);
  assert.equal(beforeHalf.postcardArrived, false);
  assert.equal(beforeHalf.state.trip.cardSent, false);
  const atHalf = advanceRealClock(beforeHalf.state, sentSyn.state.trip.postcardAt + 5000);
  assert.equal(atHalf.postcardArrived, true);
  assert.equal(atHalf.returned, false);
  assert.equal(atHalf.state.status, 'away');
  assert.ok(atHalf.state.postcards.some(c => c.templateId === 'cn-dunhuang'));
  const returned = advanceRealClock(atHalf.state, atHalf.state.trip.returnAt + 5000);
  assert.equal(returned.returned, true);
  assert.equal(returned.state.status, 'home');
  assert.ok(returned.state.souvenirs.length >= 1, 'packed food trip brings back shelf souvenir');

  // 4. New wish alone with any food steers directly to its target region/city (水晶雪花挂坠 -> 哈尔滨)
  const packedWish = packBag(returned.state, { food: 'onigiri', tool: null, wish: 'wish-snowflake' });
  const sentWish = sendOffNow(packedWish);
  assert.equal(sentWish.state.trip.cardId, 'cn-harbin');
  const afterWish = advanceRealClock(sentWish.state, sentWish.state.trip.returnAt + 5000).state;
  assert.ok(afterWish.postcards.some(c => c.templateId === 'cn-harbin'));

  // 5. Empty-bag stroll departs cleanly for 1.5~2.5h, still sends a surprise postcard halfway, grants lighter bond XP (+12) and no rare souvenir
  const emptyStart = createInitialState();
  const emptyFc = getBagRouteForecast(emptyStart, { food: null, tool: null, wish: null });
  assert.equal(emptyFc.mode, 'empty');
  assert.match(emptyFc.durationLabel, /1\.5~2\.5/);
  const sentEmpty = sendOffNow(emptyStart);
  assert.equal(sentEmpty.departed, true);
  assert.equal(sentEmpty.isEmptyBag, true);
  assert.equal(sentEmpty.state.trip.isEmptyBag, true);
  assert.equal(sentEmpty.state.trip.souvenirId, null, 'empty-bag stroll does not drop rare shelf souvenir');
  const emptyDurHours = (sentEmpty.state.trip.returnAt - sentEmpty.state.trip.departedAt) / HOUR;
  assert.ok(emptyDurHours >= 1.49 && emptyDurHours <= 2.51, `empty-bag duration ${emptyDurHours}h in 1.5~2.5h`);
  const emptyHalf = advanceRealClock(sentEmpty.state, sentEmpty.state.trip.postcardAt + 2000);
  assert.equal(emptyHalf.postcardArrived, true, 'empty-bag stroll still sends back a surprise postcard at halfway');
  const emptyHome = advanceRealClock(emptyHalf.state, emptyHalf.state.trip.returnAt + 2000);
  assert.equal(emptyHome.returned, true);
  assert.equal(emptyHome.state.status, 'home');
  assert.equal(emptyHome.state.souvenirs.length, 0, 'empty-bag stroll brings no shelf souvenir');
});
