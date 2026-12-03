// 「团子去旅行 2.0」手作绘本可玩交互原型主控制器
import {
  AD_PLACEMENTS, CHINA_POSTCARD_IDS, CHINA_REGIONS, DAY, DECOR_ITEMS, DECOR_SLOTS, DECOR_SLOT_MAP, FOOD_ITEM_IDS, GACHA_CONFIG, HOUR,
  ITEMS, NPCS, PET_WHISPERS, POSTCARD_POOL, ROOM_SCENES, ROOM_SCENE_MAP, SOUVENIRS, TOOL_ITEM_IDS, WALL_FRAME_SLOT_IDS, WISH_ITEM_IDS,
} from './catalog.js';
import {
  advanceRealClock, applyMainGameInboxItems, buyItem, claimAdChinaWish, claimAdGachaTicket, claimAdPuzzleDouble, claimAdPuzzleHint,
  claimAdSillDouble, claimAdTripRush, claimChinaRegionMilestone, claimReunionGift, claimSill, classifyPetZone, clearDust, clearWorkbenchProgress, completePostcard, createInitialState,
  dismissOnboarding, equipDecor, equipWallPostcard, feedSnack, getAdRemaining, getBagRouteForecast, getChinaCollectionStats, getChinaRegionMilestones, getDerivedView, getHomeIdlePose, getNextSillMs, getOnboardingCue, getSillPortions, getTotalClaimableMilestones, getTripCountdown,
  getWorkbenchProgress, isDecorAllowedInSlot, normalizeWideRoomState, packBag, playWithWand, replyLetter, saveWorkbenchProgress, sendOffNow, setSceneOverride, setTreatDish, simulateTo, spinGacha,
  syncServerAdClaims, syncWalletCoins, togglePantrySlot,
} from './engine.js';
import { NookAtmosphere } from './particles.js';
import { sound } from './audio.js';
import { PUZZLE_TIERS, mountWorkbenchPuzzle } from './puzzle.js';

const STORAGE_KEY = 'jigsaw:tuanzi-v2-prototype:v4';
const urlParams = new URLSearchParams(location.search);

function resolveHostBridge() {
  try {
    return window.__JIGSAW_TUANZI_BRIDGE__ || (window.parent && window.parent !== window ? window.parent.__JIGSAW_TUANZI_BRIDGE__ : null) || null;
  } catch {
    return null;
  }
}
const hostBridge = resolveHostBridge();
const isEmbedMode = urlParams.get('embed') === '1' || Boolean(hostBridge);
if (isEmbedMode) {
  document.body.classList.add('embed-mode');
  if (hostBridge?.wallet && !window.jigsawWallet) window.jigsawWallet = hostBridge.wallet;
  if (hostBridge?.rewardedAd && !window.jigsawRewardedAd) window.jigsawRewardedAd = hostBridge.rewardedAd;
  if (hostBridge?.host && !window.jigsawHost) window.jigsawHost = hostBridge.host;
}

const LOCAL_STARTER_POSTCARDS = new Set(['cn-hangzhou.webp']);
const prefetchedPostcardUrls = new Set();

function postcardFilename(tplOrSrc) {
  const raw = typeof tplOrSrc === 'string' ? tplOrSrc : (tplOrSrc?.src || '');
  const m = /assets\/postcards\/(?:thumbs\/)?([a-z0-9-]+\.webp)$/i.exec(raw);
  return m ? m[1] : '';
}

/** 轻量 320×214 缩略图（永远随包本地秒开，用于 50 张华夏集与列表） */
function resolvePostcardThumbUrl(tplOrSrc) {
  const file = postcardFilename(tplOrSrc);
  if (!file) return typeof tplOrSrc === 'string' ? tplOrSrc : (tplOrSrc?.src || '');
  return `./assets/postcards/thumbs/${file}`;
}

/** 高清 1536×1024 原图（仅在点开拼图/大图详情时从服务端 assetBase 按需懒加载，新手首张杭州仍本地秒开） */
function resolvePostcardFullUrl(tplOrSrc) {
  const file = postcardFilename(tplOrSrc);
  if (!file) return typeof tplOrSrc === 'string' ? tplOrSrc : (tplOrSrc?.src || '');
  if (LOCAL_STARTER_POSTCARDS.has(file) || !hostBridge?.assetBase) {
    return `./assets/postcards/${file}`;
  }
  return `${String(hostBridge.assetBase).replace(/\/$/, '')}/tuanzi-v2/postcards/${file}`;
}

function prefetchPostcardFull(tpl) {
  const url = resolvePostcardFullUrl(tpl);
  if (!url || prefetchedPostcardUrls.has(url)) return;
  prefetchedPostcardUrls.add(url);
  try {
    const pre = new Image();
    pre.crossOrigin = 'anonymous';
    pre.decoding = 'async';
    pre.src = url;
  } catch {}
}

let cloudSyncTimer = 0;
let localEditEpoch = 0;
let serverClockOffset = 0; // serverNow - Date.now()
let clockAuthoritative = false;
let debugTimeShiftMs = 0; // standalone prototype debug-dock manual offset only (always 0 in embed mode)
let lastLiveTickAt = 0;
let lastHostClockRefreshAt = 0;
let handlingClockConflict = false;
const hasUrlDemo = Boolean(urlParams.get('demo'));

function calibrateServerClock(serverNow) {
  if (typeof serverNow === 'number' && Number.isFinite(serverNow) && serverNow > 0) {
    serverClockOffset = serverNow - Date.now();
    clockAuthoritative = true;
  }
}

function getLiveNow() {
  const base = Date.now() + serverClockOffset;
  return isEmbedMode ? base : base + debugTimeShiftMs;
}

function handleCloudSyncResult(res) {
  if (typeof res?.serverNow === 'number') calibrateServerClock(res.serverNow);
  if (res?.adClaims) {
    state = syncServerAdClaims(state, res.adClaims);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
  }
}

function handleCloudSyncError(err) {
  const code = err?.code;
  if ((code === 'TUANZI_CLOCK_SKEW' || code === 'TUANZI_CLOCK_ROLLBACK') && !handlingClockConflict) {
    handlingClockConflict = true;
    if (typeof err?.serverNow === 'number') calibrateServerClock(err.serverNow);
    showToast('已按服务器权威时间校准小窝时钟');
    void hydrateFromHostCloud().finally(() => { handlingClockConflict = false; });
  }
}

function reportHostSummary(nextState) {
  if (!hostBridge?.reportSummary || !nextState) return;
  try {
    const china = getChinaCollectionStats(nextState);
    const unread = (nextState.postcards || []).filter(c => !c.read).length + (nextState.letters || []).filter(l => !l.read).length;
    const isAway = nextState.status === 'away' && Boolean(nextState.trip);
    hostBridge.reportSummary({
      collected: china.collected,
      total: china.total,
      developed: china.developed,
      unread,
      pendingInboxCount: 0,
      guestThanksCount: 0,
      isAway,
      returnAt: isAway ? (nextState.trip.returnAt || null) : null,
      postcardAt: isAway ? (nextState.trip.postcardAt || null) : null,
      coins: nextState.coins,
    });
  } catch {}
}

function flushCloudStateNow(nextState) {
  if (!hostBridge?.saveState || !nextState) return Promise.resolve(false);
  clearTimeout(cloudSyncTimer);
  cloudSyncTimer = 0;
  try {
    return Promise.resolve(hostBridge.saveState(nextState))
      .then(res => { handleCloudSyncResult(res); return true; })
      .catch(err => { handleCloudSyncError(err); return false; });
  } catch {
    return Promise.resolve(false);
  }
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.version === 4) {
        const migrated = normalizeWideRoomState(parsed);
        if (!isEmbedMode && !hasUrlDemo) {
          if (migrated.debugManualClock) {
            debugTimeShiftMs = (migrated.now || Date.now()) - Date.now();
            return migrated;
          }
          const nowMs = Date.now();
          if (migrated.now < nowMs && nowMs - migrated.now < 365 * DAY) {
            return advanceRealClock(migrated, nowMs).state;
          }
        }
        return migrated;
      }
    }
  } catch {}
  return createInitialState(hasUrlDemo ? undefined : Date.now());
}

function saveState(nextState) {
  localEditEpoch += 1;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState)); } catch {}
  reportHostSummary(nextState);
  if (hostBridge?.saveState) {
    clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(() => {
      cloudSyncTimer = 0;
      void Promise.resolve(hostBridge.saveState(nextState))
        .then(handleCloudSyncResult)
        .catch(handleCloudSyncError);
    }, 700);
  }
}

let state = loadState();
let walletMeta = { linked: Boolean(hostBridge), owner: '', linkedMainProfile: Boolean(hostBridge) };
let activeScreen = 'nook'; // 'nook' | 'bag' | 'gacha' | 'reunion' | 'mailbox' | 'shop' | 'scrapbook'

function applyClockCatchupResult(res, { animate = true } = {}) {
  if (!res?.changed) return false;
  state = res.state;
  saveState(state);
  if (animate && activeScreen === 'nook' && !decorMode) {
    if (res.reunionTriggered) {
      reunionPageIdx = 0;
      sound.windchime();
      atmosphere.spawnBurst(195, 520, 'reunion');
      showToast(`时光流转了 ${state.reunion.awayDays} 天，小窝已悄悄改变`);
    } else if (res.returned) {
      playReturnAnimation();
    } else if (res.postcardArrived) {
      sound.fishChime();
      showToast('叮咚！团子从旅途中寄回了一张新明信片，快去信箱看看吧');
    }
  }
  renderAll();
  return true;
}

async function hydrateFromHostCloud() {
  if (!hostBridge?.loadState) return;
  const startEpoch = localEditEpoch;
  try {
    const remote = await hostBridge.loadState();
    lastHostClockRefreshAt = Date.now();
    calibrateServerClock(remote?.serverNow);
    const authNow = getLiveNow();
    let needsSync = false;

    // 若拉取云端存档期间玩家已做了本地交互，绝不用旧云端存档覆盖玩家刚刚的操作
    if (localEditEpoch === startEpoch) {
      if (remote?.state && remote.state.version === 4) {
        state = normalizeWideRoomState(remote.state);
        // 防御历史演示存档落在未来时间（> authNow + 2min）：重置基准到服务器当前时间
        if (typeof state.now === 'number' && state.now > authNow + 2 * 60 * 1000) {
          state = { ...state, now: authNow, lastActiveAt: authNow, lastSimAt: authNow };
          needsSync = true;
        } else {
          const catchup = advanceRealClock(state, authNow);
          if (catchup.changed) {
            state = catchup.state;
            needsSync = true;
            if (catchup.returned) setTimeout(() => playReturnAnimation(), 260);
            else if (catchup.postcardArrived) setTimeout(() => { sound.fishChime(); showToast('团子在旅途中寄回了一张新明信片！'); }, 260);
          }
        }
      } else {
        // 新玩家在主游戏首次进入：直接按服务器真实日期与四季开启小窝
        state = createInitialState(authNow);
        needsSync = true;
      }
    }

    if (remote?.adClaims) {
      state = syncServerAdClaims(state, remote.adClaims);
    }
    if (typeof remote?.coins === 'number') {
      walletMeta = { linked: true, owner: remote.owner || 'host', linkedMainProfile: true };
      state = syncWalletCoins(state, remote.coins);
    }
    let inboxClaimIds = [];
    let inboxToast = '';
    if (Array.isArray(remote?.pendingInbox) && remote.pendingInbox.length > 0) {
      const applied = applyMainGameInboxItems(state, remote.pendingInbox);
      state = applied.state;
      inboxClaimIds = applied.claimedIds;
      inboxToast = applied.summaryToast;
      if (applied.changed) needsSync = true;
    }
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
    reportHostSummary(state);
    renderAll();
    if (inboxToast) {
      setTimeout(() => {
        sound.windchime();
        showToast(inboxToast, 4200);
      }, 360);
    }
    let syncedOk = true;
    if (needsSync) {
      syncedOk = await flushCloudStateNow(state);
    }
    if (syncedOk && inboxClaimIds.length > 0 && hostBridge?.claimInbox) {
      try {
        await hostBridge.claimInbox(inboxClaimIds);
      } catch {}
    }
  } catch {}
}

/** 直接读写主游戏统一金币钱包（host 注入 window.jigsawWallet 或本地 /api/mobile/wallet -> mobile_collection_wallets） */
async function refreshMainWallet() {
  try {
    if (window.jigsawWallet?.read) {
      const data = await window.jigsawWallet.read();
      calibrateServerClock(data?.serverNow);
      if (typeof data?.coins === 'number') {
        walletMeta = { linked: true, owner: data.owner || 'host', linkedMainProfile: true };
        state = syncWalletCoins(state, data.coins);
        saveState(state);
        renderAll();
      }
      return;
    }
    const resp = await fetch('/api/mobile/wallet', { cache: 'no-store' });
    if (!resp.ok) return;
    const data = await resp.json();
    calibrateServerClock(data?.serverNow);
    if (data?.ok && typeof data.coins === 'number') {
      walletMeta = { linked: true, owner: data.owner || '', linkedMainProfile: Boolean(data.linkedMainProfile) };
      state = syncWalletCoins(state, data.coins);
      saveState(state);
      renderAll();
    }
  } catch {}
}

async function pushMainWalletDelta(source, delta) {
  if (!source || !delta) return;
  try {
    if (window.jigsawWallet?.apply) {
      const data = await window.jigsawWallet.apply(source, delta);
      if (typeof data?.coins === 'number') {
        state = syncWalletCoins(state, data.coins);
        saveState(state);
        renderAll();
      }
      return;
    }
    const resp = await fetch('/api/mobile/wallet/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, delta }),
    });
    const data = await resp.json().catch(() => null);
    if (resp.ok && data?.ok && typeof data.coins === 'number') {
      walletMeta = { linked: true, owner: data.owner || walletMeta.owner, linkedMainProfile: Boolean(data.linkedMainProfile) };
      state = syncWalletCoins(state, data.coins);
      saveState(state);
      renderAll();
    } else if (resp.status === 409 && typeof data?.coins === 'number') {
      state = syncWalletCoins(state, data.coins);
      saveState(state);
      renderAll();
      showToast(data.message || '主游戏金币余额不足');
    }
  } catch {}
}
let decorMode = false;
let decorTab = 'left'; // 'scene' | 'left' | 'shelf' | 'floor' | 'wall' | 'outfit'
let selectedDecorSlot = 'desk'; // null or slot id
let decorNightPreview = false;
let gachaSpinning = false;
let lastGachaResults = null;
let bagSubTab = 'bag'; // 'bag' | 'pantry' | 'treat'
let bagItemCat = 'food'; // 'food' | 'tool' | 'wish'
let shopSubTab = 'food'; // 'food' | 'tool' | 'wish'
let mailSubTab = 'postcards'; // 'postcards' | 'letters'
let scrapSubTab = 'china'; // 'china' | 'overview' | 'souvenirs' | 'memories'
let chinaRegionFilter = 'all'; // 'all' | 'jiangnan' | 'southwest' | 'north' | 'coast'
let selectedPostcardUid = null;
let selectedLetterUid = null;
let activeWorkbench = null; // { uid, pieceCount, returnScreen, freeHintUsed, doubleClaimed, lastResult, api }
let reunionPageIdx = 0;
let animOverride = null; // 'departing' | 'returning' | 'roaming' | 'wave' | 'purr' | 'belly' | 'eat' | 'play' | 'grumpy' | null
let animTimer = 0;
let currentCatPose = 'nap';
let autoIdlePose = null;
let catRoamSpot = 'cushion'; // 'cushion' | 'window' | 'wall'
let catLifeTimer = 0;
let catFrameTimer = 0;
let catFrameKey = '';
let catBlinkTimer = 0;
let walkMotionRaf = 0;
let walkMotionToken = 0;
let petComboCount = 0;
let lastPetAt = 0;
let ribbonTimer = 0;
let toastTimer = 0;
let petIndex = 0;
let grumpyIndex = 0;
let wandIndex = 0;
let kneadIndex = 0;
let curiousIndex = 0;

// 2 屏全景宽屋水平滑动镜头控制状态
let wideScrollX = -1; // -1 表示首次进入自动居中客厅
let wideTargetX = null;
let wideVelocity = 0;
let widePanRaf = 0;
let wideDragSession = null;
let lastWideDragAt = 0;

const WIDE_ROAM_SPOTS = {
  cushion: { left: 46.8, bottom: 136, label: '客厅软坐垫' },
  window:  { left: 32.8, bottom: 146, label: '阳光窗边' },
  wall:    { left: 60.2, bottom: 136, label: '明信片展示墙前' },
};

/** 按当前窗边地/猫角是否摆有家具动态避让，确保团子散步停脚绝不遮挡阿胖或穿模猫爬架 */
function getWideRoamSpot(spotId, eq = state?.equippedDecor) {
  if (spotId === 'window') {
    return eq?.leftFloor
      ? { left: 32.8, bottom: 146, label: '阳光窗边' }
      : { left: 26.5, bottom: 150, label: '阳光窗边' };
  }
  if (spotId === 'wall') {
    return eq?.catCorner
      ? { left: 60.2, bottom: 136, label: '明信片展示墙前' }
      : { left: 69.5, bottom: 148, label: '明信片展示墙前' };
  }
  return WIDE_ROAM_SPOTS.cushion;
}

const CAT_POSE_SPRITES = {
  purr: './assets/cat/tuanzi-purr.webp',
  belly: './assets/cat/tuanzi-belly.webp',
  eat: './assets/cat/tuanzi-eat.webp',
  play: './assets/cat/tuanzi-play.webp',
  grumpy: './assets/cat/tuanzi-grumpy.webp',
  groom: './assets/cat/tuanzi-groom.webp',
  stretch: './assets/cat/tuanzi-stretch.webp',
  knead: './assets/cat/tuanzi-knead-1.webp',
  curious: './assets/cat/tuanzi-curious.webp',
  yawn: './assets/cat/tuanzi-yawn.webp',
  loaf: './assets/cat/tuanzi-loaf.webp',
  diary: './assets/cat/sheet-diary.webp',
  yarn: './assets/cat/sheet-yarn.webp',
  tea: './assets/cat/sheet-tea.webp',
  wave: './assets/cat/tuanzi-wave.webp',
  'floor-sit': './assets/cat/tuanzi-floor-sit.webp',
  'floor-peek': './assets/cat/tuanzi-floor-peek.webp',
  'floor-nap': './assets/cat/tuanzi-floor-nap.webp',
  'floor-groom': './assets/cat/tuanzi-floor-groom.webp',
};

// 12 套统一鼠尾草绿领巾、无坐垫 6 帧流畅手绘序列图（零镜像翻转、零坐垫抖动、全坐垫/全屋通用！）
const CAT_SHEET_SPECS = {
  nap:           { src: './assets/cat/sheet-nap.webp',     frames: 6, intervalMs: 460, wide: true },
  'floor-nap':   { src: './assets/cat/sheet-nap.webp',     frames: 6, intervalMs: 460, wide: true },
  loaf:          { src: './assets/cat/sheet-loaf.webp',    frames: 6, intervalMs: 520, wide: false },
  curious:       { src: './assets/cat/sheet-loaf.webp',    frames: 6, intervalMs: 450, wide: false },
  'floor-sit':   { src: './assets/cat/sheet-loaf.webp',    frames: 6, intervalMs: 520, wide: false },
  groom:         { src: './assets/cat/sheet-groom.webp',   frames: 6, intervalMs: 340, wide: false },
  'floor-groom': { src: './assets/cat/sheet-groom.webp',   frames: 6, intervalMs: 340, wide: false },
  knead:         { src: './assets/cat/sheet-knead.webp',   frames: 6, intervalMs: 280, wide: false },
  purr:          { src: './assets/cat/sheet-knead.webp',   frames: 6, intervalMs: 300, wide: false },
  eat:           { src: './assets/cat/sheet-eat.webp',     frames: 6, intervalMs: 270, wide: false },
  stretch:       { src: './assets/cat/sheet-stretch.webp', frames: 6, intervalMs: 390, wide: true },
  yawn:          { src: './assets/cat/sheet-stretch.webp', frames: 6, intervalMs: 390, wide: true },
  play:          { src: './assets/cat/sheet-play.webp',    frames: 6, intervalMs: 250, wide: true },
  diary:         { src: './assets/cat/sheet-diary.webp',   frames: 6, intervalMs: 430, wide: true },
  yarn:          { src: './assets/cat/sheet-yarn.webp',    frames: 6, intervalMs: 260, wide: true },
  tea:           { src: './assets/cat/sheet-tea.webp',     frames: 6, intervalMs: 450, wide: false },
  belly:         { src: './assets/cat/sheet-belly.webp',   frames: 6, intervalMs: 300, wide: true },
  'roam-right':  { src: './assets/cat/sheet-walk.webp',    frames: 6, intervalMs: 120, wide: true, flipX: false },
  'roam-left':   { src: './assets/cat/sheet-walk.webp',    frames: 6, intervalMs: 120, wide: true, flipX: true },
};

// 室外背蓝布包出行 / 回家序列（保留蓝色旅途小布包造型）
const CAT_POSE_CYCLES = {
  departing: {
    frames: [
      './assets/cat/tuanzi-walk-out-1.webp',
      './assets/cat/tuanzi-walk-out-2.webp',
      './assets/cat/tuanzi-walk-out-3.webp',
      './assets/cat/tuanzi-walk-out-2.webp',
    ],
    intervalMs: 165,
  },
  returning: {
    frames: ['./assets/cat/tuanzi-walk-in-1.webp', './assets/cat/tuanzi-walk-in-2.webp'],
    intervalMs: 180,
  },
};

const ALL_PRELOAD_CAT_SPRITES = [
  ...new Set([
    ...Object.values(CAT_SHEET_SPECS).map(s => s.src),
    './assets/cat/tuanzi-floor-peek.webp',
    './assets/cat/tuanzi-grumpy.webp',
    './assets/cat/tuanzi-wait.webp',
    './assets/cat/tuanzi-wave.webp',
    './assets/cat/tuanzi-walk-out-1.webp',
    './assets/cat/tuanzi-walk-out-2.webp',
    './assets/cat/tuanzi-walk-out-3.webp',
    './assets/cat/tuanzi-walk-in-1.webp',
    './assets/cat/tuanzi-walk-in-2.webp',
    './assets/cat/tuanzi-note.webp',
    './assets/decor/cushion-floral.webp',
    './assets/icons/feather-wand.webp',
  ]),
];

const DIARY_WHISPERS = [
  '嘘～我在小本本上圈下一站的路线呢，你猜我想去哪儿看风景？',
  '沙沙沙……把上次看见的晚霞和好吃的都记进旅行手账里啦！',
  '托着下巴想想……下次出门带什么口粮才能遇到新朋友呢？',
];
const YARN_WHISPERS = [
  '毛线球咕噜咕噜滚走啦！看我一爪子把它按住！',
  '咪呜！这团暖橘色的毛线球越拍越好玩，快别跑呀！',
  '抱住啦～软乎乎的毛线球滚来滚去好解压呀！',
];
const TEA_WHISPERS = [
  '呼——吹凉一点再喝，捧着热茶杯连肉垫都暖融融的～',
  '咕嘟一小口花茶，整个小窝都飘着暖暖的茶香呢。',
  '窗外起风的时候，还是缩在垫子上捧一杯热茶最幸福啦。',
];
const WAND_LIVE_WHISPERS = {
  left:   ['左边左边！别跑呀小羽毛～', '眼睛锁住左上方啦！看我左爪一扑！'],
  right:  ['嗖地飞到右边啦！接我一记闪电猫猫拳！', '右边晃得好快，我圆滚滚的身子都要跟过去啦！'],
  center: ['哇晃得好高！我站起来抓羽毛啦！', '叮铃铃——就在头顶，看我原地起跳！'],
  catch:  ['抓到啦抓到啦！今天陪我玩逗猫棒太开心啦！', '呼哧呼哧……小羽毛被我按住啦，再晃几下嘛！'],
};
let wandMode = false;
let wandRaf = 0;
let wandTargetX = 0;
let wandTargetY = 0;
let wandCurX = 0;
let wandCurY = 0;
let wandVx = 0;
let wandVy = 0;
let wandAngle = 0;
let wandExcitement = 0;
let wandLastSide = 'center';
let wandLastBellAt = 0;
let wandLastSparkAt = 0;
let wandLastWhisperAt = 0;
let wandCatchUntil = 0;
let wandPointerActive = false;
let wandUserMoved = false;
let wandFrameIdx = 2;
let wandFlipped = false;

const CURIOUS_WHISPERS = [
  '喵？歪着脑袋看你呢，今天要一起拼哪张画呀？',
  '耳朵竖起来啦——你手里是不是藏着小鱼干？',
  '眨眨眼……刚从梦里醒来，屋里暖烘烘的。',
];
const KNEAD_WHISPERS = [
  '呼噜呼噜……绿花坐垫好软呀，忍不住左右爪踩奶！',
  '被你顺毛撸得太舒服啦，给你揉一笼热乎乎的猫猫面包～',
  '左踩一下、右踩一下，小窝里全都是安心的味道。',
];
const BELLY_WHISPERS = [
  '咕噜咕噜……软乎乎的肚皮给你摸个够，粉红肉垫也摊开啦！',
  '舒服到直接翻过来打滚啦～再多挠两下嘛！',
  '四脚朝天投降！你今天摸猫的手艺满分！',
];
const GRUMPY_WHISPERS = [
  '干嘛戳人家尾巴！毛都炸起来啦！',
  '飞机耳警告——快改摸下巴，不许戳屁股！',
  '哼，再戳尾巴今晚就不给你踩奶了哦。',
];
const WAND_WHISPERS = [
  '叮铃铃！看我左右开弓连环扑——抓到羽毛啦！',
  '别晃那么高呀，我圆圆的肚子都要蹦起来了！',
  '呼哧呼哧……那根小羽毛飞来飞去太好玩啦！',
];

function preloadCatInteractionSprites() {
  for (const src of ALL_PRELOAD_CAT_SPRITES) {
    try { const img = new Image(); img.decoding = 'async'; img.src = src; } catch {}
  }
}

function stopCatSpriteCycle() {
  if (catFrameTimer) {
    clearInterval(catFrameTimer);
    catFrameTimer = 0;
  }
  if (catBlinkTimer) {
    clearTimeout(catBlinkTimer);
    catBlinkTimer = 0;
  }
  catFrameKey = '';
}

function stopCatWalkMotion() {
  walkMotionToken++;
  if (walkMotionRaf) {
    cancelAnimationFrame(walkMotionRaf);
    walkMotionRaf = 0;
  }
  const actor = $('tuanzi-actor');
  if (actor) {
    actor.classList.remove('is-walking');
    actor.style.left = '';
    actor.style.bottom = '';
    actor.style.transform = '';
    actor.style.opacity = '';
  }
  const shadow = $('tuanzi-ground-shadow');
  if (shadow) {
    shadow.style.transform = '';
    shadow.style.opacity = '';
  }
}

function setCatSheetFrame(frameIdx, flipX = false, totalFrames = 6) {
  const sheetEl = $('tuanzi-sheet');
  if (!sheetEl) return;
  const clamped = Math.max(0, Math.min(totalFrames - 1, frameIdx));
  const pct = totalFrames > 1 ? (clamped * 100) / (totalFrames - 1) : 0;
  sheetEl.style.backgroundPosition = `${pct.toFixed(2)}% 0%`;
  sheetEl.classList.toggle('flip-x', Boolean(flipX));
}

function syncCatSpriteAnimation(pose, baseSrc, usesSheet = false) {
  const sprite = $('tuanzi-sprite');
  const sheetEl = $('tuanzi-sheet');
  if (!sprite) return;
  const spec = usesSheet ? CAT_SHEET_SPECS[pose] : null;
  const key = `${usesSheet ? 'sheet' : 'img'}:${pose}:${spec ? spec.src : baseSrc}:${wandMode ? 'wand' : 'auto'}`;
  if (catFrameKey === key) return;
  stopCatSpriteCycle();
  catFrameKey = key;

  if (spec && sheetEl) {
    sheetEl.style.backgroundImage = `url("${spec.src}")`;
    sheetEl.style.backgroundSize = `${spec.frames * 100}% 100%`;
    if (wandMode && pose === 'play') {
      setCatSheetFrame(wandFrameIdx, false, spec.frames);
      return;
    }
    let frameIdx = 0;
    setCatSheetFrame(0, spec.flipX, spec.frames);
    catFrameTimer = setInterval(() => {
      if (catFrameKey !== key) return;
      frameIdx = (frameIdx + 1) % spec.frames;
      setCatSheetFrame(frameIdx, spec.flipX, spec.frames);
    }, spec.intervalMs);
    return;
  }

  const cycle = CAT_POSE_CYCLES[pose];
  if (cycle && cycle.frames.length > 1) {
    let frameIdx = 0;
    sprite.src = cycle.frames[0];
    catFrameTimer = setInterval(() => {
      if (catFrameKey !== key) return;
      frameIdx = (frameIdx + 1) % cycle.frames.length;
      sprite.src = cycle.frames[frameIdx];
    }, cycle.intervalMs);
    return;
  }

  sprite.src = baseSrc;
  // 睁眼待机姿态自然眨眼
  if (pose === 'wait' && baseSrc.includes('tuanzi-wait.webp')) {
    const queueBlink = () => {
      catBlinkTimer = setTimeout(() => {
        if (catFrameKey !== key) return;
        sprite.src = './assets/cat/tuanzi-purr.webp';
        catBlinkTimer = setTimeout(() => {
          if (catFrameKey !== key) return;
          sprite.src = baseSrc;
          queueBlink();
        }, 150);
      }, 2800 + Math.random() * 1800);
    };
    queueBlink();
  }
}

function triggerPosePop() {
  const actor = $('tuanzi-actor');
  if (!actor || actor.classList.contains('is-walking')) return;
  actor.classList.remove('pose-pop');
  void actor.offsetWidth;
  actor.classList.add('pose-pop');
}

function setCatReaction(pose, durationMs = 3600) {
  stopCatWalkMotion();
  clearTimeout(animTimer);
  const changed = currentCatPose !== pose;
  animOverride = pose;
  renderNook();
  if (changed) triggerPosePop();
  if (durationMs > 0) {
    animTimer = setTimeout(() => {
      animTimer = 0;
      if (animOverride === pose) {
        animOverride = null;
        renderNook();
        triggerPosePop();
      }
    }, durationMs);
  }
}

/** 团子在家时的自主活态生活循环：每 9~14 秒自然切换姿态，宽屏小屋里还会迈着小碎步在窗边/客厅/展示墙自由走动！ */
function startCatLifeLoop() {
  clearTimeout(catLifeTimer);
  const scheduleNext = () => {
    const delayMs = 9500 + Math.round(Math.random() * 5000);
    catLifeTimer = setTimeout(() => {
      scheduleNext();
      if (activeScreen !== 'nook' || decorMode || wandMode || animOverride || state.status !== 'home' || state.pack?.food) return;
      const view = getDerivedView(state);
      if (view.hasPendingReunion) return;
      const eq = state.equippedDecor || {};
      const outfitId = eq.outfit || 'outfit-default';
      const isWide = view.activeScene.layout === 'wide';

      // 在 2 屏全景宽屋且默认穿搭时，约 35% 概率迈着 6 帧小碎步悠闲漫步到窗边 / 展示墙 / 走回主坐垫
      if (isWide && outfitId === 'outfit-default' && Math.random() < 0.35) {
        const spots = ['cushion', 'window', 'wall'].filter(s => s !== catRoamSpot);
        const target = spots[Math.floor(Math.random() * spots.length)] || 'cushion';
        roamCatToSpot(target);
        return;
      }

      if (catRoamSpot !== 'cushion' && isWide) {
        const spotPool = catRoamSpot === 'window'
          ? ['diary', 'tea', 'loaf', 'nap', 'floor-peek']
          : ['yarn', 'diary', 'groom', 'loaf', 'floor-peek'];
        const cands = spotPool.filter(p => p !== currentCatPose);
        autoIdlePose = cands[Math.floor(Math.random() * cands.length)] || 'loaf';
      } else if (outfitId !== 'outfit-default') {
        autoIdlePose = autoIdlePose === 'wait' ? 'nap' : 'wait';
      } else {
        const hour = new Date(getLiveNow() + 8 * 3600000).getUTCHours();
        const isLateNight = hour >= 23 || hour < 6;
        const pool = isLateNight
          ? ['nap', 'loaf', 'nap', 'tea', 'groom', 'knead']
          : ['diary', 'yarn', 'tea', 'loaf', 'groom', 'knead', 'stretch', 'nap'];
        const candidates = pool.filter(p => p !== currentCatPose);
        autoIdlePose = candidates[Math.floor(Math.random() * candidates.length)] || 'diary';
      }
      renderNook();
      triggerPosePop();
    }, delayMs);
  };
  scheduleNext();
}

/** 团子在 2 屏宽屋内丝滑 60fps 自主散步（窗边看风景 / 展示墙看明信片 / 走回主坐垫） */
function roamCatToSpot(targetSpot, arrivalPose = null, { followCamera = false } = {}) {
  if (activeScreen !== 'nook' || decorMode || state.status !== 'home') return;
  const fromMeta = getWideRoamSpot(catRoamSpot, state.equippedDecor);
  const toMeta = getWideRoamSpot(targetSpot, state.equippedDecor);
  if (catRoamSpot === targetSpot) return;

  clearTimeout(animTimer);
  stopCatWalkMotion();
  const myToken = ++walkMotionToken;
  const goingRight = toMeta.left >= fromMeta.left;
  animOverride = goingRight ? 'roam-right' : 'roam-left';
  renderNook();

  const actor = $('tuanzi-actor');
  const shadow = $('tuanzi-ground-shadow');
  const worldEl = $('nook-world');
  const distPct = Math.abs(toMeta.left - fromMeta.left);
  const walkDurMs = Math.max(1250, Math.round(distPct * 44));
  const startAt = performance.now();
  let lastDustStep = -1;

  const tickRoam = (nowTs) => {
    if (walkMotionToken !== myToken) return;
    const rawT = Math.min(1, (nowTs - startAt) / walkDurMs);
    const ease = rawT < 0.5 ? 2 * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 2) / 2;
    const xPct = fromMeta.left + (toMeta.left - fromMeta.left) * ease;
    const baseBottom = fromMeta.bottom + (toMeta.bottom - fromMeta.bottom) * ease;
    const steps = rawT * Math.max(3.4, distPct * 0.14);
    const strideWave = Math.abs(Math.sin(steps * Math.PI));
    const bounceY = strideWave * 6.5;
    const leanDeg = (goingRight ? 1 : -1) * Math.sin(steps * Math.PI * 2) * 1.9;

    actor.style.left = `${xPct.toFixed(2)}%`;
    actor.style.bottom = `${(baseBottom + bounceY).toFixed(1)}px`;
    actor.style.transform = `translateX(-50%) rotate(${leanDeg.toFixed(2)}deg)`;
    actor.style.opacity = '1';
    if (shadow) {
      shadow.style.transform = `translateX(-50%) translateY(${bounceY.toFixed(1)}px) scale(${(1 - strideWave * 0.14).toFixed(2)})`;
    }
    if (followCamera) panToWorldPct(xPct, true);

    const stepBeat = Math.floor(steps);
    if (stepBeat > lastDustStep && rawT > 0.10 && rawT < 0.90 && worldEl) {
      lastDustStep = stepBeat;
      const wr = worldEl.getBoundingClientRect();
      atmosphere.spawnStepDust((xPct / 100) * wr.width + (goingRight ? -20 : 20), wr.height - baseBottom - 8, goingRight ? 1 : -1);
    }

    if (rawT < 1) {
      walkMotionRaf = requestAnimationFrame(tickRoam);
      return;
    }

    walkMotionRaf = 0;
    stopCatWalkMotion();
    catRoamSpot = targetSpot;
    animOverride = null;
    if (arrivalPose) {
      autoIdlePose = arrivalPose;
    } else if (targetSpot === 'window') {
      const wPool = ['diary', 'tea', 'floor-peek', 'nap'];
      autoIdlePose = wPool[Math.floor(Math.random() * wPool.length)];
    } else if (targetSpot === 'wall') {
      const mPool = ['yarn', 'floor-peek', 'loaf', 'groom'];
      autoIdlePose = mPool[Math.floor(Math.random() * mPool.length)];
    } else {
      const cPool = ['diary', 'yarn', 'tea', 'loaf'];
      autoIdlePose = cPool[Math.floor(Math.random() * cPool.length)];
    }
    renderNook();
    triggerPosePop();
  };
  walkMotionRaf = requestAnimationFrame(tickRoam);
}

const $ = (id) => document.getElementById(id);
const phoneEl = $('phone-root');
const canvas = $('atmosphere-canvas');

function clientToWorld(clientX, clientY) {
  const worldEl = $('nook-world');
  const wr = worldEl ? worldEl.getBoundingClientRect() : phoneEl.getBoundingClientRect();
  return { x: clientX - wr.left, y: clientY - wr.top };
}

function getWideMetrics() {
  const viewRect = phoneEl.getBoundingClientRect();
  const worldEl = $('nook-world');
  const viewW = viewRect.width || 390;
  const viewH = viewRect.height || 844;
  const isWide = Boolean(worldEl?.classList.contains('wide-mode'));
  const worldW = isWide ? viewH : viewW;
  const maxScroll = Math.max(0, worldW - viewW);
  return { viewW, viewH, worldW, maxScroll, isWide };
}

function updateZoneIndicators(sx, maxScroll, isWide) {
  const nav = $('room-zone-nav');
  const btnL = $('btn-pan-left');
  const btnR = $('btn-pan-right');
  const showWide = isWide && maxScroll > 4;
  if (nav) nav.classList.toggle('hidden-zone', !showWide);
  if (btnL) btnL.classList.toggle('at-edge', !showWide || sx <= 14);
  if (btnR) btnR.classList.toggle('at-edge', !showWide || sx >= maxScroll - 14);
  if (!showWide || !nav) return;
  const frac = sx / maxScroll;
  const activeZone = frac < 0.27 ? 'left' : frac > 0.72 ? 'right' : 'center';
  nav.querySelectorAll('[data-pan-zone]').forEach(b => {
    b.classList.toggle('active', b.dataset.panZone === activeZone);
  });
}

function applyWideScroll(x) {
  const { maxScroll, isWide } = getWideMetrics();
  const worldEl = $('nook-world');
  if (!worldEl) return;
  if (!isWide || maxScroll <= 1) {
    wideScrollX = 0;
    worldEl.style.transform = '';
    updateZoneIndicators(0, 0, false);
    return;
  }
  wideScrollX = Math.max(0, Math.min(maxScroll, x));
  worldEl.style.transform = `translate3d(${(-wideScrollX).toFixed(1)}px, 0, 0)`;
  updateZoneIndicators(wideScrollX, maxScroll, true);
}

function startWideCameraLoop() {
  if (widePanRaf) return;
  const step = () => {
    widePanRaf = 0;
    const { maxScroll, isWide } = getWideMetrics();
    if (!isWide || maxScroll <= 1) return;
    if (wideTargetX !== null) {
      const diff = wideTargetX - wideScrollX;
      if (Math.abs(diff) < 0.8) {
        applyWideScroll(wideTargetX);
        wideTargetX = null;
        return;
      }
      applyWideScroll(wideScrollX + diff * 0.16);
      widePanRaf = requestAnimationFrame(step);
      return;
    }
    if (Math.abs(wideVelocity) > 0.35) {
      const next = wideScrollX + wideVelocity;
      wideVelocity *= 0.91;
      if (next <= 0 || next >= maxScroll) {
        applyWideScroll(Math.max(0, Math.min(maxScroll, next)));
        wideVelocity = 0;
        return;
      }
      applyWideScroll(next);
      widePanRaf = requestAnimationFrame(step);
    }
  };
  widePanRaf = requestAnimationFrame(step);
}

function animateWideCameraTo(targetX, instant = false) {
  const { maxScroll, isWide } = getWideMetrics();
  if (!isWide || maxScroll <= 1) {
    applyWideScroll(0);
    return;
  }
  const clamped = Math.max(0, Math.min(maxScroll, targetX));
  wideVelocity = 0;
  if (instant) {
    wideTargetX = null;
    if (widePanRaf) { cancelAnimationFrame(widePanRaf); widePanRaf = 0; }
    applyWideScroll(clamped);
    return;
  }
  wideTargetX = clamped;
  startWideCameraLoop();
}

function panToZone(zone, instant = false) {
  const { maxScroll } = getWideMetrics();
  const frac = zone === 'left' ? 0 : zone === 'right' ? 1 : 0.44;
  animateWideCameraTo(frac * maxScroll, instant);
}

function panToWorldPct(pctX, instant = false) {
  const { viewW, worldW, maxScroll, isWide } = getWideMetrics();
  if (!isWide || maxScroll <= 1) return;
  const targetLeft = (pctX / 100) * worldW - viewW * 0.5;
  animateWideCameraTo(targetLeft, instant);
}

const atmosphere = new NookAtmosphere(canvas, {
  onDustCleared() {
    state = clearDust(state);
    saveState(state);
    sound.windchime();
    showToast('微尘散开了，小窝重新亮起暖光');
    renderAll();
  },
});
atmosphere.start();

function syncCanvasSize() {
  const { worldW, viewH, maxScroll, isWide } = getWideMetrics();
  if (worldW > 0 && viewH > 0) {
    if (atmosphere.w !== worldW || atmosphere.h !== viewH) {
      atmosphere.resize(worldW, viewH);
    }
    if (isWide) {
      if (wideScrollX < 0) applyWideScroll(0.44 * maxScroll);
      else applyWideScroll(wideScrollX);
    } else {
      applyWideScroll(0);
    }
  }
}
window.addEventListener('resize', syncCanvasSize);
setTimeout(syncCanvasSize, 40);

function showToast(text, ms = 2500) {
  $('toast-text').textContent = text;
  $('toast-ribbon').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast-ribbon').classList.remove('show'), ms);
}

function showCatRibbon(text, ms = 3400) {
  $('tuanzi-ribbon-text').textContent = text;
  $('tuanzi-ribbon').classList.add('show');
  clearTimeout(ribbonTimer);
  if (ms > 0) {
    ribbonTimer = setTimeout(() => $('tuanzi-ribbon').classList.remove('show'), ms);
  }
}

function destroyWorkbench() {
  if (activeWorkbench?.api) {
    activeWorkbench.api.destroy();
  }
  activeWorkbench = null;
  $('wb-complete-modal')?.classList.add('hidden');
  $('wb-stamp-pop')?.classList.add('hidden');
}

function setScreen(next) {
  if (next !== 'puzzle') destroyWorkbench();
  if (next !== 'nook' && wandMode) exitInteractiveWandMode(false);
  activeScreen = next;
  if (next !== 'nook') {
    decorMode = false;
    decorNightPreview = false;
  }
  $('screen-nook').classList.toggle('hidden', next !== 'nook');
  $('screen-bag').classList.toggle('hidden', next !== 'bag');
  $('screen-gacha').classList.toggle('hidden', next !== 'gacha');
  $('screen-puzzle').classList.toggle('hidden', next !== 'puzzle');
  const isBook = ['reunion', 'mailbox', 'shop', 'scrapbook'].includes(next);
  $('screen-book').classList.toggle('hidden', !isBook);
  sound.paperTurn();
  renderAll();
}

const AD_PENDING_PREFIX = 'jigsaw:tuanzi-v2-ad-pending:v1:';
let adFlowBusy = false;

function isLocalPreviewHost() {
  const h = String(location.hostname || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function createAdRequestId() {
  if (hostBridge?.rewardedAd?.randomId) {
    try {
      const id = hostBridge.rewardedAd.randomId();
      if (typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)) return id;
    } catch {}
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    return Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
  }
  let hex = '';
  for (let i = 0; i < 32; i++) hex += Math.floor(Math.random() * 16).toString(16);
  return hex;
}

function readPendingAdReceipt(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writePendingAdReceipt(key, value) {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch {}
}

function runSimulatedAdPlayer(cfg, customDesc = null, serverVerified = false) {
  return new Promise((resolve) => {
    const modal = $('ad-sim-modal');
    modal.classList.remove('hidden');
    let left = 3;
    let settled = false;
    const rewardText = customDesc || cfg.rewardLabel;

    modal.innerHTML = `
      <div class="ad-sim-box">
        <div class="ad-sim-badge">▶ ${serverVerified ? '服务端验票激励预览' : '激励视频预览'} · TapTap / 微信位 ${cfg.adUnitId}</div>
        <h3>${cfg.title}</h3>
        <div class="ad-sim-reward">${rewardText}</div>
        <div class="ad-sim-screen">
          <div class="ad-sim-timer" id="ad-sim-timer">${left}s</div>
          <div class="ad-sim-bar"><div class="ad-sim-fill" id="ad-sim-fill" style="width:8%;"></div></div>
          <div class="ad-sim-meta" id="ad-sim-meta">${serverVerified ? '已领服务端一次性挑战票据，完播后自动服务端核销发奖' : '正在播放绘本治愈赞助短片，完播即可领奖（正式包自动接 tap-rewarded.ts）'}</div>
        </div>
        <div class="ad-sim-actions">
          <button class="craft-btn ad-sim-btn" id="ad-sim-close">提前关闭（无奖励）</button>
          <button class="craft-btn ad-sim-btn ready" id="ad-sim-claim" disabled>等待完播 (${left}s)</button>
        </div>
      </div>
    `;

    const finish = (completed) => {
      if (settled) return;
      settled = true;
      clearInterval(iv);
      modal.classList.add('hidden');
      modal.innerHTML = '';
      resolve(completed);
    };

    const claimBtn = $('ad-sim-claim');
    const timerEl = $('ad-sim-timer');
    const fillEl = $('ad-sim-fill');
    const metaEl = $('ad-sim-meta');

    const iv = setInterval(() => {
      left = Math.max(0, left - 1);
      const pct = Math.round(((3 - left) / 3) * 100);
      if (fillEl) fillEl.style.width = `${pct}%`;
      if (left > 0) {
        if (timerEl) timerEl.textContent = `${left}s`;
        if (claimBtn) claimBtn.textContent = `等待完播 (${left}s)`;
      } else {
        clearInterval(iv);
        if (timerEl) timerEl.textContent = '已完播 ✓';
        if (metaEl) metaEl.textContent = serverVerified ? '完播校验通过，点击立即向服务端核销领奖！' : '完播校验已通过（isEnded: true），点击立即领奖！';
        if (claimBtn) {
          claimBtn.disabled = false;
          claimBtn.textContent = '领取奖励';
        }
      }
    }, 900);

    $('ad-sim-close')?.addEventListener('click', () => {
      showToast('提前关闭视频，未发放奖励');
      finish(false);
    });
    claimBtn?.addEventListener('click', () => finish(true));
  });
}

function finalizeAdState(nextState, ad) {
  let out = nextState;
  if (ad?.adClaims) out = syncServerAdClaims(out, ad.adClaims);
  if (typeof ad?.coins === 'number') out = syncWalletCoins(out, ad.coins);
  return out;
}

/** 统一激励视频桥接：主游戏宿主下强制走服务端 challenge -> 播放 -> redeem/cancel 每日上限防刷校验 */
async function watchRewardedAd(placementId, customDesc = null, extra = {}) {
  const cfg = AD_PLACEMENTS[placementId];
  if (!cfg) return { completed: false };
  if (adFlowBusy) {
    showToast('激励视频处理中，请稍候');
    return { completed: false };
  }
  if (getAdRemaining(state, placementId) <= 0) {
    showToast('今日该点位激励视频次数已达上限，明天再来吧');
    return { completed: false };
  }

  adFlowBusy = true;
  try {
    const serverAd = hostBridge?.rewardedAd?.challenge && hostBridge?.rewardedAd?.redeem ? hostBridge.rewardedAd : null;
    if (serverAd) {
      const pendingKey = `${AD_PENDING_PREFIX}${walletMeta.owner || 'player'}:${placementId}:${extra.cardUid || 'any'}`;
      let pending = readPendingAdReceipt(pendingKey);
      if (!pending || !pending.completed || !pending.rewardToken || !pending.requestId || pending.placement !== placementId) {
        const requestId = createAdRequestId();
        let ch;
        try {
          ch = await serverAd.challenge(placementId, requestId, extra);
        } catch (err) {
          if (typeof err?.serverNow === 'number') calibrateServerClock(err.serverNow);
          if (err?.adClaims) {
            state = syncServerAdClaims(state, err.adClaims);
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
            renderAll();
          }
          showToast(err?.message || '广告暂不可用，请稍后再试');
          return { completed: false };
        }
        if (typeof ch?.serverNow === 'number') calibrateServerClock(ch.serverNow);
        if (ch?.adClaims) state = syncServerAdClaims(state, ch.adClaims);
        pending = {
          placement: placementId,
          requestId,
          rewardToken: ch.rewardToken,
          completed: false,
          ...(extra.cardUid ? { cardUid: extra.cardUid } : {}),
          ...(typeof extra.baseCoins === 'number' ? { baseCoins: extra.baseCoins } : {}),
        };

        const cancelChallenge = () => {
          void serverAd.cancel?.({ placement: placementId, requestId: pending.requestId, rewardToken: pending.rewardToken }).catch(() => {});
        };

        const hostOutcome = window.jigsawRewardedAd?.watch
          ? await Promise.resolve(window.jigsawRewardedAd.watch(cfg.adUnitId, placementId)).catch(() => 'failed')
          : 'unavailable';

        let watched = false;
        if (hostOutcome === 'completed' || hostOutcome === true) {
          watched = true;
        } else if (hostOutcome === 'closed' || hostOutcome === 'failed') {
          cancelChallenge();
          showToast(hostOutcome === 'closed' ? '提前关闭视频，未发放奖励' : '广告暂时无法播放，请稍后重试');
          return { completed: false };
        } else if (isLocalPreviewHost()) {
          watched = await runSimulatedAdPlayer(cfg, customDesc, true);
          if (!watched) {
            cancelChallenge();
            return { completed: false };
          }
        } else {
          cancelChallenge();
          showToast('当前暂无可播放的激励视频，请稍后再试');
          return { completed: false };
        }

        pending.completed = true;
        writePendingAdReceipt(pendingKey, pending);
      }

      try {
        const redeemed = await serverAd.redeem({
          placement: placementId,
          requestId: pending.requestId,
          rewardToken: pending.rewardToken,
          completed: true,
          ...(pending.cardUid ? { cardUid: pending.cardUid } : {}),
          ...(typeof pending.baseCoins === 'number' ? { baseCoins: pending.baseCoins } : {}),
        });
        writePendingAdReceipt(pendingKey, null);
        if (typeof redeemed?.serverNow === 'number') calibrateServerClock(redeemed.serverNow);
        return {
          completed: true,
          serverRedeemed: true,
          adClaims: redeemed?.adClaims || null,
          coins: typeof redeemed?.coins === 'number' ? redeemed.coins : undefined,
          extraCoins: typeof redeemed?.extraCoins === 'number' ? redeemed.extraCoins : 0,
        };
      } catch (err) {
        if ([400, 401, 403, 404, 409, 410].includes(err?.status)) {
          writePendingAdReceipt(pendingKey, null);
        }
        if (typeof err?.serverNow === 'number') calibrateServerClock(err.serverNow);
        if (err?.adClaims) {
          state = syncServerAdClaims(state, err.adClaims);
          try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
          renderAll();
        }
        showToast(err?.message || '激励视频核销失败，请稍后重试');
        return { completed: false };
      }
    }

    // 独立原型本地预览模式（无主游戏服务端）
    if (window.jigsawRewardedAd?.watch) {
      const hostOutcome = await Promise.resolve(window.jigsawRewardedAd.watch(cfg.adUnitId, placementId)).catch(() => 'unavailable');
      if (hostOutcome === 'completed' || hostOutcome === true) return { completed: true, serverRedeemed: false };
      if (hostOutcome === 'closed' || hostOutcome === 'failed') {
        showToast(hostOutcome === 'closed' ? '提前关闭视频，未发放奖励' : '广告暂时无法播放，请稍后重试');
        return { completed: false };
      }
    }
    const simDone = await runSimulatedAdPlayer(cfg, customDesc, false);
    return { completed: simDone, serverRedeemed: false };
  } finally {
    adFlowBusy = false;
  }
}

/** 启动拼图：在主游戏内直接复用原生 PuzzleBoard（24/48 片显影无缝接入），仅在独立原型页回退内置工作台 */
async function openPuzzleWorkbench(uid, pieceCount = 24, returnScreen = 'mailbox') {
  const card = state.postcards.find(c => c.uid === uid);
  if (!card) return;
  const tpl = POSTCARD_POOL[card.templateId];
  if (!tpl) return;
  const tier = PUZZLE_TIERS[pieceCount] || PUZZLE_TIERS[24];

  if (window.jigsawHost?.openPuzzle) {
    sound.paperTurn();
    await flushCloudStateNow(state);
    window.jigsawHost.openPuzzle({
      uid: card.uid,
      cardId: card.templateId,
      photoId: card.templateId,
      title: tpl.fullTitle || tpl.title,
      imageSrc: resolvePostcardFullUrl(tpl),
      thumbSrc: resolvePostcardThumbUrl(tpl),
      pieces: tier.count,
      returnScreen,
      alreadyDeveloped: Boolean(card.developed),
    });
    return;
  }

  destroyWorkbench();
  activeScreen = 'puzzle';
  decorMode = false;
  decorNightPreview = false;
  $('screen-nook').classList.add('hidden');
  $('screen-bag').classList.add('hidden');
  $('screen-gacha').classList.add('hidden');
  $('screen-book').classList.add('hidden');
  $('screen-puzzle').classList.remove('hidden');

  $('wb-title').textContent = tpl.fullTitle || tpl.title;
  $('wb-tier-pill').textContent = tier.label;
  $('wb-progress').textContent = `${tier.count} 片异形拼图 · 已归位 0 / ${tier.count}`;
  $('wb-stamp-city').textContent = tpl.postmark || '拾光镇';
  $('wb-stamp-pop').classList.add('hidden');
  $('wb-complete-modal').classList.add('hidden');

  let edgeOnly = false;
  const savedProgress = getWorkbenchProgress(state, uid, tier.count);

  const wb = {
    uid,
    templateId: card.templateId,
    pieceCount: tier.count,
    returnScreen,
    freeHintUsed: Boolean(savedProgress?.freeHintUsed),
    doubleClaimed: false,
    lastResult: null,
    api: null,
  };
  activeWorkbench = wb;

  const persistWorkbenchSnapshot = (snap, flushNow = false) => {
    if (!snap) return;
    state = saveWorkbenchProgress(state, uid, tier.count, {
      ...snap,
      freeHintUsed: wb.freeHintUsed,
    });
    saveState(state);
    if (flushNow) void flushCloudStateNow(state);
  };

  const updateHintBtn = () => {
    const btn = $('btn-wb-hint');
    if (!btn) return;
    if (!wb.freeHintUsed) {
      btn.textContent = '免费提示 1 块';
      btn.classList.add('accent');
    } else {
      const rem = getAdRemaining(state, 'puzzleHint');
      btn.textContent = rem > 0 ? `▶ 广告 +2块 (${rem})` : '今日提示已完';
      btn.classList.toggle('accent', rem > 0);
    }
  };

  $('btn-wb-edges').classList.remove('active');
  updateHintBtn();

  sound.paperTurn();
  wb.api = mountWorkbenchPuzzle({
    canvas: $('workbench-canvas'),
    trayEl: $('workbench-tray'),
    imageSrc: resolvePostcardFullUrl(tpl),
    fallbackSrc: resolvePostcardThumbUrl(tpl),
    seedKey: `${card.templateId}:${tier.count}`,
    cols: tier.cols,
    rows: tier.rows,
    initialProgress: savedProgress,
    onSnap: () => {
      sound.waxSnap();
      sound.haptic(18);
    },
    onGroupSnap: () => {
      sound.groupSnap();
      sound.haptic(12);
    },
    onLift: () => sound.haptic(10),
    onProgress: (placed, total) => {
      $('wb-progress').textContent = `${total} 片异形拼图 · 已归位 ${placed} / ${total}`;
    },
    onStateChange: (snap) => {
      persistWorkbenchSnapshot(snap, false);
    },
    onComplete: () => {
      const res = completePostcard(state, uid, tier.count);
      wb.lastResult = res;
      sound.celebrate();
      sound.haptic([24, 48, 38]);
      $('wb-stamp-pop').classList.remove('hidden');
      commit(res.state);
      void flushCloudStateNow(res.state);
      if (res.coinDelta && res.ledgerSource) void pushMainWalletDelta(res.ledgerSource, res.coinDelta);
      setTimeout(() => {
        if (activeWorkbench === wb) renderWorkbenchCompleteModal(wb, tpl);
      }, 620);
    },
  });

  if (savedProgress?.lockedIds?.length > 0) {
    showToast(`已接续上次进度：已归位 ${savedProgress.lockedIds.length} / ${tier.count} 片`);
  } else if (savedProgress?.tablePieces?.length > 0) {
    showToast(`已恢复桌面上暂存的 ${savedProgress.tablePieces.length} 块拼图`);
  }

  // 绑定工具栏按钮（用 onclick 覆盖旧监听，干净无泄漏）
  $('btn-wb-back').onclick = () => {
    const snap = wb.api?.getProgress?.();
    if (snap && !snap.solved) {
      persistWorkbenchSnapshot(snap, true);
      if (snap.lockedIds.length > 0) {
        showToast(`已自动保存进度（${snap.lockedIds.length}/${tier.count}），下次进来直接接着拼`);
      }
    }
    setScreen(wb.returnScreen || 'mailbox');
  };
  $('btn-wb-edges').onclick = () => {
    edgeOnly = !edgeOnly;
    wb.api?.setEdgeOnly(edgeOnly);
    $('btn-wb-edges').classList.toggle('active', edgeOnly);
    sound.paperTurn();
  };
  $('btn-wb-hint').onclick = async () => {
    if (!wb.freeHintUsed) {
      const placed = wb.api?.hint(1) || 0;
      if (placed > 0) {
        wb.freeHintUsed = true;
        sound.fishChime();
        updateHintBtn();
        showToast('团子帮你把 1 块异形拼图归位啦！');
      }
      return;
    }
    const ad = await watchRewardedAd('puzzleHint');
    if (!ad.completed) return;
    const res = claimAdPuzzleHint(state, { skipCapCheck: Boolean(ad.serverRedeemed) });
    if (!res.ok) return showToast(res.reason);
    commit(finalizeAdState(res.state, ad));
    if (ad.serverRedeemed) void flushCloudStateNow(state);
    wb.api?.hint(res.hintPieces);
    sound.celebrate();
    updateHintBtn();
    showToast('团子伸爪一口气帮你拼好了 2 块！');
  };
}

async function openUnlockedInMainGallery(tpl) {
  await flushCloudStateNow(state);
  const galleryPhotoId = `tuanzi-${tpl.id}`;
  const fullSrc = resolvePostcardFullUrl(tpl);
  if (window.jigsawHost?.openGalleryPhoto) {
    window.jigsawHost.openGalleryPhoto({
      photoId: galleryPhotoId,
      cardId: tpl.id,
      title: tpl.fullTitle || tpl.title,
      imageSrc: fullSrc,
    });
    return;
  }
  if (window.jigsawHost?.openPuzzle) {
    window.jigsawHost.openPuzzle({ photoId: tpl.id, title: tpl.fullTitle || tpl.title, imageSrc: fullSrc, pieces: 108 });
    return;
  }
  sound.fishChime();
  showToast(`「${tpl.fullTitle || tpl.title}」已解锁至主游戏图库，可去图库选 48 / 108 / 300 / 500 片建房！`);
}

function renderWorkbenchCompleteModal(wb, tpl) {
  const modal = $('wb-complete-modal');
  if (!modal) return;
  const res = wb.lastResult || { reward: 0, ticketReward: 0, pieceCount: wb.pieceCount };
  const adRem = getAdRemaining(state, 'puzzleDouble');
  const baseCoins = Math.max(30, res.reward || 30);

  modal.classList.remove('hidden');
  modal.innerHTML = `
    <div class="wb-complete-card">
      <h3>记忆显影完成！</h3>
      <div class="wb-complete-sub">${tpl.fullTitle || tpl.title} · 已盖「${tpl.postmark || '拾光镇'}」邮戳</div>
      <div class="wb-complete-photo">
        <img src="${resolvePostcardFullUrl(tpl)}" alt="${tpl.title}" onerror="this.onerror=null;this.src='${resolvePostcardThumbUrl(tpl)}'" />
      </div>
      <div class="wb-reward-strip">
        ${res.reward > 0
          ? `<span class="wb-reward-chip"><img src="./assets/icons/coin.webp" alt="" />+${res.reward} 主游戏金币</span>
             <span class="wb-reward-chip"><img src="./assets/icons/raffle-ticket.webp" alt="" />+${res.ticketReward} 旅途副券</span>`
          : `<span class="wb-reward-chip">温故知新 · 记忆愈发清晰</span>`}
      </div>

      <button class="craft-btn wb-ad-double-btn ${wb.doubleClaimed || adRem <= 0 ? 'claimed' : ''}" id="btn-wb-ad-double" ${wb.doubleClaimed || adRem <= 0 ? 'disabled' : ''}>
        <span class="ad-play-dot">▶</span>
        <span>${wb.doubleClaimed
          ? '已领取双倍邮戳奖励 ✓'
          : adRem > 0
            ? `咕咕加盖双倍邮戳：再得 +${baseCoins} 金币 & +1 副券 (${adRem}/3)`
            : '今日双倍邮戳次数已用完'}</span>
      </button>

      <div class="wb-unlock-box">
        <div class="u-head">已解锁至主游戏「图库」建房资格</div>
        <div class="u-desc">
          这张明信片已加入你的专属图库！可前往主图库选择 48 / 108 / 300 / 500 片创建公开或私人多人房（其他玩家也能加入你的房间一起拼，但只有拥有此明信片的玩家才能在图库建房）。
        </div>
        <div class="wb-unlock-btns" style="grid-template-columns:1fr;">
          <button class="craft-btn wb-u-btn main-sync" id="btn-wb-open-main">去图库建房（48 / 108 / 300 / 500 片）</button>
        </div>
      </div>

      <div class="wb-complete-foot">
        <button class="craft-btn wb-foot-btn" id="btn-wb-to-mail">查看手记后记</button>
        <button class="craft-btn wb-foot-btn primary" id="btn-wb-to-china">收进《华夏集》</button>
      </div>
    </div>
  `;

  $('btn-wb-ad-double')?.addEventListener('click', async () => {
    const ad = await watchRewardedAd('puzzleDouble', `咕咕加盖双倍邮戳：额外获赠 +${baseCoins} 主游戏金币与 +1 旅途副券`, { cardUid: wb.uid, baseCoins });
    if (!ad.completed) return;
    const dRes = claimAdPuzzleDouble(state, wb.uid, baseCoins, { skipCapCheck: Boolean(ad.serverRedeemed), serverCoins: ad.extraCoins });
    if (!dRes.ok) return showToast(dRes.reason);
    wb.doubleClaimed = true;
    sound.celebrate();
    commit(finalizeAdState(dRes.state, ad));
    if (ad.serverRedeemed) {
      void flushCloudStateNow(state);
    } else if (dRes.coinDelta && dRes.ledgerSource) {
      void pushMainWalletDelta(dRes.ledgerSource, dRes.coinDelta);
    }
    showToast(`双倍邮戳生效！额外入账 +${dRes.extraCoins} 主游戏金币与 +1 副券`);
    renderWorkbenchCompleteModal(wb, tpl);
  });

  $('btn-wb-open-main')?.addEventListener('click', () => {
    void openUnlockedInMainGallery(tpl);
  });

  $('btn-wb-to-mail')?.addEventListener('click', () => {
    selectedPostcardUid = wb.uid;
    mailSubTab = 'postcards';
    setScreen('mailbox');
  });

  $('btn-wb-to-china')?.addEventListener('click', () => {
    scrapSubTab = 'china';
    setScreen('scrapbook');
  });
}

function focusCameraForDecorSlot(slotId) {
  const slot = DECOR_SLOT_MAP[slotId];
  if (!slot) return;
  const stage = $('nook-stage');
  if (stage) {
    const lowSlots = new Set(['centerRug', 'cushion', 'catCorner', 'leftFloor']);
    const midSlots = new Set(['benchL', 'benchR', 'shelf4L', 'shelf4R', 'doorWall', 'desk', 'sillPlant']);
    stage.classList.toggle('decor-focus-low', lowSlots.has(slotId));
    stage.classList.toggle('decor-focus-mid', !lowSlots.has(slotId) && midSlots.has(slotId));
  }
  const cx = slot.box.left + slot.box.width * 0.5;
  panToWorldPct(cx, false);
}

function enterDecorMode(slotId = 'desk') {
  activeScreen = 'nook';
  decorMode = true;
  stopCatWalkMotion();
  animOverride = null;
  catRoamSpot = 'cushion';
  selectedDecorSlot = slotId;
  const slotObj = DECOR_SLOT_MAP[slotId];
  decorTab = slotObj ? slotObj.tab : 'left';
  $('screen-nook').classList.remove('hidden');
  $('screen-bag').classList.add('hidden');
  $('screen-gacha').classList.add('hidden');
  $('screen-book').classList.add('hidden');
  sound.paperTurn();
  renderAll();
  if (slotId) focusCameraForDecorSlot(slotId);
}

function exitDecorMode() {
  decorMode = false;
  decorNightPreview = false;
  const stage = $('nook-stage');
  if (stage) {
    stage.classList.remove('decor-focus-low', 'decor-focus-mid');
  }
  sound.paperTurn();
  renderAll();
}

function commit(nextState) {
  state = nextState;
  saveState(state);
  renderAll();
}

/** 定位某个家具当前摆在哪个槽位（支持自由混搭书架/长凳/地面） */
function findEquippedSlotForItem(eq, itemId) {
  if (!eq) return null;
  for (const [slotId, val] of Object.entries(eq)) {
    if (val === itemId && DECOR_SLOT_MAP[slotId]) return slotId;
  }
  return null;
}

function findEquippedSlotByPredicate(eq, pred) {
  if (!eq) return null;
  for (const [slotId, val] of Object.entries(eq)) {
    const item = val ? DECOR_ITEMS[val] : null;
    if (item && DECOR_SLOT_MAP[slotId] && pred(item, slotId)) return { slotId, item };
  }
  return null;
}

/* =========================================================
   RENDER: NOOK MAIN SCENE + 2-SCREEN WIDE ROOM + 21 SLOTS + POSTCARD WALL + LIVE TUANZI
   ========================================================= */
function renderInSituDecorLayers(activeScene, hideCenterCushionPatch = false) {
  const worldEl = $('nook-world');
  const plateEl = $('day1-plate-canvas');
  const plateImg = $('room-bg-day1');
  const coverImg = $('room-bg-day30');
  const layersEl = $('decor-layers');
  const slotsEl = $('decor-slots-overlay');
  const eq = state.equippedDecor || {};
  const wallCards = state.wallPostcards || {};
  const isWide = activeScene.layout === 'wide';

  if (worldEl) {
    worldEl.classList.toggle('wide-mode', isWide);
    worldEl.classList.toggle('cover-mode', !isWide);
  }
  syncCanvasSize();

  if (activeScene.layout === 'cover') {
    if (coverImg.getAttribute('src') !== activeScene.bg) coverImg.setAttribute('src', activeScene.bg);
    coverImg.style.opacity = '1';
    if (plateEl) plateEl.style.opacity = '0';
    layersEl.innerHTML = '';
    slotsEl.innerHTML = '';
    return;
  }

  // 2 屏全景宽房（初秋 / 仲春樱窗 / 雨巷听雨 / 盛夏萤夜 / 初冬雪夜 5 套同坐标系！）
  if (plateImg.getAttribute('src') !== activeScene.bg) plateImg.setAttribute('src', activeScene.bg);
  if (plateEl) plateEl.style.opacity = '1';
  coverImg.style.opacity = '0';

  if (!activeScene.supportsDecor) {
    layersEl.innerHTML = '';
    slotsEl.innerHTML = '';
    return;
  }

  // 渲染全部 21 处自由摆件与 3 框实木中国明信片展示墙（跨四季切换 100% 完整保留！）
  const patchHtml = [];
  for (const slot of DECOR_SLOTS) {
    if (slot.id === 'outfit') continue;
    const b = slot.box;

    // 1. 右侧暖米灰展示墙：实木明信片相框
    if (slot.category === 'postcardFrame') {
      const cardId = wallCards[slot.id];
      const tpl = cardId ? POSTCARD_POOL[cardId] : null;
      if (!tpl) continue;
      const tilt = slot.tilt || 0;
      const cityLabel = tpl.city || tpl.title.slice(0, 4);
      patchHtml.push(`
        <div class="wall-postcard-frame" data-wall-card="${tpl.id}" data-wall-slot="${slot.id}"
          style="left:${b.left}%; top:${b.top}%; width:${b.width}%; height:${b.height}%; z-index:${slot.z || 3}; transform:rotate(${tilt}deg);"
          title="点击欣赏《${tpl.fullTitle || tpl.title}》">
          <div class="wpf-mat">
            <img src="${resolvePostcardThumbUrl(tpl)}" alt="${tpl.title}" />
          </div>
          <span class="wpf-plate">${cityLabel}</span>
        </div>
      `);
      continue;
    }

    // 2. 透明独立手绘家具与摆件
    const itemId = eq[slot.id];
    const item = itemId ? DECOR_ITEMS[itemId] : null;
    if (!item?.patch) continue;
    // 当团子正渲染自带坐垫的一体姿态（或穿搭/装扮坐姿）时，隐藏底层坐垫贴片杜绝双层垫重叠；团子起身溜达、换自定义垫且用纯猫姿/爪印纸条时清晰显现！
    if (slot.id === 'cushion' && hideCenterCushionPatch) continue;

    // 支持按单件道具及跨格槽位自定义精细高度与接触底影（告别浮空感与跨位比例失真！）
    const tweak = item.slotTweaks?.[slot.id] || {};
    const hOv = tweak.heightOverride ?? item.heightOverride;
    const hPct = hOv ? Math.min(b.height, hOv) : b.height;
    const baseTop = slot.anchor === 'bottom' ? (b.top + b.height - hPct) : b.top;
    const topPct = baseTop + (tweak.yOffset ?? item.yOffset ?? 0);
    const anchorCls = slot.anchor === 'top' ? 'anchor-top' : slot.anchor === 'center' ? 'anchor-center' : 'anchor-bottom';
    const hasContactShadow = slot.anchor === 'bottom' && slot.category !== 'rug';
    const extraCls = [
      slot.category === 'rug' ? 'is-rug' : '',
      slot.category === 'cushion' ? 'is-cushion' : '',
      slot.category === 'window' ? 'is-hanging' : '',
      slot.category === 'doorWall' ? 'is-wall-mounted' : '',
      hasContactShadow ? 'is-grounded' : '',
      item.isApang ? 'is-apang-cat' : '',
    ].filter(Boolean).join(' ');

    if (hasContactShadow) {
      const sw = tweak.shadowW ?? item.shadowW ?? slot.shadowW ?? 72;
      const sb = tweak.shadowBottom ?? item.shadowBottom ?? -1;
      patchHtml.push(`
        <div class="decor-unit" style="left:${b.left}%; top:${topPct}%; width:${b.width}%; height:${hPct}%; z-index:${slot.z || 4};">
          <div class="decor-contact-shadow" style="width:${sw}%; bottom:${sb}px;"></div>
          <img class="decor-patch ${anchorCls} ${extraCls}" src="${item.patch}" alt="${item.name}" />
        </div>
      `);
    } else {
      patchHtml.push(
        `<img class="decor-patch ${anchorCls} ${extraCls}" src="${item.patch}" alt="${item.name}" style="left:${b.left}%; top:${topPct}%; width:${b.width}%; height:${hPct}%; z-index:${slot.z || 4};" />`
      );
    }
  }
  layersEl.innerHTML = patchHtml.join('');

  // 非装扮模式下，轻点挂在墙上的明信片相框可以近距离欣赏城市故事！
  if (!decorMode) {
    layersEl.querySelectorAll('[data-wall-card]').forEach(el => {
      el.addEventListener('click', (e) => {
        if (Date.now() - lastWideDragAt < 220) return;
        e.stopPropagation();
        const cid = el.dataset.wallCard;
        const tpl = POSTCARD_POOL[cid];
        if (!tpl) return;
        sound.paperTurn();
        const pt = clientToWorld(e.clientX, e.clientY);
        atmosphere.spawnBurst(pt.x, pt.y, 'reunion');
        showCatRibbon(`展示墙上的《${tpl.fullTitle || tpl.title}》：“${(tpl.line || '').slice(0, 34)}…”`, 4200);
      });
    });
  }

  // 仅装扮模式（非场景/穿搭页签）显示各位置虚线框（支持直接点房间里的任意槽位切换）
  if (decorMode && decorTab !== 'scene' && decorTab !== 'outfit') {
    slotsEl.innerHTML = DECOR_SLOTS.filter(s => s.id !== 'outfit').map(slot => {
      const isSel = selectedDecorSlot === slot.id;
      const b = slot.box;
      return `
        <button class="craft-btn slot-frame ${isSel ? 'selected' : ''}" data-select-slot="${slot.id}"
          style="left:${b.left}%; top:${b.top}%; width:${b.width}%; height:${b.height}%;"
          title="布置${slot.label}">
          <span class="sf-tag">${slot.short}${isSel ? ' · 选中' : ''}</span>
        </button>
      `;
    }).join('');
    slotsEl.querySelectorAll('[data-select-slot]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        if (Date.now() - lastWideDragAt < 220) return;
        e.stopPropagation();
        selectedDecorSlot = btn.dataset.selectSlot;
        const slotObj = DECOR_SLOT_MAP[selectedDecorSlot];
        if (slotObj) decorTab = slotObj.tab;
        sound.paperTurn();
        focusCameraForDecorSlot(selectedDecorSlot);
        renderNook();
        renderDecorDrawer();
      });
    });
  } else {
    slotsEl.innerHTML = '';
  }
}

function positionDynamicHotspots(activeScene, eq) {
  const windEl = $('hotspot-windchime');
  const musicEl = $('hotspot-musicbox');
  const apangEl = $('hotspot-apang');
  const isWide = activeScene.layout === 'wide';

  if (windEl) {
    if (isWide && eq.window === 'win-windchime') {
      const b = DECOR_SLOT_MAP.window.box;
      windEl.style.display = 'block';
      windEl.style.left = `${b.left}%`;
      windEl.style.top = `${b.top}%`;
      windEl.style.width = `${b.width}%`;
      windEl.style.height = `${b.height}%`;
    } else if (activeScene.id === 'sunset-veranda') {
      windEl.style.display = 'block';
      windEl.style.left = '66%';
      windEl.style.top = '15%';
      windEl.style.width = '18%';
      windEl.style.height = '18%';
    } else {
      windEl.style.display = 'none';
    }
  }

  if (musicEl) {
    const foundMusic = isWide ? findEquippedSlotByPredicate(eq, it => it.interactive === 'musicbox') : null;
    if (foundMusic) {
      const b = DECOR_SLOT_MAP[foundMusic.slotId].box;
      musicEl.style.display = 'block';
      musicEl.style.left = `${b.left}%`;
      musicEl.style.top = `${b.top}%`;
      musicEl.style.width = `${b.width}%`;
      musicEl.style.height = `${b.height}%`;
    } else {
      musicEl.style.display = 'none';
    }
  }

  if (apangEl) {
    const foundApang = isWide ? findEquippedSlotByPredicate(eq, it => it.isApang) : null;
    if (foundApang) {
      const b = DECOR_SLOT_MAP[foundApang.slotId].box;
      const isShortSlot = foundApang.slotId === 'leftFloor';
      apangEl.style.display = 'block';
      apangEl.style.left = `${b.left}%`;
      apangEl.style.top = `${b.top + b.height * (isShortSlot ? 0.12 : 0.48)}%`;
      apangEl.style.right = 'auto';
      apangEl.style.bottom = 'auto';
      apangEl.style.width = `${b.width}%`;
      apangEl.style.height = `${b.height * (isShortSlot ? 0.88 : 0.52)}%`;
    } else {
      apangEl.style.display = 'none';
    }
  }
}

function renderNook() {
  const view = getDerivedView(state);
  const eq = state.equippedDecor || {};
  // 所有 5 套四季宽屋都直接支持原地自由装扮！仅从落日木廊进入家具编辑页签时切到初秋宽屋预览
  const activeScene = (decorMode && decorTab !== 'scene' && decorTab !== 'outfit' && !view.activeScene.supportsDecor)
    ? ROOM_SCENE_MAP['autumn-day']
    : view.activeScene;
  const isWide = activeScene.layout === 'wide';
  const isSnowRoom = activeScene.id === 'winter-snow';
  const isNightRoom = Boolean(activeScene.isNightRoom);

  // 1. 装扮模式时切换舞台纵移与抽屉可见性
  $('screen-nook').classList.toggle('is-veranda', activeScene.id === 'sunset-veranda');
  $('nook-stage').classList.toggle('decor-mode', decorMode);
  if (!decorMode) {
    $('nook-stage').classList.remove('decor-focus-low', 'decor-focus-mid');
  }
  $('nook-hud-layer').classList.toggle('hidden', decorMode);
  $('decor-ui-layer').classList.toggle('hidden', !decorMode);
  const canNightPreview = activeScene.supportsDecor && !isNightRoom;
  $('btn-decor-night').style.display = canNightPreview ? 'inline-flex' : 'none';
  $('night-preview-veil').classList.toggle('active', decorMode && canNightPreview && decorNightPreview);
  $('decor-night-label').textContent = decorNightPreview ? '切回日间光线' : '试看雪夜灯效';

  // 先判定团子当前的姿态类别（6帧无坐垫绿领巾序列图让全屋 3 款坐垫稳如磐石、绝不抖动！）
  const outfit = DECOR_ITEMS[eq.outfit] || DECOR_ITEMS['outfit-default'];
  const inWalkCutscene = animOverride === 'departing' || animOverride === 'wave' || animOverride === 'returning' || animOverride === 'roam-right' || animOverride === 'roam-left';
  const usesCustomCushion = isWide && Boolean(eq.cushion && eq.cushion !== 'cushion-floral');
  const isRoamingAwayFromCushion = isWide && !decorMode && !wandMode && !inWalkCutscene && state.status === 'home' && !state.pack?.food && !view.hasPendingReunion && catRoamSpot !== 'cushion';
  const usesCustomNoteOnCushion = usesCustomCushion && !decorMode && !inWalkCutscene && state.status === 'away' && !view.hasPendingReunion;

  // 提前判断团子当前是否需要把内置绿花坐垫的旧单帧叠在客厅中央（仅 away/note、装扮等待、重逢或红围巾/邮差帽静坐打盹才隐藏真实坐垫层）
  const willUseSheetPose = !decorMode && !view.hasPendingReunion && state.status === 'home' && !state.pack?.food && (
    wandMode
    || animOverride === 'roam-right'
    || animOverride === 'roam-left'
    || (animOverride && Boolean(CAT_SHEET_SPECS[animOverride]))
    || (!animOverride && outfit.id === 'outfit-default' && (!isRoamingAwayFromCushion || autoIdlePose !== 'floor-peek'))
  );
  const hideCenterCushionPatch = isWide && !willUseSheetPose && !inWalkCutscene && !isRoamingAwayFromCushion && !usesCustomNoteOnCushion && (state.status === 'home' || state.status === 'away');

  renderInSituDecorLayers(activeScene, hideCenterCushionPatch);
  positionDynamicHotspots(activeScene, eq);

  // 2. 更新窗外粒子气候 & 屋内动态台灯/水母光晕（自动追踪水母瓶被摆在哪个书架格！）
  const deskItem = eq.desk ? DECOR_ITEMS[eq.desk] : null;
  const effectiveLampGlow = activeScene.supportsDecor ? (deskItem?.lampGlow || null) : activeScene.lampGlow;
  const jellySlotId = activeScene.supportsDecor ? findEquippedSlotForItem(eq, 's1l-jellyfish') : null;
  const effectiveJellyGlow = activeScene.supportsDecor ? Boolean(jellySlotId) : activeScene.hasJellyGlow;
  const jellyBox = jellySlotId ? DECOR_SLOT_MAP[jellySlotId]?.box : null;
  const jellyPos = jellyBox
    ? { x: (jellyBox.left + jellyBox.width * 0.5) / 100, y: (jellyBox.top + jellyBox.height * 0.55) / 100 }
    : null;
  const effectiveWeather = (decorMode && canNightPreview && decorNightPreview) ? 'snow' : view.weather;

  atmosphere.setScene({
    weather: effectiveWeather,
    isEvolved: isSnowRoom,
    isNightRoom,
    windowMode: activeScene.windowMode,
    dustLevel: decorMode ? 0 : state.dustLevel,
    lampGlow: effectiveLampGlow,
    hasJellyGlow: effectiveJellyGlow,
    jellyPos,
    nightPreview: decorMode && canNightPreview && decorNightPreview,
  });
  canvas.classList.toggle('interactive-dust', !decorMode && state.dustLevel > 0);
  $('dust-cue').style.display = !decorMode && state.dustLevel > 0 ? 'flex' : 'none';

  // 3. 顶部麻绳木牌日历 & 橡木金币牌 & 右上黄铜摇奖匣挂徽
  $('plaque-date').textContent = view.cal.cnDate;
  const weatherZh = {
    sun: '晴', autumn: '晴风', rain: '细雨', snow: '飘雪', sakura: '樱风', firefly: '夏夜',
  }[effectiveWeather] || '晴';
  const plaqueSub = view.hasPendingReunion
    ? `${view.cal.seasonLabel}${view.cal.isNight ? '雪夜' : view.cal.period} · 别${state.reunion.awayDays}日`
    : (state.sceneOverride || state.weatherOverride)
      ? `${activeScene.name} · ${activeScene.id === 'sunset-veranda' ? '橘海落日' : weatherZh}`
      : view.cal.plaqueSub;
  $('plaque-sub').textContent = plaqueSub;
  $('hud-coins').textContent = String(state.coins);

  $('btn-open-gacha').style.display = view.hasPendingReunion ? 'none' : 'flex';
  const tickets = state.tickets || 0;
  $('gacha-ticket-badge').style.display = tickets > 0 ? 'flex' : 'none';
  $('gacha-ticket-num').textContent = String(tickets);

  // 4. 窗台晒好的香酥小鱼干零食（含看视频双倍）+ 投喂按钮 + 旅途中咕咕加急飞鸽
  const onboardingCue = (decorMode || inWalkCutscene) ? null : getOnboardingCue(state);
  if (view.sillPortions > 0 && !view.hasPendingReunion && onboardingCue?.target !== 'sill') {
    $('sill-drop-group').style.display = 'flex';
    $('sill-gain').textContent = `小鱼干 +${view.sillPortions}`;
    const sillAdRem = getAdRemaining(state, 'sillDouble');
    $('btn-sill-ad').style.display = sillAdRem > 0 ? 'inline-flex' : 'none';
    $('sill-ad-label').textContent = `×2 (${sillAdRem})`;
  } else {
    $('sill-drop-group').style.display = 'none';
  }
  const fishCount = state.inventory.fish || 0;
  const wandBtn = $('btn-play-wand');
  if (wandBtn) {
    if (!inWalkCutscene && state.status === 'home' && !view.hasPendingReunion) {
      wandBtn.style.display = 'flex';
      const todayKey = new Date((state.now || Date.now()) + 8 * HOUR).toISOString().slice(0, 10);
      const playedToday = state.playStats?.dayKey === todayKey ? (state.playStats.count || 0) : 0;
      $('wand-play-label').textContent = playedToday < 3 ? `逗它玩 (${playedToday}/3)` : '逗它玩';
    } else {
      wandBtn.style.display = 'none';
    }
  }
  if (!inWalkCutscene && state.status === 'home' && !view.hasPendingReunion && fishCount > 0) {
    $('btn-feed-snack').style.display = 'flex';
    $('snack-count').textContent = `喂小鱼干 (${fishCount})`;
  } else {
    $('btn-feed-snack').style.display = 'none';
  }
  const rushRem = getAdRemaining(state, 'tripRush');
  const showRush = !inWalkCutscene && !decorMode && state.status === 'away' && Boolean(state.trip) && !view.hasPendingReunion && rushRem > 0;
  const rushBtn = $('btn-trip-rush');
  if (rushBtn) {
    rushBtn.style.display = showRush ? 'inline-flex' : 'none';
    if (showRush) {
      $('trip-rush-sub').textContent = state.trip?.cardSent ? `接团子回家 (${rushRem}/2)` : `咕咕加急 (${rushRem}/2)`;
    }
  }
  updateLiveTripCountdown(showRush, view.hasPendingReunion);

  // 5. 门口红丝带信捆火漆（重逢雪夜房或有积压未读信件时显示）
  const showBundle = isSnowRoom && (view.hasPendingReunion || view.unreadTotal >= 2);
  $('btn-bundle-seal').style.display = showBundle ? 'flex' : 'none';
  $('bundle-count').textContent = String(Math.max(view.unreadTotal, view.hasPendingReunion ? 5 : 0));

  // 6. 团子统一 6 帧序列图活态姿态 + 全屋自由漫步 + 互动逗猫棒实时追踪
  const actor = $('tuanzi-actor');
  const cushionUnderlay = $('tuanzi-cushion-underlay');
  const cushionUnderlayImg = $('tuanzi-cushion-underlay-img');
  const zzz = $('zzz-layer');
  const wandFx = $('wand-teaser-fx');
  const wasWalking = actor.classList.contains('is-walking');
  actor.className = 'tuanzi-actor';
  if (activeScene.actorClass) actor.classList.add(activeScene.actorClass);
  if (state.winterScarfUnlocked) actor.classList.add('has-scarf');
  if (wandFx) wandFx.classList.toggle('active', !decorMode && !wandMode && animOverride === 'play');

  if (cushionUnderlay) {
    cushionUnderlay.className = 'tuanzi-cushion-underlay';
    if (activeScene.actorClass) cushionUnderlay.classList.add(activeScene.actorClass);
    if (cushionUnderlayImg) {
      const cushionItem = eq.cushion ? DECOR_ITEMS[eq.cushion] : null;
      const targetCushionSrc = isWide
        ? (cushionItem?.patch || './assets/decor/cushion-floral.webp')
        : (willUseSheetPose ? './assets/decor/cushion-floral.webp' : './assets/cat/tuanzi-note.webp');
      if (cushionUnderlayImg.getAttribute('src') !== targetCushionSrc) {
        cushionUnderlayImg.setAttribute('src', targetCushionSrc);
      }
    }
  }

  let resolvedPose = 'nap';
  let resolvedSrc = outfit.napSprite || './assets/cat/tuanzi-nap.webp';
  let resolvedUsesSheet = false;
  let showCushionUnderlay = false;
  let isWalkingPose = false;
  let customLeftPct = null;
  let customBottomPx = null;

  const applySheetClasses = (poseId, onCushion) => {
    const spec = CAT_SHEET_SPECS[poseId];
    if (!spec) return;
    resolvedUsesSheet = true;
    actor.classList.add('uses-sheet');
    if (spec.wide) actor.classList.add('sheet-wide-pose');
    if (onCushion) {
      actor.classList.add('on-cushion-seat');
      if (eq.cushion === 'cushion-cloud') actor.classList.add('on-cloud-cushion');
      if (!isWide) showCushionUnderlay = true;
    } else {
      actor.classList.add('is-roam-spot');
    }
  };

  if (decorMode) {
    resolvedSrc = outfit.waitSprite || './assets/cat/tuanzi-wait.webp';
    actor.classList.add('pose-wait');
    zzz.classList.remove('show');
    resolvedPose = 'wait';
  } else if (wandMode) {
    resolvedPose = 'play';
    resolvedSrc = CAT_SHEET_SPECS.play.src;
    actor.classList.add('pose-play', 'wand-controlled');
    applySheetClasses('play', true);
    zzz.classList.remove('show');
  } else if (animOverride === 'departing') {
    resolvedSrc = './assets/cat/tuanzi-walk-out-1.webp';
    actor.classList.add('pose-departing', 'is-walking');
    zzz.classList.remove('show');
    resolvedPose = 'departing';
    showCushionUnderlay = !isWide;
    isWalkingPose = true;
  } else if (animOverride === 'roam-right' || animOverride === 'roam-left') {
    resolvedPose = animOverride;
    resolvedSrc = CAT_SHEET_SPECS[animOverride].src;
    actor.classList.add('pose-departing', 'is-walking', 'uses-sheet');
    resolvedUsesSheet = true;
    zzz.classList.remove('show');
    isWalkingPose = true;
  } else if (animOverride === 'wave') {
    resolvedSrc = './assets/cat/tuanzi-wave.webp';
    actor.classList.add('pose-wave');
    zzz.classList.remove('show');
    resolvedPose = 'wave';
    showCushionUnderlay = !isWide;
  } else if (animOverride === 'returning') {
    resolvedSrc = './assets/cat/tuanzi-walk-in-1.webp';
    actor.classList.add('pose-returning', 'is-walking');
    zzz.classList.remove('show');
    resolvedPose = 'returning';
    showCushionUnderlay = !isWide;
    isWalkingPose = true;
  } else if (animOverride && (CAT_SHEET_SPECS[animOverride] || CAT_POSE_SPRITES[animOverride])) {
    resolvedPose = animOverride;
    actor.classList.add(`pose-${animOverride}`);
    zzz.classList.remove('show');
    if (CAT_SHEET_SPECS[animOverride]) {
      resolvedSrc = CAT_SHEET_SPECS[animOverride].src;
      const onCushion = !isWide || catRoamSpot === 'cushion';
      applySheetClasses(animOverride, onCushion);
      if (!onCushion) {
        const sp = getWideRoamSpot(catRoamSpot, eq);
        customLeftPct = sp.left;
        customBottomPx = sp.bottom;
      }
    } else {
      resolvedSrc = CAT_POSE_SPRITES[animOverride];
      if (animOverride.startsWith('floor-') && isWide) {
        const sp = getWideRoamSpot(catRoamSpot, eq);
        customLeftPct = sp.left;
        customBottomPx = catRoamSpot === 'cushion' ? 150 : sp.bottom;
      }
    }
  } else if (usesCustomNoteOnCushion) {
    resolvedSrc = './assets/cat/tuanzi-note.webp';
    actor.classList.add('pose-custom-note');
    zzz.classList.remove('show');
    resolvedPose = 'custom-note';
    customLeftPct = WIDE_ROAM_SPOTS.cushion.left;
    customBottomPx = eq.cushion === 'cushion-cloud' ? 156 : 158;
  } else if (state.status === 'away') {
    resolvedSrc = './assets/cat/tuanzi-note.webp';
    actor.classList.add('pose-note');
    zzz.classList.remove('show');
    resolvedPose = 'note';
  } else if (view.hasPendingReunion) {
    resolvedSrc = './assets/cat/tuanzi-wave.webp';
    actor.classList.add('pose-reunion');
    zzz.classList.remove('show');
    showCatRibbon('你回来啦，下雪那天我给你留了礼物。', 0);
    resolvedPose = 'reunion';
  } else if (state.pack.food) {
    resolvedSrc = outfit.waitSprite || './assets/cat/tuanzi-wait.webp';
    actor.classList.add('pose-wait');
    zzz.classList.remove('show');
    resolvedPose = 'wait';
  } else if (isRoamingAwayFromCushion) {
    const sp = getWideRoamSpot(catRoamSpot, eq);
    const rp = autoIdlePose || 'diary';
    resolvedPose = rp;
    actor.classList.add(`pose-${rp}`);
    customLeftPct = sp.left;
    customBottomPx = sp.bottom;
    if (CAT_SHEET_SPECS[rp]) {
      resolvedSrc = CAT_SHEET_SPECS[rp].src;
      applySheetClasses(rp, false);
    } else {
      resolvedSrc = CAT_POSE_SPRITES[rp] || CAT_POSE_SPRITES['floor-peek'];
    }
    zzz.classList.toggle('show', rp === 'nap' || rp === 'floor-nap');
  } else if (outfit.id !== 'outfit-default') {
    const idlePose = autoIdlePose === 'wait' ? 'wait' : 'nap';
    resolvedPose = idlePose;
    if (idlePose === 'wait') {
      resolvedSrc = outfit.waitSprite || './assets/cat/tuanzi-wait.webp';
      actor.classList.add('pose-wait');
      zzz.classList.remove('show');
    } else {
      resolvedSrc = outfit.napSprite || './assets/cat/tuanzi-nap.webp';
      actor.classList.add('pose-nap');
      zzz.classList.add('show');
    }
  } else {
    const rawIdle = (autoIdlePose && !autoIdlePose.startsWith('floor-'))
      ? autoIdlePose
      : getHomeIdlePose(state, getLiveNow());
    const idlePose = CAT_SHEET_SPECS[rawIdle] ? rawIdle : 'nap';
    resolvedPose = idlePose;
    resolvedSrc = CAT_SHEET_SPECS[idlePose].src;
    actor.classList.add(`pose-${idlePose}`);
    applySheetClasses(idlePose, true);
    zzz.classList.toggle('show', idlePose === 'nap');
  }

  if (!isWalkingPose && resolvedPose !== 'wave') {
    if (customLeftPct !== null) {
      actor.style.left = `${customLeftPct}%`;
      actor.style.bottom = `${customBottomPx}px`;
      actor.style.transform = '';
      actor.style.opacity = '';
    } else if (wasWalking || actor.style.left) {
      actor.style.left = '';
      actor.style.bottom = '';
      actor.style.transform = '';
      actor.style.opacity = '';
    }
  }
  if (!wandMode) {
    const wrapEl = $('tuanzi-anim-wrap');
    if (wrapEl && wrapEl.style.transform) wrapEl.style.transform = '';
  }
  if (zzz) {
    const isVeranda = activeScene.id === 'sunset-veranda';
    const zLeft = customLeftPct !== null ? customLeftPct - 1.5 : (isVeranda ? 52 : isWide ? 45.2 : 56);
    const zBot = customBottomPx !== null ? customBottomPx + 106 : (isVeranda ? 376 : isWide ? 268 : 300);
    zzz.style.left = `${zLeft}%`;
    zzz.style.bottom = `${zBot}px`;
  }
  if (cushionUnderlay) {
    cushionUnderlay.classList.toggle('show', showCushionUnderlay);
  }
  syncCatSpriteAnimation(resolvedPose, resolvedSrc, resolvedUsesSheet);
  currentCatPose = resolvedPose;

  // 7. 底部导航 vs 重逢手账入口
  if (view.hasPendingReunion) {
    $('bottom-nav').style.display = 'none';
    $('rug-whisper').style.display = 'none';
    $('reunion-cta').style.display = 'flex';
    $('reunion-cta-sub').textContent = `离开的这 ${state.reunion.awayDays} 天，已被记进了手账里`;
  } else {
    $('reunion-cta').style.display = 'none';
    $('bottom-nav').style.display = 'flex';
    $('rug-whisper').style.display = 'block';
    if (resolvedPose === 'departing') {
      $('rug-whisper').textContent = '团子背着小布包迈着轻快的小碎步往木门走去……';
    } else if (resolvedPose === 'roam-right' || resolvedPose === 'roam-left') {
      $('rug-whisper').textContent = '团子迈着小碎步在宽敞的小窝里悠闲散步……';
    } else if (resolvedPose === 'wave') {
      $('rug-whisper').textContent = '团子在木门边回头挥了挥毛茸茸的小爪子，约定路上寄信给你。';
    } else if (resolvedPose === 'returning') {
      $('rug-whisper').textContent = '门口铃铛叮咚一响，团子背着贝壳挂饰小跑回家啦！';
    } else if (state.status === 'away') {
      if (state.trip?.isEmptyBag) {
        $('rug-whisper').textContent = '团子空着小布包出门去附近溜达啦，坐垫上留了一张爪印纸条。';
      } else {
        const foodName = ITEMS[state.trip?.food]?.name || '行囊';
        $('rug-whisper').textContent = `团子背着「${foodName}」出门旅行了，坐垫上留了一张爪印纸条。`;
      }
    } else if (resolvedPose === 'floor-peek') {
      $('rug-whisper').textContent = catRoamSpot === 'window'
        ? '团子扒在阳光窗边踮起小脚，正好奇地望着窗外风景呢！'
        : '团子立在展示墙前面，歪头欣赏你挂上墙的中国明信片。';
    } else if (resolvedPose === 'floor-nap') {
      $('rug-whisper').textContent = catRoamSpot === 'window'
        ? '团子在窗边暖融融的阳光格里团成一只毛绒球睡着了。'
        : '团子舒舒服服地蜷在新软坐垫里打起轻柔小呼噜。';
    } else if (resolvedPose === 'floor-groom') {
      $('rug-whisper').textContent = '团子正坐在木地板上舔舔小白爪认真理毛，软乎乎的。';
    } else if (resolvedPose === 'floor-sit') {
      $('rug-whisper').textContent = catRoamSpot === 'wall'
        ? '团子乖巧地蹲在明信片墙与猫爬架旁，亮晶晶地看着你。'
        : '团子乖乖坐在新软垫上抬头看你，左右滑一滑可以逛遍整间小窝。';
    } else if (resolvedPose === 'belly') {
      $('rug-whisper').textContent = '团子开心得翻出软肚皮，四只小肉垫在空中一晃一晃。';
    } else if (resolvedPose === 'knead') {
      $('rug-whisper').textContent = '团子眯着眼在软坐垫上左踩右踩，正认真给你踩奶呢。';
    } else if (resolvedPose === 'curious') {
      $('rug-whisper').textContent = '团子歪着小脑袋瞪大绿眼睛看你，悄悄眨了眨眼。';
    } else if (resolvedPose === 'yawn') {
      $('rug-whisper').textContent = '团子张大嘴巴打了个圆滚滚的哈欠，粉红小舌头卷了起来。';
    } else if (wandMode) {
      $('rug-whisper').textContent = '左右晃动羽毛逗猫棒，团子会跟着小羽毛转头、左右出爪扑抓！';
    } else if (resolvedPose === 'diary') {
      $('rug-whisper').textContent = '团子正趴着握小木笔写旅行手账，时不时托腮畅想下一站风景。';
    } else if (resolvedPose === 'yarn') {
      $('rug-whisper').textContent = '团子抱起暖橘色毛线球滚来滚去，小爪子拍得停不下来！';
    } else if (resolvedPose === 'tea') {
      $('rug-whisper').textContent = '团子双手捧着冒热气的小茶杯吹凉暖爪，整间屋子都暖融融的。';
    } else if (resolvedPose === 'loaf') {
      $('rug-whisper').textContent = '团子把两只白爪爪揣进胸口，慢悠悠地对你眨着绿眼睛。';
    } else if (resolvedPose === 'purr') {
      $('rug-whisper').textContent = '团子眯起眼睛使劲蹭着你的手心，喉咙里咕噜咕噜响。';
    } else if (resolvedPose === 'eat') {
      $('rug-whisper').textContent = '团子抱着香酥小鱼干咔哧咔哧嚼得腮帮子鼓鼓的。';
    } else if (resolvedPose === 'play') {
      $('rug-whisper').textContent = '团子瞪大圆眼睛左右开弓，跟着羽毛逗猫棒连环扑腾！';
    } else if (resolvedPose === 'grumpy') {
      $('rug-whisper').textContent = '团子把耳朵压成飞机耳回头瞪你，尾巴气鼓鼓地蓬起来。';
    } else if (resolvedPose === 'groom') {
      $('rug-whisper').textContent = '团子正坐在软坐垫上舔舔爪子又洗洗脸，毛茸茸的好软。';
    } else if (resolvedPose === 'stretch') {
      $('rug-whisper').textContent = '团子伸了个大懒腰舒展筋骨，正等你摸摸它或陪它玩。';
    } else if (state.pack.food) {
      $('rug-whisper').textContent = '布包装好啦，你可以轻推小门送它走，或等离开后悄悄出发。';
    } else if (!activeScene.supportsDecor) {
      $('rug-whisper').textContent = activeScene.whisper;
    } else if (deskItem) {
      $('rug-whisper').textContent = `${deskItem.name}亮着暖光，左右滑一滑可以逛遍窗边、客厅与明信片墙。`;
    } else if (outfit.id === 'outfit-postman') {
      $('rug-whisper').textContent = '团子戴着云邮局小圆帽，在午后阳光里打起了呼噜。';
    } else if (outfit.id === 'outfit-redscarf') {
      $('rug-whisper').textContent = '团子把小爪子缩进红绒围巾里，暖烘烘地眯起了眼。';
    } else {
      $('rug-whisper').textContent = activeScene.whisper;
    }
  }

  // 信箱火漆未读角标
  if (view.unreadTotal > 0) {
    $('mail-badge').style.display = 'flex';
    $('mail-badge-num').textContent = String(view.unreadTotal);
  } else {
    $('mail-badge').style.display = 'none';
  }

  // 手账里程碑可领奖角标
  const msSummary = getTotalClaimableMilestones(state);
  const scrapBadge = $('scrapbook-badge');
  if (scrapBadge) {
    if (msSummary.total > 0) {
      scrapBadge.style.display = 'flex';
      $('scrapbook-badge-num').textContent = String(msSummary.total);
    } else {
      scrapBadge.style.display = 'none';
    }
  }

  // 新手前 3 分钟非阻塞轻气泡引导（走路告别过场期间先礼貌隐藏）
  const obEl = $('onboarding-bubble');
  if (obEl) {
    const cue = (decorMode || inWalkCutscene) ? null : getOnboardingCue(state);
    if (cue) {
      obEl.style.display = 'flex';
      obEl.classList.toggle('at-top', state.status === 'away');
      obEl.dataset.target = cue.target;
      $('onboarding-step').textContent = `新手引导 ${cue.step}/${cue.total}`;
      $('onboarding-text').textContent = cue.text;
      $('onboarding-cta').textContent = `${cue.ctaLabel} ›`;
    } else {
      obEl.style.display = 'none';
    }
  }
}

/* =========================================================
   RENDER: LIVE 2-SCREEN WIDE DECORATION DRAWER (21位自由装扮 + 明信片上墙)
   ========================================================= */
function spawnSlotSparkles(slotId) {
  const slot = DECOR_SLOT_MAP[slotId];
  if (!slot) return;
  const worldEl = $('nook-world');
  const wr = worldEl ? worldEl.getBoundingClientRect() : { width: 844, height: 844 };
  const cx = ((slot.box.left + slot.box.width * 0.5) / 100) * (wr.width || 844);
  const cy = ((slot.box.top + slot.box.height * 0.5) / 100) * (wr.height || 844);
  atmosphere.spawnBurst(cx, cy, 'reunion');
}

function renderDecorDrawer() {
  if (!decorMode) return;
  document.querySelectorAll('#decor-tabs .d-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.dtab === decorTab);
  });

  const view = getDerivedView(state);
  const gridEl = $('decor-grid');

  // 1. 专属「场景」图鉴页签：5 套 2 屏全景四季（保留全套摆件！）+ 1 套落日木廊
  if (decorTab === 'scene') {
    const isAuto = !state.sceneOverride;
    $('decor-slot-hint').innerHTML = `
      <span>当前实景：<b>${view.activeScene.name}</b>（切四季保留全套摆件）</span>
      ${isAuto ? '' : '<button class="craft-btn scene-auto-link" id="btn-scene-auto">随节气自动</button>'}
    `;
    gridEl.innerHTML = ROOM_SCENES.map(sc => {
      const isCur = view.activeSceneId === sc.id;
      return `
        <button class="craft-btn decor-card scene-card ${isCur ? 'equipped' : ''}" data-pick-scene="${sc.id}">
          <img class="thumb" src="${sc.thumb}" alt="${sc.name}" />
          <div class="d-name">${sc.name}</div>
          <div class="d-state ${isCur ? 'on' : 'ready'}">${isCur ? '当前实景' : sc.badge}</div>
        </button>
      `;
    }).join('');
    $('decor-progress').textContent = `已收录手绘实景 ${ROOM_SCENES.length} / ${ROOM_SCENES.length} 套`;

    $('btn-scene-auto')?.addEventListener('click', () => {
      sound.paperTurn();
      commit(setSceneOverride(state, null));
      showToast('已恢复随公历四季与天气自动变换场景');
    });
    gridEl.querySelectorAll('[data-pick-scene]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.pickScene;
        const sc = ROOM_SCENE_MAP[sid];
        if (!sc) return;
        sound.decorSnap();
        let next = setSceneOverride(state, sid);
        next.weatherOverride = null;
        commit(next);
        const { worldW, viewH } = getWideMetrics();
        atmosphere.spawnBurst(worldW * 0.48, viewH * 0.42, 'chime');
        showToast(`已切换至「${sc.fullTitle}」`);
      });
    });
    return;
  }

  const slotObj = selectedDecorSlot ? DECOR_SLOT_MAP[selectedDecorSlot] : null;

  // 2. 专属「明信片展示墙」画框装裱选择器（wallFrame1..3：任选已显影的中国明信片装框上墙！）
  if (slotObj && slotObj.category === 'postcardFrame') {
    const wallCards = state.wallPostcards || {};
    const curCardId = wallCards[slotObj.id] || null;
    const developedList = [];
    const seen = new Set();
    for (const c of state.postcards || []) {
      if (c.developed && POSTCARD_POOL[c.templateId] && !seen.has(c.templateId)) {
        seen.add(c.templateId);
        developedList.push(POSTCARD_POOL[c.templateId]);
      }
    }
    const undevelopedHint = (state.postcards || [])
      .filter(c => !c.developed && POSTCARD_POOL[c.templateId] && !seen.has(c.templateId))
      .slice(0, 3)
      .map(c => POSTCARD_POOL[c.templateId]);

    $('decor-slot-hint').innerHTML = `<span>当前选中：<b>${slotObj.label}</b></span><span>已显影 ${developedList.length} 张可上墙</span>`;
    const cards = developedList.map(tpl => {
      const isHere = curCardId === tpl.id;
      const inOther = !isHere && WALL_FRAME_SLOT_IDS.some(fid => wallCards[fid] === tpl.id);
      return `
        <button class="craft-btn decor-card postcard-card ${isHere ? 'equipped' : ''}" data-wall-pick="${tpl.id}">
          <img class="thumb" src="${resolvePostcardThumbUrl(tpl)}" alt="${tpl.title}" />
          <div class="d-name">${tpl.city ? `${tpl.city}·${tpl.title.slice(0, 4)}` : tpl.title}</div>
          <div class="d-state ${isHere ? 'on' : 'ready'}">${isHere ? '已挂此框' : inOther ? '移到此框' : '挂上展示墙'}</div>
        </button>
      `;
    });
    for (const tpl of undevelopedHint) {
      cards.push(`
        <button class="craft-btn decor-card postcard-card locked" data-wall-locked="${tpl.id}">
          <img class="thumb" src="${resolvePostcardThumbUrl(tpl)}" alt="${tpl.title}" />
          <div class="d-name">${tpl.city ? `${tpl.city}·${tpl.title.slice(0, 4)}` : tpl.title}</div>
          <div class="d-state gacha">待显影解锁</div>
        </button>
      `);
    }
    cards.push(`
      <button class="craft-btn decor-card ${!curCardId ? 'equipped' : ''}" data-wall-clear="${slotObj.id}">
        <div class="empty-icon-ring">×</div>
        <div class="d-name">暂空画框</div>
        <div class="d-state empty">${!curCardId ? '已留白' : '取下明信片'}</div>
      </button>
    `);
    gridEl.innerHTML = cards.join('');
    $('decor-progress').textContent = `展示墙已挂 ${WALL_FRAME_SLOT_IDS.filter(f => wallCards[f]).length} / 3 框 · 拼完 24 片即可上墙`;

    gridEl.querySelectorAll('[data-wall-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        const cid = btn.dataset.wallPick;
        const res = equipWallPostcard(state, slotObj.id, cid);
        if (res.ok) {
          sound.decorSnap();
          spawnSlotSparkles(slotObj.id);
          commit(res.state);
          showToast(`已将《${res.card.fullTitle || res.card.title}》装框挂上展示墙`);
        }
      });
    });
    gridEl.querySelectorAll('[data-wall-locked]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tpl = POSTCARD_POOL[btn.dataset.wallLocked];
        showToast(`去信箱拼完 24 片显影《${tpl?.fullTitle || '这张明信片'}》，就能挂上展示墙啦`);
      });
    });
    gridEl.querySelectorAll('[data-wall-clear]').forEach(btn => {
      btn.addEventListener('click', () => {
        const res = equipWallPostcard(state, slotObj.id, null);
        if (res.ok) {
          sound.paperTurn();
          commit(res.state);
          showToast('已取下该画框明信片');
        }
      });
    });
    return;
  }

  // 3. 常规家具 / 书架自由混搭 / 地毯坐垫 / 猫家具 / 团子穿搭
  const eq = state.equippedDecor || {};
  const owned = state.ownedDecor || [];
  const allItems = Object.values(DECOR_ITEMS);

  let targetSlotId = slotObj && slotObj.tab === decorTab ? slotObj.id : null;
  let list;
  if (targetSlotId) {
    list = allItems.filter(it => isDecorAllowedInSlot(targetSlotId, it.id));
    $('decor-slot-hint').innerHTML = `<span>当前选中：<b>${slotObj.label}</b></span><span>点房间虚线框或下方换上</span>`;
  } else {
    const matchingSlots = DECOR_SLOTS.filter(s => s.tab === decorTab && s.category !== 'postcardFrame').map(s => s.id);
    list = allItems.filter(it => matchingSlots.some(sid => isDecorAllowedInSlot(sid, it.id)));
    const names = DECOR_SLOTS.filter(s => s.tab === decorTab).map(s => s.short).slice(0, 4).join(' / ');
    $('decor-slot-hint').innerHTML = `<span>范围：${names}</span><span>点上方虚线框可精准指定槽位</span>`;
  }

  list = [...list].sort((a, b) => {
    const sa = targetSlotId ? (eq[targetSlotId] === a.id ? 2 : owned.includes(a.id) ? 1 : 0) : (findEquippedSlotForItem(eq, a.id) ? 2 : owned.includes(a.id) ? 1 : 0);
    const sb = targetSlotId ? (eq[targetSlotId] === b.id ? 2 : owned.includes(b.id) ? 1 : 0) : (findEquippedSlotForItem(eq, b.id) ? 2 : owned.includes(b.id) ? 1 : 0);
    return sb - sa;
  });

  const cards = list.map(item => {
    const isOwned = owned.includes(item.id);
    const placedSlot = findEquippedSlotForItem(eq, item.id);
    const isHere = targetSlotId ? eq[targetSlotId] === item.id : Boolean(placedSlot);
    const isElsewhere = Boolean(targetSlotId && placedSlot && placedSlot !== targetSlotId);
    const stateCls = isHere ? 'on' : isOwned ? 'ready' : 'gacha';
    const stateText = isHere
      ? '已摆放'
      : isElsewhere
        ? `移至此位`
        : isOwned
          ? '点击换上'
          : item.source.replace('摇奖·暖金珍品', '摇奖·金珠');
    const resolvedSlot = targetSlotId || item.slot;
    return `
      <button class="craft-btn decor-card ${isHere ? 'equipped' : ''} ${!isOwned ? 'locked' : ''}"
        data-decor-id="${item.id}" data-decor-slot="${resolvedSlot}">
        <img class="thumb" src="${item.thumb}" alt="${item.name}" />
        <div class="d-name">${item.name}</div>
        <div class="d-state ${stateCls}">${stateText}</div>
      </button>
    `;
  });

  if (targetSlotId && targetSlotId !== 'outfit') {
    const isEmpty = !eq[targetSlotId];
    cards.push(`
      <button class="craft-btn decor-card ${isEmpty ? 'equipped' : ''}" data-decor-clear="${targetSlotId}">
        <div class="empty-icon-ring">×</div>
        <div class="d-name">暂空此位</div>
        <div class="d-state empty">${isEmpty ? '已留白' : '收起摆件'}</div>
      </button>
    `);
  }

  gridEl.innerHTML = cards.join('');
  $('decor-progress').textContent = `已收集小窝家具 ${owned.length} / ${allItems.length} 件`;

  gridEl.querySelectorAll('[data-decor-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.decorId;
      const slotId = btn.dataset.decorSlot;
      const item = DECOR_ITEMS[id];
      if (!state.ownedDecor?.includes(id)) {
        showToast(`「${item.name}」可在奶奶的黄铜摇奖匣摇出哦`);
        return;
      }
      selectedDecorSlot = slotId;
      const res = equipDecor(state, slotId, id);
      if (res.ok) {
        sound.decorSnap();
        focusCameraForDecorSlot(slotId);
        spawnSlotSparkles(slotId);
        commit(res.state);
        showToast(`已换上「${item.name}」`);
      }
    });
  });

  gridEl.querySelectorAll('[data-decor-clear]').forEach(btn => {
    btn.addEventListener('click', () => {
      const slotId = btn.dataset.decorClear;
      const res = equipDecor(state, slotId, null);
      if (res.ok) {
        sound.paperTurn();
        commit(res.state);
        showToast('已收起此处摆件，保留留白呼吸感');
      }
    });
  });
}

/* =========================================================
   RENDER: GRANDMA'S BRASS GARAPON GACHA (奶奶的黄铜摇奖匣)
   ========================================================= */
function renderGachaScreen() {
  const tickets = state.tickets || 0;
  const pityLeft = Math.max(1, GACHA_CONFIG.pityMax - (state.gachaPity || 0));

  $('gacha-tickets').textContent = `${tickets} 券`;
  $('gacha-coins').textContent = String(state.coins);
  $('gacha-pity-text').innerHTML = pityLeft <= 1
    ? `<b>下一次必出</b> 暖金·小窝珍品！`
    : `再摇 <b>${pityLeft} 次</b> 必出暖金·小窝珍品`;

  $('gacha-1-cost').innerHTML = tickets >= 1
    ? `<img src="./assets/icons/raffle-ticket.webp" alt="" />消耗 1 副券`
    : `<img src="./assets/icons/coin.webp" alt="" />${GACHA_CONFIG.singleCoins} 金币`;

  $('gacha-5-cost').innerHTML = tickets >= 5
    ? `<img src="./assets/icons/raffle-ticket.webp" alt="" />消耗 5 副券 · 必出红/金`
    : `<img src="./assets/icons/coin.webp" alt="" />${GACHA_CONFIG.fiveCoins} 金币 · 必出红/金`;

  const gachaAdRem = getAdRemaining(state, 'gachaFree');
  const gachaAdBtn = $('btn-gacha-ad');
  if (gachaAdBtn) {
    gachaAdBtn.classList.toggle('exhausted', gachaAdRem <= 0);
    $('gacha-ad-text').textContent = gachaAdRem > 0
      ? `帮奶奶擦亮摇奖匣 · 看视频免费领 1 张副券 (今日 ${gachaAdRem}/3)`
      : '今日帮奶奶擦亮摇奖匣已领完，明日再来吧';
  }

  renderGachaRevealModal();
}

function renderGachaRevealModal() {
  const modal = $('gacha-reveal-modal');
  if (!lastGachaResults || !lastGachaResults.length) {
    modal.classList.add('hidden');
    modal.innerHTML = '';
    return;
  }
  modal.classList.remove('hidden');

  if (lastGachaResults.length === 1) {
    const r = lastGachaResults[0];
    const ball = GACHA_CONFIG.balls[r.tier] || GACHA_CONFIG.balls.green;
    const isPlaceable = Boolean(r.decorId && DECOR_ITEMS[r.decorId]);
    modal.innerHTML = `
      <div class="reveal-ball-header">
        <img src="${ball.icon}" alt="${ball.name}" />
        <div class="r-title">摇出${ball.badge}</div>
      </div>
      <div class="gift-slip">
        <img class="tape-top" src="./assets/uikit/washi-tape.webp" alt="" />
        <div class="rarity-stamp ${r.tier}">${ball.badge}${r.isNew ? ' · 新收录' : ''}</div>
        <div class="gift-art-stage ${isPlaceable ? '' : 'icon-mode'}">
          <img src="${r.thumb}" alt="${r.name}" />
        </div>
        <div class="gift-name">${r.name}</div>
        <div class="gift-slot">${r.slotLabel}</div>
        <div class="gift-story">“${r.story}”</div>
        <div class="gift-bonus-note">
          <img src="./assets/icons/fish.webp" alt="" />
          <span>${r.bonusText}</span>
        </div>
      </div>
      <div class="reveal-actions">
        <button class="craft-btn btn-store-sm" id="btn-reveal-close">
          <img src="./assets/uikit/wood-oval.webp" alt="" />
          <span>${isPlaceable ? '先收进柜子' : '收进旧布包'}</span>
        </button>
        <button class="craft-btn btn-place-now" id="btn-reveal-primary">
          <img class="ribbon" src="./assets/uikit/paper-ribbon.webp" alt="" />
          <span>${isPlaceable ? '立刻摆进小窝' : '再摇一次'}</span>
          <img class="seal" src="./assets/uikit/wax-paw.webp" alt="" />
        </button>
      </div>
    `;
    $('btn-reveal-close').addEventListener('click', () => {
      lastGachaResults = null;
      sound.paperTurn();
      renderGachaRevealModal();
    });
    $('btn-reveal-primary').addEventListener('click', () => {
      if (isPlaceable) {
        const res = equipDecor(state, r.slot, r.decorId);
        lastGachaResults = null;
        if (res.ok) state = res.state;
        saveState(state);
        setScreen('nook');
        sound.decorSnap();
        spawnSlotSparkles(r.slot);
        showCatRibbon(`哇！「${r.name}」摆进小窝里真好看！`, 3600);
      } else {
        lastGachaResults = null;
        renderGachaRevealModal();
        triggerGachaDraw(1);
      }
    });
  } else {
    const newDecorList = lastGachaResults.filter(r => r.decorId && DECOR_ITEMS[r.decorId]);
    const topBall = lastGachaResults.some(r => r.tier === 'gold')
      ? GACHA_CONFIG.balls.gold
      : GACHA_CONFIG.balls.red;
    modal.innerHTML = `
      <div class="reveal-ball-header">
        <img src="${topBall.icon}" alt="" />
        <div class="r-title">五连福引礼单</div>
      </div>
      <div class="gift-slip" style="padding:18px 14px 14px;">
        <img class="tape-top" src="./assets/uikit/washi-tape.webp" alt="" />
        <div class="five-pull-list">
          ${lastGachaResults.map(r => {
            const b = GACHA_CONFIG.balls[r.tier] || GACHA_CONFIG.balls.green;
            return `
              <div class="five-row ${r.tier}">
                <img class="f-ball" src="${b.icon}" alt="${b.name}" />
                <img class="f-thumb" src="${r.thumb}" alt="${r.name}" />
                <div class="f-info">
                  <strong>${r.name}${r.isNew ? '（新）' : ''}</strong>
                  <span>${r.slotLabel} · ${r.bonusText}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
      <div class="reveal-actions">
        <button class="craft-btn btn-store-sm" id="btn-reveal-close">
          <img src="./assets/uikit/wood-oval.webp" alt="" />
          <span>全部收下</span>
        </button>
        <button class="craft-btn btn-place-now" id="btn-reveal-primary">
          <img class="ribbon" src="./assets/uikit/paper-ribbon.webp" alt="" />
          <span>${newDecorList.length ? '一键摆进小窝' : '再去装扮小窝'}</span>
          <img class="seal" src="./assets/uikit/wax-paw.webp" alt="" />
        </button>
      </div>
    `;
    $('btn-reveal-close').addEventListener('click', () => {
      lastGachaResults = null;
      sound.paperTurn();
      renderGachaRevealModal();
    });
    $('btn-reveal-primary').addEventListener('click', () => {
      for (const item of newDecorList) {
        const res = equipDecor(state, item.slot, item.decorId);
        if (res.ok) state = res.state;
      }
      lastGachaResults = null;
      saveState(state);
      if (newDecorList.length) {
        setScreen('nook');
        sound.celebrate();
        spawnSlotSparkles(newDecorList[0].slot);
        showCatRibbon(`小窝添了 ${newDecorList.length} 件新珍品，团子开心得转圈！`, 3800);
      } else {
        enterDecorMode('desk');
      }
    });
  }
}

function triggerGachaDraw(count = 1) {
  if (gachaSpinning) return;
  const res = spinGacha(state, count);
  if (!res.ok) {
    showToast(res.reason);
    return;
  }
  gachaSpinning = true;
  state = res.state;
  saveState(state);
  if (res.coinDelta && res.ledgerSource) void pushMainWalletDelta(res.ledgerSource, res.coinDelta);

  const stage = $('gacha-machine-stage');
  const trayBall = $('gacha-tray-ball');
  const bestTier = res.results.some(r => r.tier === 'gold')
    ? 'gold'
    : res.results.some(r => r.tier === 'red')
      ? 'red'
      : res.results.some(r => r.tier === 'blue')
        ? 'blue'
        : 'green';

  trayBall.src = GACHA_CONFIG.balls[bestTier].icon;
  trayBall.classList.remove('drop-in');
  trayBall.style.opacity = '0';
  stage.classList.add('spinning');
  sound.garaponCrank();
  renderGachaScreen();
  renderDebugDock();

  setTimeout(() => {
    stage.classList.remove('spinning');
    trayBall.style.opacity = '1';
    void trayBall.offsetWidth;
    trayBall.classList.add('drop-in');
    sound.ballDrop(bestTier);
  }, 660);

  setTimeout(() => {
    gachaSpinning = false;
    lastGachaResults = res.results;
    renderGachaScreen();
    renderNook();
  }, 1160);
}

/* =========================================================
   RENDER: OPEN CLOTH BAG (奶奶的旧布包 / 备品篮 / 招待碟)
   ========================================================= */
function renderBagScreen() {
  document.querySelectorAll('#bag-tabs .cloth-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.bagtab === bagSubTab);
  });

  const pocketsEl = $('bag-pockets');
  const trayEl = $('bag-tray');
  const catTabsEl = $('bag-cat-tabs');
  const whisperEl = $('bag-whisper');
  const sendBtn = $('btn-send-off');

  const view = getDerivedView(state);

  if (bagSubTab === 'bag') {
    const slots = [
      { key: 'food', label: '口粮', empty: '选份吃的' },
      { key: 'tool', label: '器物', empty: '可放器物' },
      { key: 'wish', label: '心愿', empty: '可放信物' },
    ];
    pocketsEl.innerHTML = slots.map(sl => {
      const itemId = state.pack[sl.key];
      const item = itemId ? ITEMS[itemId] : null;
      const isActiveCat = bagItemCat === sl.key;
      return `
        <button class="craft-btn pocket-slot ${isActiveCat ? 'cat-focus' : ''}" data-unslot="${sl.key}">
          <div class="pocket-circle">
            ${item ? `<img src="${item.icon}" alt="${item.name}" />` : `<span>${sl.empty}</span>`}
          </div>
          <div class="pocket-lbl">${item ? item.name : sl.label}</div>
        </button>
      `;
    }).join('');

    pocketsEl.querySelectorAll('[data-unslot]').forEach(btn => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.unslot;
        if (state.status === 'away') return showToast('团子正在外面旅行，回来再重新装包吧');
        if (!state.pack[slot]) {
          if (bagItemCat !== slot) {
            bagItemCat = slot;
            sound.paperTurn();
            renderBagScreen();
          }
          return;
        }
        bagItemCat = slot;
        sound.paperTurn();
        commit(packBag(state, { ...state.pack, [slot]: null }));
      });
    });

    whisperEl.textContent = state.status === 'away'
      ? '团子正背着旧布包在外面旅行，回来再给它换新行囊'
      : view.synergy
        ? view.synergy.whisper
        : state.pack.food
          ? '已装好口粮，可再添一件器物或心愿信物试试化学反应'
          : '空着包也能出门溜达，放上口粮与器物更能触发隐藏目的地';

    const whisperWrap = whisperEl?.parentElement;
    const fcEl = $('bag-forecast-card');
    if (fcEl) {
      if (state.status === 'away') {
        if (whisperWrap) whisperWrap.style.display = 'flex';
        fcEl.style.display = 'none';
      } else {
        if (whisperWrap) whisperWrap.style.display = 'none';
        const fc = getBagRouteForecast(state, state.pack);
        fcEl.style.display = 'flex';
        const regionChips = fc.regions.length
          ? `<div class="bf-chips">${fc.regions.map(r => `<span class="bf-chip ${fc.mode === 'wish_guaranteed' || fc.mode === 'synergy' ? 'gold' : ''}">${r.label}${typeof r.unseenCount === 'number' && r.total ? ` · 待收集 ${r.unseenCount}` : ''}</span>`).join('')}</div>`
          : '';
        fcEl.innerHTML = `
          <div class="bf-top">
            <span class="bf-head">${fc.headline}</span>
            ${fc.durationLabel ? `<span class="bf-dur">${fc.durationLabel}</span>` : ''}
          </div>
          ${regionChips}
          <div class="bf-tip">${fc.hintTip}</div>
        `;
      }
    }

    const catPools = {
      food: FOOD_ITEM_IDS,
      tool: TOOL_ITEM_IDS,
      wish: WISH_ITEM_IDS,
    };
    const ownedCountOf = (ids) => ids.filter(id => (state.inventory[id] || 0) > 0 || state.pack[ITEMS[id].slot] === id).length;

    if (catTabsEl) {
      catTabsEl.style.display = 'flex';
      catTabsEl.innerHTML = [
        { id: 'food', label: `吃的 ${ownedCountOf(FOOD_ITEM_IDS)}/${FOOD_ITEM_IDS.length}` },
        { id: 'tool', label: `器物 ${ownedCountOf(TOOL_ITEM_IDS)}/${TOOL_ITEM_IDS.length}` },
        { id: 'wish', label: `心愿 ${ownedCountOf(WISH_ITEM_IDS)}/${WISH_ITEM_IDS.length}` },
      ].map(tab => `
        <button class="craft-btn bcat-pill ${bagItemCat === tab.id ? 'active' : ''}" data-bag-cat="${tab.id}">${tab.label}</button>
      `).join('') + `<button class="craft-btn bcat-shop" id="btn-bag-to-shop">+ 杂货铺</button>`;

      catTabsEl.querySelectorAll('[data-bag-cat]').forEach(btn => {
        btn.addEventListener('click', () => {
          bagItemCat = btn.dataset.bagCat;
          sound.paperTurn();
          renderBagScreen();
        });
      });
      $('btn-bag-to-shop')?.addEventListener('click', () => {
        shopSubTab = bagItemCat;
        setScreen('shop');
      });
    }

    const rawIds = catPools[bagItemCat] || FOOD_ITEM_IDS;
    const order = [...rawIds].sort((a, b) => {
      const ia = ITEMS[a];
      const ib = ITEMS[b];
      const sa = state.pack[ia.slot] === a ? 3 : (state.inventory[a] || 0) > 0 ? 2 : (ia.price > 0 ? 1 : 0);
      const sb = state.pack[ib.slot] === b ? 3 : (state.inventory[b] || 0) > 0 ? 2 : (ib.price > 0 ? 1 : 0);
      return sb - sa;
    });
    trayEl.classList.add('has-cat-bar');
    trayEl.innerHTML = order.map(id => {
      const item = ITEMS[id];
      const inBag = state.pack[item.slot] === id;
      const count = state.inventory[id] || 0;
      const owned = item.permanent ? count > 0 : count > 0 || inBag;
      const cntLabel = inBag
        ? '在包里'
        : item.permanent
          ? (count > 0 ? '永久' : item.price > 0 ? `${item.price}金` : '剧情')
          : (count > 0 ? `余 ${count}` : `${item.price}金`);
      return `
        <button class="craft-btn tray-cell ${inBag ? 'in-bag' : ''} ${!owned ? 'depleted' : ''}" data-pick-item="${id}" title="${item.name} · ${item.shortDesc}">
          <img src="${item.icon}" alt="${item.name}" />
          <div class="t-name">${item.name}</div>
          <div class="t-cnt">${cntLabel}</div>
        </button>
      `;
    }).join('');

    trayEl.querySelectorAll('[data-pick-item]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (state.status === 'away') return showToast('团子出门中，回来后再装吧');
        const id = btn.dataset.pickItem;
        const item = ITEMS[id];
        const inBag = state.pack[item.slot] === id;
        const count = state.inventory[id] || 0;
        if (!inBag && count <= 0) {
          if (item.price > 0) {
            shopSubTab = item.slot;
            setScreen('shop');
            showToast(`「${item.name}」在拾光杂货铺有售，快去换一件吧`);
          } else {
            showToast(`「${item.name}」是旅途羁绊信物，多和伙伴通信就能收到`);
          }
          return;
        }
        sound.waxSnap();
        commit(packBag(state, { ...state.pack, [item.slot]: inBag ? null : id }));
      });
    });

    sendBtn.style.opacity = state.status === 'away' ? '0.5' : '1';
    sendBtn.querySelector('span').textContent = state.status === 'away'
      ? '团子正在旅途中'
      : state.pack.food
        ? '装好，送它出门'
        : (state.pack.tool || state.pack.wish)
          ? '轻装出门溜达'
          : '空包出门溜达';
  } else if (bagSubTab === 'pantry') {
    if (catTabsEl) catTabsEl.style.display = 'none';
    trayEl.classList.remove('has-cat-bar');
    if (whisperEl?.parentElement) whisperEl.parentElement.style.display = 'flex';
    if ($('bag-forecast-card')) $('bag-forecast-card').style.display = 'none';
    pocketsEl.innerHTML = state.pantry.map((fid, idx) => {
      const item = fid ? ITEMS[fid] : null;
      return `
        <button class="craft-btn pocket-slot" data-pantry-clear="${idx}">
          <div class="pocket-circle">
            ${item ? `<img src="${item.icon}" alt="${item.name}" />` : `<span>备粮位 ${idx + 1}</span>`}
          </div>
          <div class="pocket-lbl">${item ? item.name : '空着'}</div>
        </button>
      `;
    }).join('');

    pocketsEl.querySelectorAll('[data-pantry-clear]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.pantryClear);
        if (!state.pantry[idx]) return;
        sound.paperTurn();
        commit(togglePantrySlot(state, idx, state.pantry[idx]));
      });
    });

    whisperEl.textContent = '玄关备品篮：你离开多日时，团子会自己叼一份续行';
    const foods = [...FOOD_ITEM_IDS].sort((a, b) => ((state.inventory[b] || 0) > 0 ? 1 : 0) - ((state.inventory[a] || 0) > 0 ? 1 : 0));
    trayEl.innerHTML = foods.map(id => {
      const item = ITEMS[id];
      const cnt = state.inventory[id] || 0;
      return `
        <button class="craft-btn tray-cell ${cnt <= 0 ? 'depleted' : ''}" data-pantry-add="${id}">
          <img src="${item.icon}" alt="${item.name}" />
          <div class="t-name">${item.name}</div>
          <div class="t-cnt">${cnt > 0 ? `余 ${cnt}` : `${item.price}金`}</div>
        </button>
      `;
    }).join('');
    trayEl.querySelectorAll('[data-pantry-add]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.pantryAdd;
        const emptyIdx = state.pantry.findIndex(x => !x);
        if (emptyIdx === -1) return showToast('备品篮 3 格放满啦，点上方可取出');
        if ((state.inventory[id] || 0) <= 0) {
          shopSubTab = 'food';
          setScreen('shop');
          return showToast(`「${ITEMS[id].name}」用完啦，去杂货铺补一份吧`);
        }
        sound.waxSnap();
        commit(togglePantrySlot(state, emptyIdx, id));
      });
    });
    sendBtn.style.opacity = '1';
    sendBtn.querySelector('span').textContent = '放好备粮回小窝';
  } else {
    // 窗台招待碟
    if (catTabsEl) catTabsEl.style.display = 'none';
    trayEl.classList.remove('has-cat-bar');
    if (whisperEl?.parentElement) whisperEl.parentElement.style.display = 'flex';
    if ($('bag-forecast-card')) $('bag-forecast-card').style.display = 'none';
    const cur = state.treatDish ? ITEMS[state.treatDish] : null;
    pocketsEl.innerHTML = `
      <div></div>
      <button class="craft-btn pocket-slot" id="btn-clear-treat">
        <div class="pocket-circle">
          ${cur ? `<img src="${cur.icon}" alt="${cur.name}" />` : `<span>空瓷碟</span>`}
        </div>
        <div class="pocket-lbl">${cur ? cur.name : '未摆点心'}</div>
      </button>
      <div></div>
    `;
    $('btn-clear-treat')?.addEventListener('click', () => {
      if (!state.treatDish) return;
      sound.paperTurn();
      commit(setTreatDish(state, state.treatDish));
    });
    whisperEl.textContent = cur
      ? `窗台摆着「${cur.name}」，离线期间会吸引${NPCS[cur.treatTarget || 'apang'].name}来串门`
      : '在窗台小瓷碟放一份点心，路过的拾光镇熟人会进来留信';

    const treats = [...FOOD_ITEM_IDS].sort((a, b) => {
      const sa = state.treatDish === a ? 2 : (state.inventory[a] || 0) > 0 ? 1 : 0;
      const sb = state.treatDish === b ? 2 : (state.inventory[b] || 0) > 0 ? 1 : 0;
      return sb - sa;
    });
    trayEl.innerHTML = treats.map(id => {
      const item = ITEMS[id];
      const cnt = state.inventory[id] || 0;
      const active = state.treatDish === id;
      return `
        <button class="craft-btn tray-cell ${active ? 'in-bag' : ''} ${cnt <= 0 && !active ? 'depleted' : ''}" data-treat-pick="${id}">
          <img src="${item.icon}" alt="${item.name}" />
          <div class="t-name">${item.name}</div>
          <div class="t-cnt">${active ? '在碟上' : cnt > 0 ? `余 ${cnt}` : `${item.price}金`}</div>
        </button>
      `;
    }).join('');
    trayEl.querySelectorAll('[data-treat-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.treatPick;
        if (state.treatDish !== id && (state.inventory[id] || 0) <= 0) {
          shopSubTab = 'food';
          setScreen('shop');
          return showToast(`「${ITEMS[id].name}」没有余量啦，去杂货铺换一份吧`);
        }
        sound.waxSnap();
        commit(setTreatDish(state, id));
      });
    });
    sendBtn.style.opacity = '1';
    sendBtn.querySelector('span').textContent = '摆好点心回小窝';
  }
}

/* =========================================================
   RENDER: COTTON-PAPER BOOK SCREENS
   ========================================================= */
function renderBookScreen() {
  const el = $('book-content');
  if (activeScreen === 'reunion') renderReunionBook(el);
  else if (activeScreen === 'mailbox') renderMailboxBook(el);
  else if (activeScreen === 'shop') renderShopBook(el);
  else if (activeScreen === 'scrapbook') renderScrapbookBook(el);
}

function renderReunionBook(el) {
  const r = state.reunion;
  if (!r) { setScreen('nook'); return; }
  const page = r.pages[reunionPageIdx] || r.pages[0];
  const isLast = reunionPageIdx >= r.pages.length - 1;
  const cnNum = ['一', '二', '三', '四'][reunionPageIdx] || String(reunionPageIdx + 1);

  el.innerHTML = `
    <div class="book-top-bar">
      <button class="craft-btn ink-return" id="bk-close">
        <svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>
        <span>合上手账</span>
      </button>
      <div class="book-folio">第${cnNum}页 · 共四页</div>
    </div>

    <div class="book-scroll">
      <div class="book-heading">
        <h3>你不在的这 ${r.awayDays} 天</h3>
        <div class="date-line">${page.dateLine}</div>
      </div>

      <div class="ink-divider">
        <svg width="200" height="12" viewBox="0 0 200 12" fill="none">
          <path d="M8 6H82M118 6H192" stroke="#b8987d" stroke-width="1"/>
          <path d="M96 6C99 2 101 2 104 6C101 10 99 10 96 6Z" fill="#b8987d"/>
        </svg>
      </div>

      <div class="taped-photo">
        <img class="tape" src="./assets/uikit/washi-tape.webp" alt="" />
        <img class="pic" src="${page.photo}" alt="" />
        <div class="cap">
          <span>${page.photoCapLeft}</span>
          <span>${page.photoCapRight}</span>
        </div>
      </div>

      <div class="hand-prose">${page.prose}</div>

      <div class="margin-stamp-row">
        <img class="portrait" src="${page.stampPortrait}" alt="" />
        <div>
          <div class="ms-title">${page.stampTitle}</div>
          <div class="ms-sub">${page.stampSub}</div>
        </div>
      </div>
    </div>

    <div class="book-footer">
      <button class="craft-btn ink-turn" id="rn-prev" style="${reunionPageIdx === 0 ? 'opacity:0.35' : ''}">← 上一页</button>
      <button class="craft-btn wax-turn" id="rn-next">
        <span>${isLast ? (r.claimed ? '合上手账' : '收下重逢礼物') : '翻下一页'}</span>
        <img src="./assets/uikit/wax-paw.webp" alt="" />
      </button>
    </div>
  `;

  $('bk-close').addEventListener('click', () => setScreen('nook'));
  $('rn-prev').addEventListener('click', () => {
    if (reunionPageIdx > 0) {
      reunionPageIdx--;
      sound.paperTurn();
      renderReunionBook(el);
    }
  });
  $('rn-next').addEventListener('click', () => {
    if (!isLast) {
      reunionPageIdx++;
      sound.paperTurn();
      renderReunionBook(el);
    } else {
      if (!r.claimed) {
        const res = claimReunionGift(state);
        sound.celebrate();
        commit(res.state);
        if (res.coinDelta && res.ledgerSource) void pushMainWalletDelta(res.ledgerSource, res.coinDelta);
        setScreen('nook');
        atmosphere.spawnBurst(195, 580, 'reunion');
        showCatRibbon(`欢迎回家！收下红绒围巾和 +${res.coins} 主游戏金币`, 4200);
      } else {
        setScreen('nook');
      }
    }
  });
}

function renderMailboxBook(el) {
  const topTabs = `
    <div class="book-top-bar">
      <button class="craft-btn ink-return" id="bk-close">
        <svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>
        <span>回小窝</span>
      </button>
      <div class="book-tabs">
        <button class="craft-btn book-tab ${mailSubTab === 'postcards' ? 'active' : ''}" data-mtab="postcards">明信片</button>
        <button class="craft-btn book-tab ${mailSubTab === 'letters' ? 'active' : ''}" data-mtab="letters">拾光来信</button>
      </div>
    </div>
  `;

  if (mailSubTab === 'postcards') {
    const cards = state.postcards;
    if (!cards.length) {
      el.innerHTML = `${topTabs}<div class="hand-prose" style="margin-top:40px; text-indent:0;">信箱还空着。给团子装好旧布包，它出门以后就会给你寄来明信片。</div>`;
      bindBookCommon(el);
      return;
    }
    const card = cards.find(c => c.uid === selectedPostcardUid) || cards[0];
    selectedPostcardUid = card.uid;
    const tpl = POSTCARD_POOL[card.templateId];

    const cardIdx = cards.findIndex(c => c.uid === card.uid);
    const chinaStats = getChinaCollectionStats(state);
    const unlockedMore = card.developed || (state.unlockedMainGallery || []).includes(card.templateId);
    const hostProg24 = hostBridge?.host?.getPostcardProgress?.(card.templateId, 24);
    const saved24 = getWorkbenchProgress(state, card.uid, 24);
    const saved24Count = hostProg24 ? (hostProg24.placed || 0) : (saved24?.lockedIds?.length || 0);
    const cardThumbSrc = resolvePostcardThumbUrl(tpl);
    const cardFullSrc = resolvePostcardFullUrl(tpl);
    const regionShort = tpl.regionLabel ? tpl.regionLabel.split('·')[0].trim() : '';
    const cleanHiddenNote = String(tpl.hiddenNote || '').replace(/^显影后记[：:]\s*/, '');
    if (!card.developed) prefetchPostcardFull(tpl);
    el.innerHTML = `
      ${topTabs}
      <div class="book-scroll mb-pc-scroll">
        <div class="pc-head">
          <h3>${tpl.fullTitle || tpl.title}</h3>
          <div class="pc-meta-line">
            ${tpl.isChina && regionShort
              ? `<span class="cn-place-pill">${regionShort}</span><span>寄自${tpl.place}</span>`
              : `<span>${card.seasonLabel} · 寄自${tpl.place}</span>`}
          </div>
        </div>

        <div class="pc-stage-card">
          <img class="pc-tape" src="./assets/uikit/washi-tape.webp" alt="" />
          <div class="pc-photo-frame ${card.developed ? '' : 'undeveloped'}">
            <img src="${card.developed ? cardFullSrc : cardThumbSrc}" alt="${tpl.title}" decoding="async" onerror="this.onerror=null;this.src='${cardThumbSrc}'" />
            ${card.developed ? '' : `
              <div class="pc-mist-overlay">
                <strong>记忆待显影</strong>
                <span>拼完 24 片即可看清全画</span>
              </div>
            `}
            <div class="pc-postmark-mini">
              <span>${tpl.postmark || '拾光镇'}</span>
              <span>${card.cnDate}</span>
            </div>
          </div>
        </div>

        <div class="pc-pager-row">
          <div class="pc-pager-ctrl">
            ${cards.length > 1
              ? `<button class="craft-btn pc-nav-arrow" id="pc-prev" aria-label="上一张明信片" ${cardIdx <= 0 ? 'disabled' : ''}>‹</button>
                 <span class="pc-page-num">${cardIdx + 1} / ${cards.length}</span>
                 <button class="craft-btn pc-nav-arrow" id="pc-next" aria-label="下一张明信片" ${cardIdx >= cards.length - 1 ? 'disabled' : ''}>›</button>`
              : `<span class="pc-page-num">1 / 1</span>`}
          </div>
          <button class="craft-btn china-jump-link" id="pc-open-china">华夏集 ${chinaStats.collected}/${chinaStats.total} ›</button>
        </div>

        <div class="pc-story-card">
          <div class="pc-quote-block">
            <div class="pc-quote-text">“${tpl.line}”</div>
            <div class="pc-quote-sign">—— 团子</div>
          </div>
          ${card.developed ? `
            <div class="pc-postscript">
              <img class="ps-avatar" src="${NPCS[tpl.npcId].portrait}" alt="${NPCS[tpl.npcId].name}" />
              <div class="ps-body">
                <span class="ps-tag">后记</span>
                <span class="ps-text">${cleanHiddenNote}</span>
              </div>
            </div>
          ` : `
            <div class="pc-unlock-tip">
              显影后领 +30 金币、+1 副券，并解锁主图库
            </div>
          `}
        </div>
      </div>

      <div class="book-cta-center mb-pc-cta">
        ${unlockedMore ? `
          <button class="craft-btn book-wax-ribbon-btn" id="btn-pc-open-gallery">
            <img class="rb" src="./assets/uikit/paper-ribbon.webp" alt="" />
            <span>去图库开公开房</span>
            <img class="sl" src="./assets/uikit/wax-paw.webp" alt="" />
          </button>
          <button class="craft-btn pc-sub-link" id="btn-play-pc">${saved24Count > 0 ? `继续 24 片重温（${saved24Count}/24）` : '重温 24 片拼图'}</button>
        ` : `
          <button class="craft-btn book-wax-ribbon-btn" id="btn-play-pc">
            <img class="rb" src="./assets/uikit/paper-ribbon.webp" alt="" />
            <span>${saved24Count > 0 ? `继续显影 (${saved24Count}/24)` : '开始显影 (+30金币)'}</span>
            <img class="sl" src="./assets/uikit/wax-paw.webp" alt="" />
          </button>
        `}
      </div>
    `;
    bindBookCommon(el);
    $('pc-prev')?.addEventListener('click', () => {
      if (cardIdx > 0) { selectedPostcardUid = cards[cardIdx - 1].uid; sound.paperTurn(); renderMailboxBook(el); }
    });
    $('pc-next')?.addEventListener('click', () => {
      if (cardIdx < cards.length - 1) { selectedPostcardUid = cards[cardIdx + 1].uid; sound.paperTurn(); renderMailboxBook(el); }
    });
    $('pc-open-china')?.addEventListener('click', () => {
      scrapSubTab = 'china';
      setScreen('scrapbook');
    });
    $('btn-play-pc')?.addEventListener('click', () => {
      openPuzzleWorkbench(card.uid, 24, 'mailbox');
    });
    $('btn-pc-open-gallery')?.addEventListener('click', () => {
      void openUnlockedInMainGallery(tpl);
    });
  } else {
    // 拾光来信（棉纸信笺 + 紧随信末的折纸回信，无割裂空白）
    const letters = state.letters;
    if (!letters.length) {
      el.innerHTML = `
        ${topTabs}
        <div class="book-heading"><h3>拾光来信</h3></div>
        <div class="hand-prose" style="margin-top:26px; text-indent:0;">
          还没有收到伙伴们的来信。给团子装好行囊出门旅行，旅途中结识的熟人们就会陆续给你寄来暖心信件。
        </div>
      `;
      bindBookCommon(el);
      return;
    }
    const letter = letters.find(l => l.uid === selectedLetterUid) || letters[0];
    selectedLetterUid = letter.uid;
    const npc = NPCS[letter.npcId];
    const tpl = npc.letters.find(l => l.step === letter.step) || npc.letters[0];
    const idx = letters.findIndex(l => l.uid === letter.uid);
    const hasReplied = Boolean(letter.chosenReplyId);

    el.innerHTML = `
      ${topTabs}
      <div class="book-scroll mb-letter-scroll">
        <div class="letter-head">
          <div class="letter-portrait-wrap">
            <img src="${npc.portrait}" alt="${npc.name}" />
          </div>
          <div class="letter-who">
            <h3>${npc.name}的来信</h3>
            <div class="scribe">
              <img src="${NPCS.gugu.portrait}" alt="" />
              <span>${npc.scribe} · 第${['一', '二', '三'][letter.step - 1] || letter.step}封</span>
            </div>
          </div>
          <div class="letter-stamp-tag" aria-label="邮戳 ${npc.postmark} ${letter.cnDate}">
            <span class="lst-place">${npc.postmark}</span>
            <span class="lst-date">${letter.cnDate}</span>
          </div>
        </div>

        <div class="letter-sheet">
          <img class="letter-tape" src="./assets/uikit/washi-tape.webp" alt="" />
          <div class="letter-salutation">${tpl.salutation}</div>
          <div class="ruled-letter">${tpl.body}</div>
          <div class="letter-sign">${tpl.sign}</div>
        </div>

        <div class="reply-zone">
          <div class="reply-prompt ${hasReplied ? 'replied' : ''}">
            ${hasReplied ? '已盖上火漆，托咕咕带回你的小纸条：' : '挑一张小纸条，托咕咕局长带回信：'}
          </div>
          <div class="paper-slips">
            ${tpl.choices.map(ch => {
              const picked = letter.chosenReplyId === ch.id;
              const unpicked = hasReplied && !picked;
              return `
                <button class="paper-slip ${picked ? 'picked' : ''} ${unpicked ? 'unpicked' : ''}" data-reply="${ch.id}" ${hasReplied ? 'disabled' : ''}>
                  <span class="ps-choice-txt">${ch.label}</span>
                  ${picked ? `<img class="mini-seal" src="./assets/uikit/wax-paw.webp" alt="已盖火漆" />` : ''}
                </button>
              `;
            }).join('')}
          </div>
        </div>
      </div>

      ${letters.length > 1 ? `
        <div class="letter-pager-foot">
          <button class="craft-btn pc-nav-arrow" id="lt-prev" aria-label="上一封来信" ${idx <= 0 ? 'disabled' : ''}>‹</button>
          <span class="pc-page-num">第 ${idx + 1} / ${letters.length} 封</span>
          <button class="craft-btn pc-nav-arrow" id="lt-next" aria-label="下一封来信" ${idx >= letters.length - 1 ? 'disabled' : ''}>›</button>
        </div>
      ` : ''}
    `;
    bindBookCommon(el);
    el.querySelectorAll('[data-reply]').forEach(btn => {
      btn.addEventListener('click', () => {
        const res = replyLetter(state, letter.uid, btn.dataset.reply);
        if (res.ok) {
          sound.waxSnap();
          showToast(`已盖好火漆，托咕咕把纸条带给${npc.name}`);
          commit(res.state);
        }
      });
    });
    $('lt-prev')?.addEventListener('click', () => {
      if (idx > 0) { selectedLetterUid = letters[idx - 1].uid; sound.paperTurn(); renderMailboxBook(el); }
    });
    $('lt-next')?.addEventListener('click', () => {
      if (idx < letters.length - 1) { selectedLetterUid = letters[idx + 1].uid; sound.paperTurn(); renderMailboxBook(el); }
    });
  }
}

function renderShopBook(el) {
  const buyableWishes = WISH_ITEM_IDS.filter(id => ITEMS[id]?.price > 0);
  const pools = {
    food: FOOD_ITEM_IDS,
    tool: TOOL_ITEM_IDS,
    wish: buyableWishes,
  };
  const shopIds = pools[shopSubTab] || FOOD_ITEM_IDS;
  const subDesc = shopSubTab === 'food'
    ? '14 种华夏旅途口粮 · 不同吃食引导不同片区与时长'
    : shopSubTab === 'tool'
      ? '12 种永久随身器物 · 搭配口粮解锁 20 组隐藏目的地'
      : '11 种永久心愿信物 · 稳定牵引团子飞往心仪山河';

  el.innerHTML = `
    <div class="book-top-bar">
      <button class="craft-btn ink-return" id="bk-close">
        <svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>
        <span>回小窝</span>
      </button>
      <div class="book-folio">现有金币 · ${state.coins}</div>
    </div>
    <div class="book-heading">
      <h3>拾光杂货铺</h3>
      <div class="date-line">${subDesc}</div>
    </div>
    <div class="shop-cat-tabs">
      <button class="craft-btn scat-btn ${shopSubTab === 'food' ? 'active' : ''}" data-shop-tab="food">吃的 (${FOOD_ITEM_IDS.length})</button>
      <button class="craft-btn scat-btn ${shopSubTab === 'tool' ? 'active' : ''}" data-shop-tab="tool">器物 (${TOOL_ITEM_IDS.length})</button>
      <button class="craft-btn scat-btn ${shopSubTab === 'wish' ? 'active' : ''}" data-shop-tab="wish">心愿 (${buyableWishes.length})</button>
    </div>
    <div class="book-scroll">
      <div class="shop-grid">
        ${shopIds.map(id => {
          const item = ITEMS[id];
          const owned = state.inventory[id] || 0;
          const lockedPerm = item.permanent && owned > 0;
          const poor = state.coins < item.price;
          return `
            <div class="shop-card">
              ${item.regionTag ? `<span class="sc-reg">${item.regionTag}</span>` : ''}
              ${lockedPerm ? `<span class="sc-tag owned">已拥有</span>` : owned > 0 ? `<span class="sc-tag">余 ${owned}</span>` : ''}
              <img class="sc-ico" src="${item.icon}" alt="${item.name}" />
              <h4>${item.name}</h4>
              <p>${item.shortDesc}</p>
              <button class="craft-btn shop-buy-btn ${lockedPerm || poor ? 'disabled' : ''}" data-buy="${id}">
                <img class="bg" src="./assets/uikit/wood-oval.webp" alt="" />
                ${lockedPerm ? `<span>已备妥</span>` : `<img class="f" src="./assets/icons/coin.webp" alt="" /><span>${item.price} 金币</span>`}
              </button>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;
  $('bk-close').addEventListener('click', () => setScreen('nook'));
  el.querySelectorAll('[data-shop-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      shopSubTab = btn.dataset.shopTab;
      sound.paperTurn();
      renderShopBook(el);
    });
  });
  el.querySelectorAll('[data-buy]').forEach(btn => {
    btn.addEventListener('click', () => {
      const res = buyItem(state, btn.dataset.buy);
      if (res.ok) {
        sound.fishChime();
        showToast(`换好了「${ITEMS[btn.dataset.buy].name}」`);
        commit(res.state);
        if (res.coinDelta && res.ledgerSource) void pushMainWalletDelta(res.ledgerSource, res.coinDelta);
      } else {
        showToast(res.reason);
      }
    });
  });
}

function renderScrapbookBook(el) {
  const view = getDerivedView(state);
  const topTabs = `
    <div class="book-top-bar compact-tabs">
      <button class="craft-btn ink-return" id="bk-close">
        <svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>
        <span>回小窝</span>
      </button>
      <div class="book-tabs compact">
        <button class="craft-btn book-tab ${scrapSubTab === 'china' ? 'active' : ''}" data-stab="china">华夏集</button>
        <button class="craft-btn book-tab ${scrapSubTab === 'overview' ? 'active' : ''}" data-stab="overview">拾光记</button>
        <button class="craft-btn book-tab ${scrapSubTab === 'souvenirs' ? 'active' : ''}" data-stab="souvenirs">风物</button>
        <button class="craft-btn book-tab ${scrapSubTab === 'memories' ? 'active' : ''}" data-stab="memories">经历</button>
      </div>
    </div>
  `;

  if (scrapSubTab === 'china') {
    const stats = getChinaCollectionStats(state);
    const filtered = chinaRegionFilter === 'all'
      ? stats.items
      : stats.items.filter(it => it.tpl.chinaRegion === chinaRegionFilter);
    const pct = Math.round((stats.collected / stats.total) * 100);
    const wishedTpl = state.nextGuaranteedCardId ? POSTCARD_POOL[state.nextGuaranteedCardId] : null;
    const wishAdRem = getAdRemaining(state, 'chinaWish');
    const msView = getChinaRegionMilestones(state, chinaRegionFilter);
    const allMs = getTotalClaimableMilestones(state);

    el.innerHTML = `
      ${topTabs}
      <div class="china-progress-box">
        <div class="cp-head">
          <div>
            <h3>华夏行记 · 集邮册</h3>
            <div class="cp-sub">集齐 <b>${stats.collected}/${stats.total}</b> 城 · 显影 ${stats.developed} 张</div>
          </div>
          <span class="cp-rank-seal">${stats.rankSeal}</span>
        </div>
        <div class="cp-bar-track"><div class="cp-bar-fill" style="width:${pct}%;"></div></div>
      </div>

      ${wishedTpl ? `
        <div class="china-wish-banner">
          <span>顺风定向签已生效：下趟必去【${wishedTpl.fullTitle}】</span>
        </div>
      ` : ''}

      <div class="china-region-pills">
        ${CHINA_REGIONS.map(r => {
          const cnt = r.id === 'all'
            ? `${stats.collected}/${stats.total}`
            : `${stats.items.filter(it => it.tpl.chinaRegion === r.id && it.collected).length}/${stats.items.filter(it => it.tpl.chinaRegion === r.id).length}`;
          const hasReward = (allMs.byRegion[r.id] || 0) > 0;
          return `<button class="craft-btn cr-pill ${chinaRegionFilter === r.id ? 'active' : ''} ${hasReward ? 'has-reward' : ''}" data-creg="${r.id}">${r.label} ${cnt}</button>`;
        }).join('')}
      </div>

      <div class="book-scroll">
        <div class="china-milestone-strip">
          <div class="cms-head">
            <span>${msView.regionLabel} · 集邮阶段奖励</span>
            <span class="cms-sub">当前已集 ${msView.collected}/${msView.total} 城</span>
          </div>
          <div class="cms-grid">
            ${msView.tiers.map(tier => `
              <div class="cm-card ${tier.claimable ? 'claimable' : tier.claimed ? 'claimed' : ''}">
                <div class="cm-top">
                  <span class="cm-title">${tier.title}</span>
                  <span class="cm-prog">${Math.min(msView.collected, tier.target)}/${tier.target}</span>
                </div>
                <div class="cm-reward">+${tier.coins}金币 · +${tier.tickets}副券</div>
                ${tier.claimable
                  ? `<button class="craft-btn cm-btn ready" data-claim-ms="${tier.id}">领取奖励</button>`
                  : tier.claimed
                    ? `<div class="cm-btn done">已领 · ${tier.seal}</div>`
                    : `<div class="cm-btn">差 ${tier.target - msView.collected} 城解锁</div>`}
              </div>
            `).join('')}
          </div>
        </div>

        <div class="china-album-grid">
          ${filtered.map(item => {
            const t = item.tpl;
            if (item.collected) {
              const prog24 = !item.developed ? getWorkbenchProgress(state, item.owned.uid, 24) : null;
              const progLocked = prog24?.lockedIds?.length || 0;
              return `
                <button class="craft-btn china-card ${item.developed ? 'developed' : 'misty'}" data-china-open="${item.owned.uid}" data-china-dev="${item.developed ? '1' : '0'}">
                  <div class="cc-photo-wrap">
                    <img src="${resolvePostcardThumbUrl(t)}" loading="lazy" decoding="async" alt="${t.fullTitle}" />
                    <span class="cc-postmark">${t.postmark}</span>
                    ${item.developed ? '' : `<span class="cc-mist-tag">${progLocked > 0 ? `继续显影 ${progLocked}/24` : '24片显影 +30币'}</span>`}
                  </div>
                  <div class="cc-meta">
                    <div class="cc-city">${t.province} · ${t.city}</div>
                    <div class="cc-title">${t.title}</div>
                  </div>
                </button>
              `;
            }
            const isWished = state.nextGuaranteedCardId === t.id;
            return `
              <button class="craft-btn china-card locked" data-china-hint="${t.id}">
                <div class="cc-photo-wrap silhouette">
                  <div class="cc-stamp-icon">
                    <svg viewBox="0 0 24 24"><path d="M3 18l5.5-8 4 5.5 3-4L21 18H3z"/><circle cx="16.5" cy="7.5" r="2"/></svg>
                    <span>${isWished ? '已许愿必达 ✓' : (wishAdRem > 0 ? '▶ 求顺风签' : '尚未寄达')}</span>
                  </div>
                </div>
                <div class="cc-meta">
                  <div class="cc-city">${t.province} · ${t.city}</div>
                  <div class="cc-hint">${t.hint}</div>
                </div>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;

    bindBookCommon(el);
    el.querySelectorAll('[data-creg]').forEach(btn => {
      btn.addEventListener('click', () => {
        chinaRegionFilter = btn.dataset.creg;
        sound.paperTurn();
        renderScrapbookBook(el);
      });
    });
    el.querySelectorAll('[data-claim-ms]').forEach(btn => {
      btn.addEventListener('click', () => {
        const res = claimChinaRegionMilestone(state, btn.dataset.claimMs);
        if (!res.ok) return showToast(res.reason);
        sound.celebrate();
        atmosphere.spawnBurst(195, 360, 'reunion');
        commit(res.state);
        if (res.coinDelta && res.ledgerSource) void pushMainWalletDelta(res.ledgerSource, res.coinDelta);
        showToast(`达成「${res.title}」：+${res.coins}金币、+${res.tickets}副券！`, 3600);
      });
    });
    el.querySelectorAll('[data-china-open]').forEach(btn => {
      btn.addEventListener('click', () => {
        const uid = btn.dataset.chinaOpen;
        if (btn.dataset.chinaDev === '0') {
          openPuzzleWorkbench(uid, 24, 'scrapbook');
          return;
        }
        selectedPostcardUid = uid;
        mailSubTab = 'postcards';
        setScreen('mailbox');
      });
    });
    el.querySelectorAll('[data-china-hint]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const tpl = POSTCARD_POOL[btn.dataset.chinaHint];
        if (!tpl) return;
        if (state.nextGuaranteedCardId === tpl.id) {
          showToast(`已锁定顺风定向签！装好口粮送团子出门，必去【${tpl.fullTitle}】`);
          return;
        }
        if (getAdRemaining(state, 'chinaWish') <= 0) {
          sound.paperTurn();
          showToast(`「${tpl.fullTitle}」尚未寄达：${tpl.hint}`);
          return;
        }
        const ad = await watchRewardedAd('chinaWish', `求一张「顺风定向签」：团子下一次出门必去【${tpl.fullTitle}】！（${tpl.hint}）`);
        if (!ad.completed) return;
        const res = claimAdChinaWish(state, tpl.id, { skipCapCheck: Boolean(ad.serverRedeemed) });
        if (!res.ok) return showToast(res.reason);
        sound.celebrate();
        commit(finalizeAdState(res.state, ad));
        if (ad.serverRedeemed) void flushCloudStateNow(state);
        showToast(`顺风签求成！下趟送团子出门必去【${tpl.fullTitle}】`);
      });
    });
    return;
  }

  if (scrapSubTab === 'overview') {
    const uniqueTemplates = [...new Set(state.postcards.map(c => c.templateId))];
    const firstCard = POSTCARD_POOL[uniqueTemplates[uniqueTemplates.length - 1] || 'grandma-shop'];
    const secondCard = uniqueTemplates.length >= 2 ? POSTCARD_POOL[uniqueTemplates[0]] : null;
    const firstSouv = state.souvenirs[0];
    const souvInfo = firstSouv ? SOUVENIRS[firstSouv.id] : SOUVENIRS.windchime;
    const heldDays = firstSouv ? Math.floor((state.now - firstSouv.placedAt) / DAY) : 0;

    el.innerHTML = `
      ${topTabs}
      <div class="book-scroll">
        <div class="clipped-spread">
          <img class="brass-clip-overlay" src="./assets/uikit/paperclip.webp" alt="" />
          <div class="scrap-photo left">
            <img src="${resolvePostcardThumbUrl(firstCard)}" loading="lazy" decoding="async" alt="" />
            <span>${firstCard.seasonTag} · ${firstCard.postmark}</span>
          </div>
          <div class="scrap-photo right">
            ${secondCard
              ? `<img src="${resolvePostcardThumbUrl(secondCard)}" loading="lazy" decoding="async" alt="" /><span>${secondCard.seasonTag} · ${secondCard.postmark}</span>`
              : `<div class="empty-photo">下一段季节<br/>等待启程</div><span>跨季留白位</span>`}
          </div>
        </div>

        <div class="keepsake-note">
          <img src="${souvInfo.icon}" alt="${souvInfo.name}" />
          <div>
            <div style="display:flex; align-items:center; gap:7px;">
              <h4>${souvInfo.name}</h4>
              <span class="ink-seal-box">${firstSouv ? (heldDays >= souvInfo.agedDays ? `已摆${heldDays}日` : '新入木架') : '尚未拾得'}</span>
            </div>
            <p>${firstSouv ? (heldDays >= souvInfo.agedDays ? souvInfo.agedNote : souvInfo.originText) : '装好行囊出门旅行，团子会把旅途风物带回摆在木架上。'}</p>
          </div>
        </div>

        <div style="margin:6px 2px 4px; display:flex; justify-content:space-between; align-items:baseline; font-family:var(--font-ui);">
          <span style="font-size:15.5px; font-weight:800; color:#3a2115;">拾光镇的熟人们</span>
          <small style="color:var(--ink-mid); font-size:12.5px; font-weight:600;">相伴第 ${view.daysTogether} 日</small>
        </div>

        <div class="cast-grid">
          ${Object.values(NPCS).map(npc => {
            const b = state.bonds[npc.id];
            const stage = npc.stageTitles[b.level] || npc.stageTitles[0];
            return `
              <div class="cast-item">
                <img src="${npc.portrait}" alt="${npc.name}" />
                <div>
                  <div class="c-name">${npc.name}</div>
                  <div class="c-rel">${stage}</div>
                  <div class="paw-dots">
                    ${[1, 2, 3, 4].map(n => `<i class="${b.level >= n ? 'on' : ''}"></i>`).join('')}
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>

        ${state.memories[0] ? `
          <div class="pc-hint-strip" style="margin-top:16px;">
            <strong style="color:#3a2115;">最近手账 · ${state.memories[0].title}</strong><br/>
            ${state.memories[0].summary}
          </div>
        ` : ''}
      </div>

      <div class="personality-stamp-foot">
        <div class="ps-txt">
          <strong>${view.plantStageLabel}</strong><br/>
          ${view.personality.desc}
        </div>
        <div class="ps-seal">${view.personality.seal}</div>
      </div>
    `;
  } else if (scrapSubTab === 'souvenirs') {
    el.innerHTML = `
      ${topTabs}
      <div class="book-heading">
        <h3>风物来历铭牌</h3>
        <div class="date-line">每件风物摆久了，都会长出新的时光附记</div>
      </div>
      <div class="book-scroll" style="margin-top:8px;">
        ${Object.values(SOUVENIRS).map(sv => {
          const owned = state.souvenirs.find(s => s.id === sv.id);
          const days = owned ? Math.floor((state.now - owned.placedAt) / DAY) : 0;
          const aged = owned && days >= sv.agedDays;
          return `
            <div class="keepsake-note" style="${owned ? '' : 'opacity:0.48;'}">
              <img src="${sv.icon}" alt="${sv.name}" />
              <div>
                <div style="display:flex; align-items:center; gap:6px;">
                  <h4>${sv.name}</h4>
                  <span class="ink-seal-box">${owned ? (aged ? '时光附记' : sv.slotName) : '未拾得'}</span>
                </div>
                <p>${owned ? `第 ${owned.tripNo || 1} 次旅行 · ${owned.seasonLabel}带回。${aged ? sv.agedNote : sv.originText}` : sv.originText}</p>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  } else {
    el.innerHTML = `
      ${topTabs}
      <div class="book-heading">
        <h3>拾光人生切片</h3>
        <div class="date-line">那些无法复制的相遇与重逢</div>
      </div>
      <div class="book-scroll" style="margin-top:10px;">
        ${state.memories.map(m => `
          <div style="padding:10px 0; border-bottom:1px dashed rgba(133,94,66,0.24);">
            <div style="display:flex; justify-content:space-between; font-family:var(--font-hand);">
              <strong style="font-size:15px; color:#3e2417;">${m.title}</strong>
              <span style="font-size:11.5px; color:var(--ink-light);">${m.cnDate}</span>
            </div>
            <div style="margin-top:4px; font-family:var(--font-hand); font-size:13px; line-height:1.6; color:var(--ink-mid);">${m.summary}</div>
          </div>
        `).join('')}
      </div>
    `;
  }

  bindBookCommon(el);
}

function bindBookCommon(el) {
  el.querySelector('#bk-close')?.addEventListener('click', () => setScreen('nook'));
  el.querySelectorAll('[data-mtab]').forEach(btn => {
    btn.addEventListener('click', () => {
      mailSubTab = btn.dataset.mtab;
      sound.paperTurn();
      renderMailboxBook(el);
    });
  });
  el.querySelectorAll('[data-stab]').forEach(btn => {
    btn.addEventListener('click', () => {
      scrapSubTab = btn.dataset.stab;
      sound.paperTurn();
      renderScrapbookBook(el);
    });
  });
}

/* =========================================================
   RENDER: DEBUG PANEL
   ========================================================= */
function formatTripEtaCompact(ms, { includeSeconds = false } = {}) {
  const secTotal = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  if (secTotal <= 0) return '即将到家';
  const hours = Math.floor(secTotal / 3600);
  const mins = Math.floor((secTotal % 3600) / 60);
  const secs = secTotal % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remH = hours % 24;
    return remH > 0 ? `${days}天${remH}小时` : `${days}天`;
  }
  if (hours >= 1) {
    return mins > 0 ? `${hours}小时${String(mins).padStart(2, '0')}分` : `${hours}小时`;
  }
  if (mins >= 1) {
    return includeSeconds ? `${mins}分${String(secs).padStart(2, '0')}秒` : `${mins}分钟`;
  }
  return `${secs}秒`;
}

function updateLiveTripCountdown(showRush = null, hasPendingReunion = null) {
  const card = $('trip-status-card');
  if (!card) return;
  if (decorMode || animOverride === 'departing' || animOverride === 'wave' || animOverride === 'returning') {
    card.style.display = 'none';
    return;
  }
  const pendingReunion = hasPendingReunion === null ? Boolean(state.reunion && !state.reunion.claimed) : hasPendingReunion;
  const cd = !pendingReunion ? getTripCountdown(state, getLiveNow()) : null;
  if (!cd) {
    card.style.display = 'none';
    return;
  }
  const rushBtn = $('btn-trip-rush');
  const rushVisible = showRush === null ? (rushBtn?.style.display !== 'none') : showRush;
  card.style.display = 'block';
  card.classList.toggle('no-rush', !rushVisible);
  card.classList.toggle('is-card-sent', cd.cardSent);
  $('trip-status-head').textContent = cd.cardSent
    ? '归途中 · 已寄明信片'
    : `前往「${cd.regionHint}」`;
  $('trip-status-pct').textContent = `${cd.progressPct}%`;
  $('trip-status-eta').textContent = cd.remainingReturnMs > 0
    ? `约${formatTripEtaCompact(cd.remainingReturnMs, { includeSeconds: cd.remainingReturnMs < 3600 * 1000 })}归来`
    : '即将到家';
  $('trip-status-fill').style.width = `${cd.progressPct}%`;
  const markEl = $('trip-status-mark');
  if (markEl) {
    markEl.style.left = `${cd.postcardMarkPct}%`;
    markEl.classList.toggle('sent', cd.cardSent);
  }
  const subEl = $('trip-status-sub');
  if (subEl) {
    subEl.classList.toggle('is-sent', cd.cardSent);
    if (cd.cardSent) {
      subEl.textContent = rushVisible ? '明信片已寄到信箱啦' : '明信片已寄到信箱，快去拆开看看吧';
    } else {
      const mailEta = formatTripEtaCompact(cd.remainingPostcardMs, { includeSeconds: false });
      const packTag = cd.foodName === '空布包轻装溜达' ? '空包轻装溜达' : `带着${cd.foodName}`;
      subEl.textContent = rushVisible ? `约${mailEta}后寄信` : `约${mailEta}后寄信 · ${packTag}`;
    }
  }
  if (rushVisible && rushBtn) {
    const rushRem = getAdRemaining(state, 'tripRush');
    $('trip-rush-sub').textContent = cd.cardSent ? `接团子回家 (${rushRem}/2)` : `咕咕加急 (${rushRem}/2)`;
  }
}

function tickRealClock(force = false) {
  if (hasUrlDemo) return;
  const nowMs = getLiveNow();
  if (!Number.isFinite(nowMs) || nowMs <= state.now) {
    updateLiveTripCountdown();
    return;
  }
  const tripDue = state.status === 'away' && state.trip && (
    (!state.trip.cardSent && nowMs >= state.trip.postcardAt) ||
    nowMs >= state.trip.returnAt
  );
  const sillDue = getNextSillMs(state, nowMs) === 0 && getNextSillMs(state, state.now) > 0;
  const elapsed = nowMs - state.now;
  if (force || tripDue || sillDue || elapsed >= 15000) {
    lastLiveTickAt = Date.now();
    const res = advanceRealClock(state, nowMs);
    applyClockCatchupResult(res, { animate: true });
    return;
  }
  updateLiveTripCountdown();
}

function startLiveClock() {
  if (hasUrlDemo) return;
  setInterval(() => {
    if (document.hidden) return;
    const nowMs = getLiveNow();
    const tripDue = state.status === 'away' && state.trip && (
      (!state.trip.cardSent && nowMs >= state.trip.postcardAt) ||
      nowMs >= state.trip.returnAt
    );
    if (tripDue || Date.now() - lastLiveTickAt >= 15000) {
      tickRealClock(tripDue);
    } else if (activeScreen === 'nook' && !decorMode && state.status === 'away') {
      updateLiveTripCountdown();
    }
  }, 1000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      if (hostBridge?.loadState && Date.now() - lastHostClockRefreshAt > 30000) {
        void hydrateFromHostCloud();
      } else {
        tickRealClock(true);
      }
    }
  });
}

function renderDebugDock() {
  const view = getDerivedView(state);
  $('dbg-days').textContent = `相伴第 ${view.daysTogether} 天 · ${view.cal.shortDate}`;
  const clockEl = $('dbg-clock-mode');
  const syncBtn = $('btn-sync-realtime');
  if (clockEl) {
    if (debugTimeShiftMs !== 0 || state.debugManualClock) {
      clockEl.textContent = '调试快进时钟（实时走秒）';
      clockEl.style.color = '#a94737';
      if (syncBtn) syncBtn.style.display = 'inline';
    } else {
      clockEl.textContent = clockAuthoritative ? '真实时钟 · 服务器权威校准' : '真实时钟 · 实时推进中';
      clockEl.style.color = '#5c7a57';
      if (syncBtn) syncBtn.style.display = 'none';
    }
  }
  const sceneEl = $('dbg-scene');
  if (sceneEl) {
    sceneEl.textContent = state.sceneOverride ? `手动：${view.activeScene.name}` : `自动：${view.activeScene.name}`;
  }
  $('dbg-weather').textContent = state.weatherOverride ? `手动：${state.weatherOverride}` : `自动：${view.cal.weatherLabel}`;
  $('dbg-plant').textContent = `${view.plantStageLabel} (${Math.round(state.plantGrowth)}%)`;
  $('dbg-decor-cnt').textContent = `${(state.ownedDecor || []).length} / ${Object.keys(DECOR_ITEMS).length} 件`;
  const wBadge = $('dbg-wallet-state');
  if (wBadge) {
    wBadge.textContent = walletMeta.linked
      ? `已直连主库 · ${state.coins} 金币`
      : `本地钱包 · ${state.coins} 金币`;
  }

  document.querySelectorAll('[data-scene]').forEach(btn => {
    const val = btn.dataset.scene;
    if (val === 'auto') return;
    btn.classList.toggle('active', view.activeSceneId === val);
  });
  document.querySelectorAll('[data-weather]').forEach(btn => {
    const val = btn.dataset.weather;
    const isAct = val === 'auto' ? !state.weatherOverride : state.weatherOverride === val;
    btn.classList.toggle('active', isAct);
  });

  $('dbg-log').innerHTML = state.logs.map(line => `<div>${line}</div>`).join('');
}

function renderAll() {
  renderNook();
  if (decorMode) renderDecorDrawer();
  if (activeScreen === 'bag') renderBagScreen();
  if (activeScreen === 'gacha') renderGachaScreen();
  if (['reunion', 'mailbox', 'shop', 'scrapbook'].includes(activeScreen)) renderBookScreen();
  renderDebugDock();
}

/* =========================================================
   INTERACTIVE EVENTS & ANIMATION TRIGGERS
   ========================================================= */
let catRubSession = null;
let lastRubHandledAt = 0;

function triggerPetCat(ev) {
  // 若刚刚完成持续顺毛摩擦或水平滑屏，跳过紧随其后的合成 click
  if (Date.now() - lastRubHandledAt < 260 || Date.now() - lastWideDragAt < 220) return;
  const actor = $('tuanzi-actor');
  const view = getDerivedView(state);
  if (animOverride === 'departing' || animOverride === 'returning' || animOverride === 'wave' || animOverride === 'roam-right' || animOverride === 'roam-left') return;
  if (state.status === 'away') {
    sound.paperTurn();
    showCatRibbon('坐垫纸条：团子正在路上，晚些寄明信片回来。');
    return;
  }

  const rect = actor.getBoundingClientRect();
  const worldEl = $('nook-world');
  const wr = worldEl ? worldEl.getBoundingClientRect() : phoneEl.getBoundingClientRect();
  const relX = ev && rect.width > 0 ? Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)) : 0.45;
  const relY = ev && rect.height > 0 ? Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)) : 0.38;
  const burstX = rect.left - wr.left + rect.width * 0.5;
  const burstY = rect.top - wr.top + rect.height * 0.36;

  // 若团子正在窗边/展示墙自由漫步，摸摸她会有专属窗边/展墙撒娇反应！
  if (view.activeScene.layout === 'wide' && catRoamSpot !== 'cushion') {
    const nextFloor = currentCatPose === 'floor-peek' ? 'floor-sit' : 'floor-peek';
    setCatReaction(nextFloor, 3800);
    sound.petCat();
    sound.haptic(12);
    atmosphere.spawnBurst(burstX, burstY, 'pet');
    const msg = catRoamSpot === 'window'
      ? '趴在窗边看外面的风景，风吹得胡须痒痒的，你要陪我晒会儿太阳吗？'
      : '正立在展示墙前面欣赏你挂上墙的中国明信片呢，每一张都好想再去一次！';
    showCatRibbon(msg, 3600);
    actor.classList.remove('petting');
    void actor.offsetWidth;
    actor.classList.add('petting');
    return;
  }

  const zone = classifyPetZone(relX, relY, currentCatPose);
  const nowTs = Date.now();

  if (zone === 'tail') {
    petComboCount = 0;
    setCatReaction('grumpy', 2900);
    sound.hmph();
    sound.haptic(18);
    showCatRibbon(GRUMPY_WHISPERS[grumpyIndex++ % GRUMPY_WHISPERS.length], 2800);
  } else if (zone === 'belly') {
    setCatReaction('belly', 4500);
    sound.purr();
    sound.haptic([12, 35, 16]);
    atmosphere.spawnBurst(burstX, burstY, 'reunion');
    showCatRibbon(BELLY_WHISPERS[petIndex++ % BELLY_WHISPERS.length], 4000);
  } else {
    const prevPose = currentCatPose;
    petComboCount = (nowTs - lastPetAt <= 7500) ? (petComboCount + 1) : 1;
    lastPetAt = nowTs;
    // 丰富的阶梯式摸猫反馈：写日记/玩毛线/喝茶有专属俏皮回应 -> 歪头 -> 蹭手 -> 踩奶 -> 翻肚皮！
    if (petComboCount === 1 && (prevPose === 'diary' || prevPose === 'yarn' || prevPose === 'tea')) {
      sound.petCat();
      sound.haptic(10);
      atmosphere.spawnBurst(burstX, burstY, 'pet');
      const stateWhispers = prevPose === 'diary' ? DIARY_WHISPERS : prevPose === 'yarn' ? YARN_WHISPERS : TEA_WHISPERS;
      showCatRibbon(stateWhispers[petIndex++ % stateWhispers.length], 3600);
    } else if (petComboCount === 1 && (prevPose === 'nap' || prevPose === 'loaf' || prevPose === 'yawn' || prevPose === 'floor-nap')) {
      setCatReaction('curious', 3600);
      sound.petCat();
      sound.haptic(10);
      atmosphere.spawnBurst(burstX, burstY, 'pet');
      showCatRibbon(CURIOUS_WHISPERS[curiousIndex++ % CURIOUS_WHISPERS.length], 3400);
    } else if (petComboCount === 3) {
      setCatReaction('knead', 4600);
      sound.purr();
      sound.haptic([10, 28, 12]);
      atmosphere.spawnBurst(burstX, burstY, 'pet');
      showCatRibbon(KNEAD_WHISPERS[kneadIndex++ % KNEAD_WHISPERS.length], 4200);
    } else if (petComboCount >= 4) {
      setCatReaction('belly', 4600);
      sound.purr();
      sound.haptic([12, 35, 16]);
      atmosphere.spawnBurst(burstX, burstY, 'reunion');
      showCatRibbon(BELLY_WHISPERS[petIndex++ % BELLY_WHISPERS.length], 4000);
      petComboCount = 0;
    } else {
      setCatReaction('purr', 3600);
      sound.petCat();
      sound.haptic(12);
      atmosphere.spawnBurst(burstX, burstY, 'pet');
      const pool = PET_WHISPERS[view.cal.season] || PET_WHISPERS.autumn;
      showCatRibbon(pool[petIndex++ % pool.length], 3200);
    }
  }

  actor.classList.remove('petting');
  void actor.offsetWidth;
  actor.classList.add('petting');
}

function getSceneWalkCoords(activeScene) {
  if (activeScene?.layout === 'wide') {
    const sp = getWideRoamSpot(catRoamSpot, state.equippedDecor);
    return { startLeft: sp.left, startBottom: sp.bottom, doorLeft: 89.2, doorBottom: 174, isWide: true };
  }
  if (activeScene?.actorClass === 'in-evolved') {
    return { startLeft: 51, startBottom: 186, doorLeft: 75, doorBottom: 204, isWide: false };
  }
  if (activeScene?.actorClass === 'scene-veranda') {
    return { startLeft: 55, startBottom: 188, doorLeft: 76, doorBottom: 202, isWide: false };
  }
  return { startLeft: 58, startBottom: 158, doorLeft: 75, doorBottom: 188, isWide: false };
}

/** 丝滑 60fps 多帧出门动画：坐垫原地保留 -> 镜头一路跟拍小碎步穿过宽敞客厅走向右侧实木玻璃门 -> 门口回头挥爪告别！ */
function playDepartureAnimation() {
  setScreen('nook');
  clearTimeout(animTimer);
  stopCatWalkMotion();
  const myToken = ++walkMotionToken;
  const activeScene = getDerivedView(state).activeScene;
  const coords = getSceneWalkCoords(activeScene);

  animOverride = 'departing';
  renderNook();
  sound.petCat();
  showCatRibbon('喵～背好奶奶的旧布包，我出发旅行啦！', 2200);

  const actor = $('tuanzi-actor');
  const shadow = $('tuanzi-ground-shadow');
  const worldEl = $('nook-world');
  const walkDurMs = coords.isWide ? 2250 : 1950;
  const startAt = performance.now();
  let lastDustStep = -1;

  const tickWalk = (nowTs) => {
    if (walkMotionToken !== myToken) return;
    const rawT = Math.min(1, (nowTs - startAt) / walkDurMs);
    const ease = rawT < 0.5 ? 2 * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 2) / 2;
    const xPct = coords.startLeft + (coords.doorLeft - coords.startLeft) * ease;
    const baseBottom = coords.startBottom + (coords.doorBottom - coords.startBottom) * ease;
    const steps = rawT * (coords.isWide ? 6.2 : 5.2);
    const strideWave = Math.abs(Math.sin(steps * Math.PI));
    const bounceY = strideWave * 7.5;
    const leanDeg = Math.sin(steps * Math.PI * 2) * 2.1;
    const scale = 1.0 - 0.10 * ease;

    actor.style.left = `${xPct.toFixed(2)}%`;
    actor.style.bottom = `${(baseBottom + bounceY).toFixed(1)}px`;
    actor.style.transform = `translateX(-50%) rotate(${leanDeg.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
    actor.style.opacity = '1';
    if (shadow) {
      const shScale = 1.0 - strideWave * 0.16;
      shadow.style.transform = `translateX(-50%) translateY(${bounceY.toFixed(1)}px) scale(${shScale.toFixed(2)})`;
    }
    if (coords.isWide) {
      panToWorldPct(xPct, true);
    }

    const stepBeat = Math.floor(steps);
    if (stepBeat > lastDustStep && rawT > 0.08 && rawT < 0.94 && worldEl) {
      lastDustStep = stepBeat;
      const wr = worldEl.getBoundingClientRect();
      const dustX = (xPct / 100) * wr.width - 24;
      const dustY = wr.height - baseBottom - 8;
      atmosphere.spawnStepDust(dustX, dustY, 1);
    }

    if (rawT < 1) {
      walkMotionRaf = requestAnimationFrame(tickWalk);
      return;
    }

    // 走到右侧实木玻璃门边：停步回头挥爪告别！
    walkMotionRaf = 0;
    animOverride = 'wave';
    renderNook();
    actor.classList.remove('is-walking');
    actor.style.transition = '';
    actor.style.left = `${coords.doorLeft}%`;
    actor.style.bottom = `${coords.doorBottom}px`;
    actor.style.transform = '';
    actor.style.opacity = '1';
    if (coords.isWide) panToZone('right', true);
    sound.petCat();
    const wr = (worldEl || phoneEl).getBoundingClientRect();
    atmosphere.spawnBurst((coords.doorLeft / 100) * wr.width + 12, wr.height - coords.doorBottom - 88, 'reunion');
    showCatRibbon('记得看信箱，我在路上寄明信片给你哦～', 2400);

    animTimer = setTimeout(() => {
      if (walkMotionToken !== myToken) return;
      actor.style.transition = 'opacity 0.34s ease, transform 0.34s ease';
      actor.style.opacity = '0';
      actor.style.transform = 'translateX(-28%) scale(0.82)';
      animTimer = setTimeout(() => {
        if (walkMotionToken !== myToken) return;
        actor.style.transition = '';
        stopCatWalkMotion();
        catRoamSpot = 'cushion';
        animTimer = 0;
        animOverride = null;
        renderAll();
        if (coords.isWide) panToZone('center', false);
      }, 360);
    }, 1150);
  };
  walkMotionRaf = requestAnimationFrame(tickWalk);
}

/** 丝滑 60fps 多帧回家动画：镜头迎到木门口，团子背着贝壳挂饰一路小跑回客厅坐垫 -> 招手欢呼 -> 眯眼蹭手 */
function playReturnAnimation() {
  setScreen('nook');
  clearTimeout(animTimer);
  stopCatWalkMotion();
  catRoamSpot = 'cushion';
  const myToken = ++walkMotionToken;
  const activeScene = getDerivedView(state).activeScene;
  const coords = getSceneWalkCoords(activeScene);

  animOverride = 'returning';
  renderNook();
  if (coords.isWide) panToZone('right', true);
  sound.celebrate();
  showCatRibbon('团子背着装满贝壳挂饰的布包小跑回来啦！', 3200);

  const actor = $('tuanzi-actor');
  const shadow = $('tuanzi-ground-shadow');
  const worldEl = $('nook-world');
  const walkDurMs = coords.isWide ? 2150 : 1750;
  const startAt = performance.now();
  const enterLeft = coords.isWide ? 94.5 : coords.doorLeft + 10;
  const enterBottom = coords.doorBottom + 4;
  let lastDustStep = -1;

  const tickReturn = (nowTs) => {
    if (walkMotionToken !== myToken) return;
    const rawT = Math.min(1, (nowTs - startAt) / walkDurMs);
    const ease = 1 - Math.pow(1 - rawT, 2.2);
    const xPct = enterLeft + (coords.startLeft - enterLeft) * ease;
    const baseBottom = enterBottom + (coords.startBottom - enterBottom) * ease;
    const steps = rawT * (coords.isWide ? 5.8 : 4.8);
    const strideWave = Math.abs(Math.sin(steps * Math.PI));
    const bounceY = strideWave * 8.5;
    const leanDeg = -Math.sin(steps * Math.PI * 2) * 2.2;
    const scale = 0.86 + 0.14 * ease;
    const alpha = Math.min(1, rawT * 4.5);

    actor.style.left = `${xPct.toFixed(2)}%`;
    actor.style.bottom = `${(baseBottom + bounceY).toFixed(1)}px`;
    actor.style.transform = `translateX(-50%) rotate(${leanDeg.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
    actor.style.opacity = alpha.toFixed(2);
    if (shadow) {
      const shScale = 1.0 - strideWave * 0.16;
      shadow.style.transform = `translateX(-50%) translateY(${bounceY.toFixed(1)}px) scale(${shScale.toFixed(2)})`;
    }
    if (coords.isWide) {
      panToWorldPct(xPct, true);
    }

    const stepBeat = Math.floor(steps);
    if (stepBeat > lastDustStep && rawT > 0.10 && rawT < 0.90 && worldEl) {
      lastDustStep = stepBeat;
      const wr = worldEl.getBoundingClientRect();
      const dustX = (xPct / 100) * wr.width + 24;
      const dustY = wr.height - baseBottom - 8;
      atmosphere.spawnStepDust(dustX, dustY, -1);
    }

    if (rawT < 1) {
      walkMotionRaf = requestAnimationFrame(tickReturn);
      return;
    }

    // 跑回坐垫旁：挥爪欢呼 -> 开心落座眯眼蹭手！
    walkMotionRaf = 0;
    stopCatWalkMotion();
    animOverride = 'wave';
    renderNook();
    actor.style.left = `${coords.startLeft}%`;
    actor.style.bottom = `${coords.startBottom}px`;
    if (coords.isWide) panToZone('center', false);
    const wr = (worldEl || phoneEl).getBoundingClientRect();
    atmosphere.spawnBurst((coords.startLeft / 100) * wr.width, wr.height - coords.startBottom - 90, 'reunion');

    animTimer = setTimeout(() => {
      if (walkMotionToken !== myToken) return;
      actor.style.left = '';
      actor.style.bottom = '';
      setCatReaction('purr', 2600);
    }, 820);
  };
  walkMotionRaf = requestAnimationFrame(tickReturn);
}

function skipTimeMs(deltaMs) {
  const target = state.now + deltaMs;
  const wasAway = state.status === 'away';
  const res = simulateTo(state, target);
  state = res.state;
  if (!isEmbedMode) {
    state.debugManualClock = true;
    debugTimeShiftMs = state.now - (Date.now() + serverClockOffset);
  }
  saveState(state);
  setScreen('nook');
  if (state.reunion && !state.reunion.claimed) {
    reunionPageIdx = 0;
    sound.windchime();
    atmosphere.spawnBurst(195, 520, 'reunion');
    showToast(`时光流转了 ${state.reunion.awayDays} 天，小窝已悄悄改变`);
  } else if (wasAway && state.status === 'home') {
    playReturnAnimation();
  } else if (res.summary.length) {
    sound.fishChime();
    showToast(res.summary[0]);
  }
  renderAll();
}

// 2 屏全景宽屋丝滑左右拖动镜头（支持手指拖动惯性、鼠标拖拽、滚轮横移，以及区域快捷胶囊跳转！）
const nookStageEl = $('nook-stage');
nookStageEl.addEventListener('pointerdown', (ev) => {
  if (activeScreen !== 'nook') return;
  if (!decorMode && state.dustLevel > 0) return;
  // 按在团子身上优先触发持续顺毛摸猫，不抢镜头滑动
  if (ev.target.closest('#tuanzi-actor')) return;
  const { maxScroll, isWide } = getWideMetrics();
  if (!isWide || maxScroll <= 4) return;
  wideTargetX = null;
  wideVelocity = 0;
  wideDragSession = {
    pointerId: ev.pointerId,
    startX: ev.clientX,
    lastX: ev.clientX,
    startScroll: wideScrollX < 0 ? 0.44 * maxScroll : wideScrollX,
    moved: false,
  };
  nookStageEl.classList.add('is-panning');
});
window.addEventListener('pointermove', (ev) => {
  if (!wideDragSession || ev.pointerId !== wideDragSession.pointerId) return;
  const dx = ev.clientX - wideDragSession.lastX;
  const totalDx = ev.clientX - wideDragSession.startX;
  if (Math.abs(totalDx) > 7) {
    wideDragSession.moved = true;
    lastWideDragAt = Date.now();
  }
  wideDragSession.lastX = ev.clientX;
  wideVelocity = -dx * 0.85;
  applyWideScroll(wideDragSession.startScroll - totalDx);
});
function endWideDrag(ev) {
  if (!wideDragSession || (ev && ev.pointerId !== wideDragSession.pointerId)) return;
  const wasMoved = wideDragSession.moved;
  wideDragSession = null;
  nookStageEl.classList.remove('is-panning');
  if (wasMoved && Math.abs(wideVelocity) > 0.6) {
    startWideCameraLoop();
  }
}
window.addEventListener('pointerup', endWideDrag);
window.addEventListener('pointercancel', endWideDrag);

nookStageEl.addEventListener('wheel', (ev) => {
  if (activeScreen !== 'nook') return;
  const { maxScroll, isWide } = getWideMetrics();
  if (!isWide || maxScroll <= 4) return;
  const delta = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
  if (Math.abs(delta) < 1) return;
  ev.preventDefault();
  wideTargetX = null;
  wideVelocity = 0;
  applyWideScroll(wideScrollX + delta * 0.65);
}, { passive: false });

document.querySelectorAll('#room-zone-nav [data-pan-zone]').forEach(btn => {
  btn.addEventListener('click', () => {
    sound.paperTurn();
    panToZone(btn.dataset.panZone, false);
  });
});
$('btn-pan-left')?.addEventListener('click', () => {
  const { maxScroll } = getWideMetrics();
  const frac = maxScroll > 0 ? wideScrollX / maxScroll : 0.44;
  sound.paperTurn();
  panToZone(frac > 0.68 ? 'center' : 'left', false);
});
$('btn-pan-right')?.addEventListener('click', () => {
  const { maxScroll } = getWideMetrics();
  const frac = maxScroll > 0 ? wideScrollX / maxScroll : 0.44;
  sound.paperTurn();
  panToZone(frac < 0.30 ? 'center' : 'right', false);
});

// 绑定主场景点击 + 持续顺毛抚摸交互（滑一滑直接触发两帧踩奶 -> 翻肚皮！）
$('tuanzi-actor').addEventListener('click', triggerPetCat);
$('tuanzi-actor').addEventListener('pointerdown', (ev) => {
  if (state.status !== 'home' || animOverride === 'departing' || animOverride === 'returning' || animOverride === 'roam-right' || animOverride === 'roam-left') return;
  catRubSession = {
    pointerId: ev.pointerId,
    startX: ev.clientX,
    startY: ev.clientY,
    lastX: ev.clientX,
    lastY: ev.clientY,
    travel: 0,
    startedAt: Date.now(),
    rubTriggered: false,
    bellyTriggered: false,
    lastSparkAt: 0,
  };
});
window.addEventListener('pointermove', (ev) => {
  if (!catRubSession || ev.pointerId !== catRubSession.pointerId) return;
  const dx = ev.clientX - catRubSession.lastX;
  const dy = ev.clientY - catRubSession.lastY;
  catRubSession.lastX = ev.clientX;
  catRubSession.lastY = ev.clientY;
  catRubSession.travel += Math.hypot(dx, dy);
  if (catRubSession.travel < 24) return;
  lastRubHandledAt = Date.now();
  const pt = clientToWorld(ev.clientX, ev.clientY);
  if (!catRubSession.rubTriggered) {
    catRubSession.rubTriggered = true;
    catRoamSpot = 'cushion';
    setCatReaction('knead', 4600);
    sound.purr();
    sound.haptic(12);
    showCatRibbon(KNEAD_WHISPERS[kneadIndex++ % KNEAD_WHISPERS.length], 4000);
  }
  const nowTs = Date.now();
  if (nowTs - catRubSession.lastSparkAt > 240) {
    catRubSession.lastSparkAt = nowTs;
    atmosphere.spawnBurst(pt.x, pt.y, 'pet');
  }
  if (!catRubSession.bellyTriggered && catRubSession.travel > 135 && nowTs - catRubSession.startedAt > 900) {
    catRubSession.bellyTriggered = true;
    catRoamSpot = 'cushion';
    setCatReaction('belly', 4800);
    sound.purr();
    sound.haptic([12, 30, 14]);
    atmosphere.spawnBurst(pt.x, pt.y, 'reunion');
    showCatRibbon(BELLY_WHISPERS[petIndex++ % BELLY_WHISPERS.length], 4200);
  }
});
window.addEventListener('pointerup', (ev) => {
  if (catRubSession && ev.pointerId === catRubSession.pointerId) catRubSession = null;
});
window.addEventListener('pointercancel', () => { catRubSession = null; });
$('btn-sill').addEventListener('click', () => {
  const res = claimSill(state);
  if (res.gained > 0) {
    sound.fishChime();
    atmosphere.spawnBurst(96, 372, 'fish');
    showToast(`收下窗台晒好的 +${res.gained} 条香酥小鱼干零食`);
    commit(res.state);
  }
});

$('btn-sill-ad').addEventListener('click', async () => {
  if (getSillPortions(state) <= 0) return showToast('窗台还没有晒好小鱼干');
  const ad = await watchRewardedAd('sillDouble');
  if (!ad.completed) return;
  const res = claimAdSillDouble(state, { skipCapCheck: Boolean(ad.serverRedeemed) });
  if (!res.ok) return showToast(res.reason);
  sound.celebrate();
  atmosphere.spawnBurst(96, 372, 'reunion');
  showToast(`阳光双倍晒好！收下 +${res.gained} 条香酥小鱼干零食`);
  commit(finalizeAdState(res.state, ad));
  if (ad.serverRedeemed) void flushCloudStateNow(state);
});

$('btn-trip-rush').addEventListener('click', async () => {
  if (state.status !== 'away' || !state.trip) return showToast('团子正在小窝里，出发旅行后才需要咕咕加急哦');
  const ad = await watchRewardedAd('tripRush');
  if (!ad.completed) return;
  const res = claimAdTripRush(state, { skipCapCheck: Boolean(ad.serverRedeemed) });
  if (!res.ok) return showToast(res.reason);
  state = finalizeAdState(res.state, ad);
  saveState(state);
  if (ad.serverRedeemed) void flushCloudStateNow(state);
  playReturnAnimation();
  const title = POSTCARD_POOL[res.postcard?.templateId]?.fullTitle || '新明信片';
  showToast(`咕咕加急送到！团子带着《${title}》提前到家啦`);
});

// ===== 手动左右拖曳逗猫棒 60fps 物理互动引擎 =====
function updateWandHudText() {
  const fill = $('wand-mood-fill');
  if (fill) fill.style.width = `${Math.round(Math.max(0, Math.min(100, wandExcitement)))}%`;
  const titleEl = $('wand-hud-title');
  if (titleEl) {
    const todayKey = new Date((state.now || Date.now()) + 8 * HOUR).toISOString().slice(0, 10);
    const playedToday = state.playStats?.dayKey === todayKey ? (state.playStats.count || 0) : 0;
    if (wandCatchUntil > performance.now()) {
      titleEl.textContent = '抓到啦！团子开心得跳起来啦～';
    } else if (playedToday < 3) {
      titleEl.textContent = `左右拖动逗猫棒 · 今日玩耍 ${playedToday}/3`;
    } else {
      titleEl.textContent = '左右拖动逗猫棒陪团子疯玩吧';
    }
  }
}

function positionWandTargetFromClient(clientX, clientY) {
  const pr = phoneEl.getBoundingClientRect();
  wandTargetX = Math.max(24, Math.min(pr.width - 24, clientX - pr.left));
  wandTargetY = Math.max(138, Math.min(pr.height - 135, clientY - pr.top));
  wandUserMoved = true;
}

function startInteractiveWandMode() {
  if (state.status !== 'home') {
    showToast('团子出门旅行中，回来再挥逗猫棒陪它玩吧');
    return;
  }
  if (wandMode) return;
  clearTimeout(animTimer);
  stopCatWalkMotion();
  catRoamSpot = 'cushion';
  panToZone('center', false);
  wandMode = true;
  wandExcitement = 0;
  wandLastSide = 'center';
  wandCatchUntil = 0;
  wandUserMoved = false;
  wandPointerActive = false;
  wandFrameIdx = 2;

  const pr = phoneEl.getBoundingClientRect();
  wandTargetX = pr.width * 0.56;
  wandTargetY = pr.height - 335;
  wandCurX = wandTargetX;
  wandCurY = wandTargetY;
  wandVx = 0;
  wandVy = 0;
  wandAngle = 0;

  $('screen-nook')?.classList.add('wand-mode-active');
  const arena = $('wand-arena');
  if (arena) {
    arena.classList.add('active');
    arena.setAttribute('aria-hidden', 'false');
  }
  sound.bellPlay();
  renderNook();
  updateWandHudText();
  showCatRibbon('眼睛亮起来啦！快左右晃一晃逗猫棒给我抓～', 3200);
  if (wandRaf) cancelAnimationFrame(wandRaf);
  wandRaf = requestAnimationFrame(tickInteractiveWand);
}

function exitInteractiveWandMode(rerender = true) {
  if (!wandMode) return;
  wandMode = false;
  wandPointerActive = false;
  if (wandRaf) {
    cancelAnimationFrame(wandRaf);
    wandRaf = 0;
  }
  $('screen-nook')?.classList.remove('wand-mode-active');
  const arena = $('wand-arena');
  if (arena) {
    arena.classList.remove('active');
    arena.setAttribute('aria-hidden', 'true');
  }
  const wrapEl = $('tuanzi-anim-wrap');
  if (wrapEl) wrapEl.style.transform = '';
  if (rerender) {
    animOverride = null;
    autoIdlePose = 'loaf';
    renderNook();
    triggerPosePop();
  }
}

function tickInteractiveWand(nowTs) {
  if (!wandMode) return;
  const pr = phoneEl.getBoundingClientRect();
  // 玩家还没伸手拖动前，羽毛在团子头顶上方轻柔画小 8 字吸引注意力
  if (!wandUserMoved) {
    wandTargetX = pr.width * 0.5 + Math.sin(nowTs * 0.0026) * 58;
    wandTargetY = pr.height - 335 + Math.sin(nowTs * 0.0052) * 16;
  }

  const prevX = wandCurX;
  const prevY = wandCurY;
  wandCurX += (wandTargetX - wandCurX) * 0.28;
  wandCurY += (wandTargetY - wandCurY) * 0.28;
  wandVx = wandCurX - prevX;
  wandVy = wandCurY - prevY;
  const speed = Math.hypot(wandVx, wandVy);
  const targetAngle = Math.max(-34, Math.min(34, -wandVx * 1.45));
  wandAngle += (targetAngle - wandAngle) * 0.22;

  const wandEl = $('interactive-wand');
  if (wandEl) {
    if (wandCurX > pr.width * 0.56) wandFlipped = true;
    else if (wandCurX < pr.width * 0.44) wandFlipped = false;
    const wandImg = wandEl.firstElementChild;
    if (wandImg) wandImg.style.transform = wandFlipped ? 'scaleX(-1)' : '';
    wandEl.style.transformOrigin = wandFlipped ? '76% 78%' : '24% 78%';
    const featherOffX = wandFlipped ? 26 : 96;
    wandEl.style.transform = `translate3d(${(wandCurX - featherOffX).toFixed(1)}px, ${(wandCurY - 70).toFixed(1)}px, 0) rotate(${wandAngle.toFixed(1)}deg)`;
  }

  // 计算羽毛尖端相对团子中心的实时方位（左右追踪 / 出爪扑抓 / 跃起抓住！）
  const actor = $('tuanzi-actor');
  const wrapEl = $('tuanzi-anim-wrap');
  if (actor) {
    const ar = actor.getBoundingClientRect();
    const catCx = ar.left - pr.left + ar.width * 0.5;
    const catHeadY = ar.top - pr.top + ar.height * 0.36;
    const dx = wandCurX - catCx;
    const dy = wandCurY - catHeadY;
    const dist = Math.hypot(dx, dy);

    const side = dx < -24 ? 'left' : dx > 24 ? 'right' : 'center';
    let nextFrame = 2;
    let leanX = 0;
    let leanY = 0;
    let leanRot = 0;

    if (nowTs < wandCatchUntil) {
      nextFrame = 5;
      leanY = -12 + Math.sin(nowTs * 0.018) * 3;
      leanRot = Math.sin(nowTs * 0.02) * 2.5;
    } else if (side === 'left') {
      const swiping = wandUserMoved && (speed > 3.6 || dist < 122);
      nextFrame = swiping ? 1 : 0;
      leanX = swiping ? -8 : -4;
      leanY = swiping ? -5 : 0;
      leanRot = swiping ? -3.2 : -1.4;
    } else if (side === 'right') {
      const swiping = wandUserMoved && (speed > 3.6 || dist < 122);
      nextFrame = swiping ? 4 : 3;
      leanX = swiping ? 8 : 4;
      leanY = swiping ? -5 : 0;
      leanRot = swiping ? 3.2 : 1.4;
    } else {
      const highPounce = wandUserMoved && dy < -18 && (speed > 3.0 || dist < 140);
      nextFrame = highPounce ? 5 : 2;
      leanY = highPounce ? -10 : -2;
    }

    if (nextFrame !== wandFrameIdx) {
      wandFrameIdx = nextFrame;
      setCatSheetFrame(wandFrameIdx, false, 6);
    }
    if (wrapEl) {
      wrapEl.style.transform = `translate3d(${leanX.toFixed(1)}px, ${leanY.toFixed(1)}px, 0) rotate(${leanRot.toFixed(1)}deg)`;
    }

    // 玩家主动左右挥动逗猫棒：累积开心值、触发清脆小铃铛、金色星光和俏皮互动语！
    if (wandUserMoved && nowTs >= wandCatchUntil && speed > 1.4) {
      const switchedSide = side !== wandLastSide && side !== 'center' && wandLastSide !== 'center';
      const nearBoost = dist < 170 ? 1.25 : 0.80;
      const gain = Math.min(3.6, speed * 0.12 * nearBoost) + (switchedSide ? 12 : 0);
      wandExcitement = Math.min(100, wandExcitement + gain);

      if ((switchedSide || speed > 8.5) && nowTs - wandLastBellAt > 460) {
        wandLastBellAt = nowTs;
        sound.bellPlay();
        sound.haptic(8);
      }
      if (nowTs - wandLastSparkAt > 220 && speed > 3.2) {
        wandLastSparkAt = nowTs;
        const wr = ($('nook-world') || phoneEl).getBoundingClientRect();
        atmosphere.spawnBurst(pr.left + wandCurX - wr.left, pr.top + wandCurY - wr.top, 'pet');
      }
      if (switchedSide && nowTs - wandLastWhisperAt > 2400) {
        wandLastWhisperAt = nowTs;
        const pool = WAND_LIVE_WHISPERS[side] || WAND_LIVE_WHISPERS.center;
        showCatRibbon(pool[wandIndex++ % pool.length], 2200);
      }

      if (wandExcitement >= 100) {
        wandCatchUntil = nowTs + 1350;
        wandExcitement = 100;
        wandFrameIdx = 5;
        setCatSheetFrame(5, false, 6);
        const res = playWithWand(state);
        if (res.ok) {
          sound.celebrate();
          sound.haptic([12, 32, 14]);
          const wr = ($('nook-world') || phoneEl).getBoundingClientRect();
          atmosphere.spawnBurst(ar.left - wr.left + ar.width * 0.5, ar.top - wr.top + ar.height * 0.2, 'reunion');
          showCatRibbon(WAND_LIVE_WHISPERS.catch[wandIndex++ % WAND_LIVE_WHISPERS.catch.length], 2600);
          commit(res.state);
          if (res.bonusFish > 0) {
            sound.fishChime();
            showToast('团子玩嗨啦！从坐垫边扑出 +1 条藏着的小鱼干零食！', 3800);
          } else {
            showToast(`团子开心扑到羽毛啦！（今日玩耍 ${Math.min(3, res.dayCount)}/3）`, 2200);
          }
        }
        setTimeout(() => {
          if (wandMode) {
            wandExcitement = 0;
            updateWandHudText();
          }
        }, 1360);
      }
      updateWandHudText();
    }
    if (side !== 'center') wandLastSide = side;
  }

  wandRaf = requestAnimationFrame(tickInteractiveWand);
}

const wandArenaEl = $('wand-arena');
if (wandArenaEl) {
  wandArenaEl.addEventListener('pointerdown', (ev) => {
    if (!wandMode || ev.target.closest('#wand-hud')) return;
    ev.preventDefault();
    wandPointerActive = true;
    positionWandTargetFromClient(ev.clientX, ev.clientY);
  });
  wandArenaEl.addEventListener('pointermove', (ev) => {
    if (!wandMode || ev.target.closest('#wand-hud')) return;
    if (ev.pointerType === 'mouse' || wandPointerActive) {
      positionWandTargetFromClient(ev.clientX, ev.clientY);
    }
  });
  wandArenaEl.addEventListener('pointerup', () => { wandPointerActive = false; });
  wandArenaEl.addEventListener('pointercancel', () => { wandPointerActive = false; });
}

$('btn-wand-exit')?.addEventListener('click', (ev) => {
  ev.stopPropagation();
  sound.paperTurn();
  exitInteractiveWandMode(true);
});

$('btn-play-wand')?.addEventListener('click', () => {
  startInteractiveWandMode();
});

$('btn-feed-snack').addEventListener('click', () => {
  const res = feedSnack(state);
  if (!res.ok) return showToast(res.reason);
  const actor = $('tuanzi-actor');
  catRoamSpot = 'cushion';
  panToZone('center', false);
  setCatReaction('eat', 3600);
  actor.classList.remove('petting');
  void actor.offsetWidth;
  actor.classList.add('petting');
  sound.crunch();
  sound.haptic(14);
  const rect = actor.getBoundingClientRect();
  const wr = ($('nook-world') || phoneEl).getBoundingClientRect();
  atmosphere.spawnBurst(rect.left - wr.left + rect.width * 0.5, rect.top - wr.top + rect.height * 0.35, 'fish');
  showCatRibbon('咔哧咔哧……抱着香酥小鱼干大口啃最幸福啦！', 3500);
  commit(res.state);
});

$('hotspot-windchime').addEventListener('click', (e) => {
  if (decorMode || Date.now() - lastWideDragAt < 220) return;
  const view = getDerivedView(state);
  const isWide = view.activeScene.layout === 'wide';
  const hasPlaced = isWide && state.equippedDecor?.window === 'win-windchime';
  const hasBuiltIn = view.activeSceneId === 'sunset-veranda';
  if (!hasBuiltIn && !hasPlaced) return;
  sound.windchime();
  const pt = clientToWorld(e.clientX, e.clientY);
  atmosphere.spawnBurst(pt.x, pt.y, 'chime');
  showToast('叮当——海湾贝壳风铃在微风里轻轻摇晃');
});

$('hotspot-musicbox').addEventListener('click', (e) => {
  if (decorMode || Date.now() - lastWideDragAt < 220) return;
  const found = findEquippedSlotByPredicate(state.equippedDecor, it => it.interactive === 'musicbox');
  if (!found) return;
  sound.musicBox();
  const pt = clientToWorld(e.clientX, e.clientY);
  atmosphere.spawnBurst(pt.x, pt.y, 'reunion');
  showToast(found.item.id === 'bench-gramophone'
    ? '沙沙……黄铜小留声机转起了温暖怀旧的小曲'
    : '叮叮咚咚……三花猫八音盒奏起一小段摇篮曲');
});

// 实景装扮入口与抽屉事件
$('btn-open-decor').addEventListener('click', () => {
  const cur = getDerivedView(state).activeScene;
  if (wandMode) exitInteractiveWandMode(false);
  if (!cur.supportsDecor) {
    activeScreen = 'nook';
    decorMode = true;
    selectedDecorSlot = null;
    decorTab = 'scene';
    $('screen-nook').classList.remove('hidden');
    $('screen-bag').classList.add('hidden');
    $('screen-gacha').classList.add('hidden');
    $('screen-book').classList.add('hidden');
    sound.paperTurn();
    renderAll();
    return;
  }
  enterDecorMode('desk');
});
$('btn-decor-done').addEventListener('click', () => exitDecorMode());
$('btn-decor-night').addEventListener('click', () => {
  decorNightPreview = !decorNightPreview;
  sound.paperTurn();
  renderNook();
});
$('btn-decor-to-gacha').addEventListener('click', () => {
  decorMode = false;
  decorNightPreview = false;
  setScreen('gacha');
});
document.querySelectorAll('#decor-tabs .d-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    decorTab = btn.dataset.dtab;
    const firstSlot = DECOR_SLOTS.find(s => s.tab === decorTab);
    selectedDecorSlot = (decorTab === 'all' || decorTab === 'scene') ? null : (firstSlot ? firstSlot.id : null);
    sound.paperTurn();
    if (decorTab === 'scene') {
      $('nook-stage')?.classList.remove('decor-focus-low', 'decor-focus-mid');
      panToZone('center', false);
    } else if (selectedDecorSlot) {
      focusCameraForDecorSlot(selectedDecorSlot);
    }
    renderNook();
    renderDecorDrawer();
  });
});

// 奶奶的黄铜摇奖匣入口与摇把交互
$('btn-open-gacha').addEventListener('click', () => setScreen('gacha'));

// 新手前 3 分钟轻气泡引导快捷跳转与手动收起
$('onboarding-cta')?.addEventListener('click', () => {
  const target = $('onboarding-bubble')?.dataset.target;
  if (target === 'sill') {
    $('btn-sill')?.click();
  } else if (target === 'mailbox') {
    const undeveloped = (state.postcards || []).find(c => !c.developed && POSTCARD_POOL[c.templateId]?.isChina);
    if (undeveloped) {
      openPuzzleWorkbench(undeveloped.uid, 24, 'nook');
    } else {
      mailSubTab = 'postcards';
      setScreen('mailbox');
    }
  } else if (target === 'bag') {
    bagSubTab = 'bag';
    setScreen('bag');
  } else if (target === 'gacha') {
    setScreen('gacha');
  }
});
$('onboarding-close')?.addEventListener('click', () => {
  sound.paperTurn();
  commit(dismissOnboarding(state));
});
$('btn-gacha-crank').addEventListener('click', () => triggerGachaDraw(1));
$('btn-gacha-1').addEventListener('click', () => triggerGachaDraw(1));
$('btn-gacha-5').addEventListener('click', () => triggerGachaDraw(5));
$('btn-gacha-ad').addEventListener('click', async () => {
  const ad = await watchRewardedAd('gachaFree');
  if (!ad.completed) return;
  const res = claimAdGachaTicket(state, { skipCapCheck: Boolean(ad.serverRedeemed) });
  if (!res.ok) return showToast(res.reason);
  sound.celebrate();
  commit(finalizeAdState(res.state, ad));
  if (ad.serverRedeemed) void flushCloudStateNow(state);
  showToast('奶奶递来 +1 张免费「旅途副券」，快去摇摇看吧！');
});

$('hotspot-apang').addEventListener('click', (e) => {
  if (decorMode || Date.now() - lastWideDragAt < 220) return;
  const found = findEquippedSlotByPredicate(state.equippedDecor, it => it.isApang);
  if (!found) return;
  sound.petCat();
  const pt = clientToWorld(e.clientX, e.clientY);
  atmosphere.spawnBurst(pt.x, pt.y, 'pet');
  showToast('大橘阿胖在草编蒲团上翻了个身，呼噜呼噜睡得正香');
});

$('btn-bundle-seal').addEventListener('click', () => {
  if (state.reunion && !state.reunion.claimed) {
    reunionPageIdx = 0;
    setScreen('reunion');
  } else {
    mailSubTab = 'letters';
    setScreen('mailbox');
  }
});

$('btn-open-reunion').addEventListener('click', () => {
  reunionPageIdx = 0;
  setScreen('reunion');
});

$('btn-mute').addEventListener('click', () => {
  sound.muted = !sound.muted;
  $('icon-sound').style.opacity = sound.muted ? '0.45' : '1';
  showToast(sound.muted ? '已静音' : '已开启治愈微音效');
});

$('btn-coins-tip').addEventListener('click', () => {
  showToast(walletMeta.linked
    ? '已直接关联《拼图小窝》主游戏金币钱包（mobile_collection_wallets），与拼图和图包共用同一笔金币'
    : '通用主游戏金币：与《拼图小窝》拼图、图鉴、任务共用同一套金币');
});

// 手势滑动拂去阳光金尘
let wiping = false;
function handleWipeEvent(e) {
  if (state.dustLevel <= 0) return;
  const pt = e.touches ? e.touches[0] : e;
  const wp = clientToWorld(pt.clientX, pt.clientY);
  atmosphere.wipeAt(wp.x, wp.y);
}
canvas.addEventListener('pointerdown', (e) => { wiping = true; handleWipeEvent(e); });
canvas.addEventListener('pointermove', (e) => { if (wiping) handleWipeEvent(e); });
window.addEventListener('pointerup', () => { wiping = false; });

// 底部导航与布包页签
document.querySelectorAll('[data-open]').forEach(btn => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.open;
    if (target === 'bag') bagSubTab = 'bag';
    setScreen(target);
  });
});
document.querySelectorAll('[data-close]').forEach(btn => {
  btn.addEventListener('click', () => setScreen(btn.dataset.close));
});
document.querySelectorAll('#bag-tabs .cloth-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    bagSubTab = btn.dataset.bagtab;
    sound.paperTurn();
    renderBagScreen();
  });
});

$('btn-send-off').addEventListener('click', () => {
  if (bagSubTab !== 'bag') {
    setScreen('nook');
    return;
  }
  if (state.status === 'away') return showToast('团子已经在旅途中啦');
  const liveNow = getLiveNow();
  if (!hasUrlDemo && liveNow > state.now) {
    state = advanceRealClock(state, liveNow).state;
  }
  const res = sendOffNow(state);
  if (res.departed) {
    state = res.state;
    saveState(state);
    playDepartureAnimation();
    if (res.isEmptyBag) {
      showToast('团子空着小布包出去附近溜达啦，半路也会寄回明信片哦');
    }
  }
});

// 右侧时光控制台事件
document.querySelectorAll('[data-skip-hours]').forEach(btn => {
  btn.addEventListener('click', () => skipTimeMs(Number(btn.dataset.skipHours) * HOUR));
});
document.querySelectorAll('[data-skip-days]').forEach(btn => {
  btn.addEventListener('click', () => skipTimeMs(Number(btn.dataset.skipDays) * DAY));
});
$('btn-sync-realtime')?.addEventListener('click', () => {
  const liveCoins = state.coins;
  debugTimeShiftMs = 0;
  state = syncWalletCoins(createInitialState(Date.now() + serverClockOffset), liveCoins);
  saveState(state);
  animOverride = null;
  $('tuanzi-ribbon').classList.remove('show');
  setScreen('nook');
  showToast('已切回当前现实时间与真实节气');
});
$('btn-reset-day1').addEventListener('click', () => {
  const liveCoins = state.coins;
  debugTimeShiftMs = 0;
  state = syncWalletCoins(createInitialState(Date.now() + serverClockOffset), liveCoins);
  saveState(state);
  animOverride = null;
  $('tuanzi-ribbon').classList.remove('show');
  setScreen('nook');
  showToast('已重置为今日初始小窝（保留主游戏共享金币余额）');
});

document.querySelectorAll('[data-scene]').forEach(btn => {
  btn.addEventListener('click', () => {
    const sid = btn.dataset.scene;
    state = setSceneOverride(state, sid);
    state.weatherOverride = null;
    saveState(state);
    sound.paperTurn();
    if (activeScreen !== 'nook') setScreen('nook');
    else renderAll();
    const sc = ROOM_SCENE_MAP[sid];
    showToast(sc ? `已切换至「${sc.fullTitle}」` : '已恢复随四季节气自动切换实景');
  });
});

document.querySelectorAll('[data-weather]').forEach(btn => {
  btn.addEventListener('click', () => {
    const w = btn.dataset.weather;
    state.weatherOverride = w === 'auto' ? null : w;
    state.sceneOverride = null;
    saveState(state);
    renderAll();
  });
});

$('btn-demo-pet').addEventListener('click', () => {
  if (activeScreen !== 'nook') setScreen('nook');
  triggerPetCat();
});
$('btn-demo-depart').addEventListener('click', () => playDepartureAnimation());
$('btn-demo-return').addEventListener('click', () => playReturnAnimation());
$('btn-demo-day30').addEventListener('click', () => {
  state = createInitialState();
  state = packBag(state, { food: 'bento', tool: 'camera', wish: 'token-apang' });
  state = togglePantrySlot(state, 1, 'osmanthus');
  skipTimeMs(30 * DAY + 6 * HOUR);
});

$('btn-demo-tickets').addEventListener('click', async () => {
  state = structuredClone(state);
  state.tickets = (state.tickets || 0) + 5;
  state.coins = (state.coins || 0) + 72;
  saveState(state);
  sound.fishChime();
  renderAll();
  await pushMainWalletDelta(`completion:demo-48p-${Date.now()}`, 72);
  showToast('主游戏拼完 48 片拼图入账 +72 金币，并赠 +5 旅途副券');
});

$('btn-demo-unlock-decor').addEventListener('click', () => {
  state = structuredClone(state);
  state.ownedDecor = Object.keys(DECOR_ITEMS);
  state.equippedDecor = {
    desk: 'lamp-mushroom',
    window: 'win-windchime',
    sillPlant: 'sill-sprout',
    leftFloor: 'bench-basket',
    shelf1L: 's1l-jellyfish',
    shelf1R: 's1r-musicbox',
    shelf2L: 's2l-vase',
    shelf2R: 's2r-sailboat',
    shelf3: 's3-map',
    shelf4L: 's2l-globe',
    shelf4R: 's2r-journals',
    centerRug: 'rug-tapestry',
    cushion: 'cushion-floral',
    benchL: 'bench-teatray',
    benchR: 'bench-gramophone',
    catCorner: 'corner-cattree',
    doorWall: 'door-mailbag',
    outfit: 'outfit-default',
  };
  for (const cid of ['cn-hangzhou', 'cn-suzhou', 'cn-chengdu']) {
    const ex = state.postcards.find(c => c.templateId === cid);
    if (ex) { ex.developed = true; ex.read = true; }
    else {
      state.postcards.unshift({
        uid: `pc-demo-${cid}`,
        templateId: cid,
        arrivedAt: state.now - HOUR,
        seasonLabel: POSTCARD_POOL[cid].seasonTag,
        cnDate: '十月十八',
        read: true,
        developed: true,
      });
    }
  }
  state.wallPostcards = {
    wallFrame1: 'cn-hangzhou',
    wallFrame2: 'cn-suzhou',
    wallFrame3: 'cn-chengdu',
  };
  saveState(state);
  sound.celebrate();
  enterDecorMode('wallFrame3');
  showToast('已解锁全套 35 件宽房家具与 3 框中国明信片墙，左右滑动尽情混搭吧！');
});

$('btn-demo-china-album')?.addEventListener('click', () => {
  state = structuredClone(state);
  const totalChina = CHINA_POSTCARD_IDS.length;
  const keepMistyCount = 2;
  CHINA_POSTCARD_IDS.forEach((cid, idx) => {
    const dev = idx < totalChina - keepMistyCount;
    const existing = state.postcards.find(c => c.templateId === cid);
    if (existing) {
      existing.developed = dev;
      existing.read = dev;
    } else {
      state.postcards.unshift({
        uid: `pc-demo-${cid}`,
        templateId: cid,
        arrivedAt: state.now - (idx + 1) * HOUR,
        seasonLabel: POSTCARD_POOL[cid].seasonTag,
        cnDate: ['十月十八', '三月十二', '五月廿四', '六月初八', '十一月雪', '腊月十五', '七月初六', '四月廿一'][idx % 8] || '十月十八',
        read: dev,
        developed: dev,
      });
    }
  });
  saveState(state);
  sound.celebrate();
  scrapSubTab = 'china';
  chinaRegionFilter = 'all';
  setScreen('scrapbook');
  showToast(`已集齐全部 ${totalChina} 城《华夏行记》中国明信片（留 2 张可体验 24 片显影）`);
});

// 支持 URL ?demo=day30|decorated|china-album|china-partial 和 ?screen=gacha|decor|shop|mailbox|scrapbook|bag|puzzle 直接预览指定页
$('btn-exit-host')?.addEventListener('click', () => {
  flushCloudStateNow(state);
  sound.paperTurn();
  if (window.jigsawHost?.close) window.jigsawHost.close();
});
window.addEventListener('pagehide', () => flushCloudStateNow(state));

if (urlParams.get('demo') === 'china-album' || urlParams.get('demo') === 'china-partial') {
  state = createInitialState();
  const isFull = urlParams.get('demo') === 'china-album';
  const count = isFull ? CHINA_POSTCARD_IDS.length : 12;
  state.postcards = [];
  CHINA_POSTCARD_IDS.slice(0, count).forEach((cid, idx) => {
    state.postcards.push({
      uid: `pc-demo-${cid}`,
      templateId: cid,
      arrivedAt: state.now - (idx + 1) * HOUR,
      seasonLabel: POSTCARD_POOL[cid].seasonTag,
      cnDate: ['十月十八', '三月十二', '五月廿四', '六月初八', '十一月雪', '腊月十五', '七月初六', '四月廿一'][idx % 8] || '十月十八',
      read: isFull ? true : idx < 10,
      developed: isFull ? true : idx < 10,
    });
  });
  const regParam = urlParams.get('region');
  if (regParam && CHINA_REGIONS.some(r => r.id === regParam)) {
    chinaRegionFilter = regParam;
  }
} else if (urlParams.get('demo') === 'day30') {
  state = createInitialState();
  state = packBag(state, { food: 'bento', tool: 'camera', wish: 'token-apang' });
  state = togglePantrySlot(state, 1, 'osmanthus');
  state = simulateTo(state, state.now + 30 * DAY + 6 * HOUR).state;
} else if (urlParams.get('demo') === 'decorated') {
  state = createInitialState();
  state.onboardingDismissed = true;
  state.ownedDecor = Object.keys(DECOR_ITEMS);
  state.equippedDecor = {
    desk: 'lamp-mushroom',
    window: 'win-windchime',
    sillPlant: 'sill-sprout',
    leftFloor: 'bench-basket',
    shelf1L: 's1l-jellyfish',
    shelf1R: 's1r-musicbox',
    shelf2L: 's2l-vase',
    shelf2R: 's2r-sailboat',
    shelf3: 's3-map',
    shelf4L: 's2l-globe',
    shelf4R: 's2r-journals',
    centerRug: 'rug-tapestry',
    cushion: 'cushion-floral',
    benchL: 'bench-teatray',
    benchR: 'bench-gramophone',
    catCorner: 'corner-cattree',
    doorWall: 'door-mailbag',
    outfit: 'outfit-default',
  };
  for (const cid of ['cn-hangzhou', 'cn-suzhou', 'cn-chengdu']) {
    const ex = state.postcards.find(c => c.templateId === cid);
    if (ex) { ex.developed = true; ex.read = true; }
    else {
      state.postcards.unshift({
        uid: `pc-demo-${cid}`,
        templateId: cid,
        arrivedAt: state.now - HOUR,
        seasonLabel: POSTCARD_POOL[cid].seasonTag,
        cnDate: '十月十八',
        read: true,
        developed: true,
      });
    }
  }
  state.wallPostcards = {
    wallFrame1: 'cn-hangzhou',
    wallFrame2: 'cn-suzhou',
    wallFrame3: 'cn-chengdu',
  };
} else if (urlParams.get('demo') === 'day90-post') {
  state = createInitialState();
  state = packBag(state, { food: 'bento', tool: 'camera', wish: 'token-apang' });
  state = togglePantrySlot(state, 1, 'osmanthus');
  state = simulateTo(state, state.now + 90 * DAY + 6 * HOUR).state;
  state = claimReunionGift(state).state;
  state.ownedDecor = Object.keys(DECOR_ITEMS);
  state.equippedDecor = {
    ...state.equippedDecor,
    desk: 'lamp-mushroom',
    window: 'win-teru',
    shelf1L: 's1l-jellyfish',
    shelf2L: 's2l-vase',
    shelf2R: 's2r-sailboat',
    outfit: 'outfit-redscarf',
  };
} else if (urlParams.get('demo') === 'crossmix') {
  state = createInitialState();
  state.ownedDecor = Object.keys(DECOR_ITEMS);
  state.equippedDecor = {
    desk: 'lamp-lantern',
    window: 'win-herbs',
    shelf1L: 's1l-teapot',
    shelf1R: 's1r-camera',
    shelf2L: 's2l-globe',
    shelf2R: 's2r-journals',
    shelf3: 's3-keepsakes',
    outfit: 'outfit-redscarf',
  };
}
const urlScene = urlParams.get('scene');
if (urlScene && ROOM_SCENE_MAP[urlScene]) {
  state = setSceneOverride(state, urlScene);
  state.weatherOverride = null;
}
const initScreen = urlParams.get('screen');
const initCardUid = urlParams.get('cardUid');
if (initCardUid) {
  selectedPostcardUid = initCardUid;
}
if (initScreen === 'puzzle') {
  const pieceParam = Number(urlParams.get('pieces') || 24);
  const targetUid = state.postcards[0]?.uid;
  if (targetUid) {
    renderAll();
    openPuzzleWorkbench(targetUid, pieceParam === 48 ? 48 : 24, 'mailbox');
    if (urlParams.get('solved') === '1') {
      setTimeout(() => activeWorkbench?.api?.autoSolve(), 300);
    }
  }
} else if (initScreen === 'decor') {
  decorMode = true;
  decorNightPreview = urlParams.get('night') === '1';
  const initTab = urlParams.get('tab');
  decorTab = ['scene', 'left', 'shelf', 'floor', 'wall', 'outfit'].includes(initTab) ? initTab : 'left';
  const firstSlot = DECOR_SLOTS.find(s => s.tab === decorTab);
  selectedDecorSlot = decorTab === 'scene' ? null : (urlParams.get('slot') || firstSlot?.id || 'desk');
} else if (['bag', 'gacha', 'shop', 'mailbox', 'scrapbook', 'reunion'].includes(initScreen)) {
  activeScreen = initScreen;
  $('screen-nook').classList.toggle('hidden', true);
  $('screen-bag').classList.toggle('hidden', initScreen !== 'bag');
  $('screen-gacha').classList.toggle('hidden', initScreen !== 'gacha');
  $('screen-book').classList.toggle('hidden', !['shop', 'mailbox', 'scrapbook', 'reunion'].includes(initScreen));
}

preloadCatInteractionSprites();
renderAll();
const urlZone = urlParams.get('zone');
if (urlZone && ['left', 'center', 'right'].includes(urlZone)) {
  setTimeout(() => panToZone(urlZone, true), 60);
} else if (decorMode && selectedDecorSlot) {
  setTimeout(() => focusCameraForDecorSlot(selectedDecorSlot), 60);
}
const urlRoam = urlParams.get('roam');
if (urlRoam && WIDE_ROAM_SPOTS[urlRoam]) {
  catRoamSpot = urlRoam;
  autoIdlePose = urlRoam === 'window' ? 'floor-peek' : urlRoam === 'wall' ? 'floor-sit' : 'loaf';
  renderNook();
}
reportHostSummary(state);
if (hostBridge?.loadState) {
  void hydrateFromHostCloud();
} else {
  void refreshMainWallet();
}
startLiveClock();
startCatLifeLoop();
window.addEventListener('focus', () => {
  if (hostBridge?.loadState) {
    if (cloudSyncTimer) {
      void flushCloudStateNow(state);
    } else if (Date.now() - lastHostClockRefreshAt > 5000) {
      void hydrateFromHostCloud();
    }
  } else {
    void refreshMainWallet();
    tickRealClock(true);
  }
});
requestAnimationFrame(() => {
  $('room-bg-day30').classList.add('smooth-fade');
  $('tuanzi-actor').classList.add('smooth-actor');
  document.querySelectorAll('.screen-layer').forEach(el => el.classList.add('smooth-layer'));
});
