// 「团子去旅行 2.0」手作绘本可玩交互原型主控制器
import {
  AD_PLACEMENTS, CHINA_POSTCARD_IDS, CHINA_REGIONS, DAY, DECOR_ITEMS, DECOR_SLOTS, GACHA_CONFIG, HOUR,
  ITEMS, NPCS, PET_WHISPERS, POSTCARD_POOL, ROOM_SCENES, ROOM_SCENE_MAP, SOUVENIRS,
} from './catalog.js';
import {
  advanceRealClock, applyMainGameInboxItems, buyItem, claimAdChinaWish, claimAdGachaTicket, claimAdPuzzleDouble, claimAdPuzzleHint,
  claimAdSillDouble, claimAdTripRush, claimChinaRegionMilestone, claimReunionGift, claimSill, classifyPetZone, clearDust, clearWorkbenchProgress, completePostcard, createInitialState,
  dismissOnboarding, equipDecor, feedSnack, getAdRemaining, getBagRouteForecast, getChinaCollectionStats, getChinaRegionMilestones, getDerivedView, getHomeIdlePose, getNextSillMs, getOnboardingCue, getSillPortions, getTotalClaimableMilestones, getTripCountdown,
  getWorkbenchProgress, packBag, playWithWand, replyLetter, saveWorkbenchProgress, sendOffNow, setSceneOverride, setTreatDish, simulateTo, spinGacha,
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
        if (!isEmbedMode && !hasUrlDemo) {
          if (parsed.debugManualClock) {
            debugTimeShiftMs = (parsed.now || Date.now()) - Date.now();
            return parsed;
          }
          const nowMs = Date.now();
          if (parsed.now < nowMs && nowMs - parsed.now < 365 * DAY) {
            return advanceRealClock(parsed, nowMs).state;
          }
        }
        return parsed;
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
        state = remote.state;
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
let decorTab = 'desk'; // 'all' | 'desk' | 'shelf' | 'window' | 'outfit'
let selectedDecorSlot = 'desk'; // null or slot id
let decorNightPreview = false;
let gachaSpinning = false;
let lastGachaResults = null;
let bagSubTab = 'bag'; // 'bag' | 'pantry' | 'treat'
let mailSubTab = 'postcards'; // 'postcards' | 'letters'
let scrapSubTab = 'china'; // 'china' | 'overview' | 'souvenirs' | 'memories'
let chinaRegionFilter = 'all'; // 'all' | 'jiangnan' | 'southwest' | 'north' | 'coast'
let selectedPostcardUid = null;
let selectedLetterUid = null;
let activeWorkbench = null; // { uid, pieceCount, returnScreen, freeHintUsed, doubleClaimed, lastResult, api }
let reunionPageIdx = 0;
let animOverride = null; // 'departing' | 'returning' | 'purr' | 'belly' | 'eat' | 'play' | 'grumpy' | null
let animTimer = 0;
let currentCatPose = 'nap';
let autoIdlePose = null;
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
  wave: './assets/cat/tuanzi-wave.webp',
};

// 多帧手绘赛璐璐动画帧序列（告别单张静态贴纸僵硬感！）
const CAT_POSE_CYCLES = {
  knead: {
    frames: ['./assets/cat/tuanzi-knead-1.webp', './assets/cat/tuanzi-knead-2.webp'],
    intervalMs: 420,
  },
  eat: {
    frames: ['./assets/cat/tuanzi-eat.webp', './assets/cat/tuanzi-eat-2.webp'],
    intervalMs: 260,
  },
  play: {
    frames: ['./assets/cat/tuanzi-play.webp', './assets/cat/tuanzi-play-2.webp'],
    intervalMs: 270,
  },
  groom: {
    frames: ['./assets/cat/tuanzi-groom.webp', './assets/cat/tuanzi-groom-2.webp'],
    intervalMs: 480,
  },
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
  ...Object.values(CAT_POSE_SPRITES),
  './assets/cat/tuanzi-knead-2.webp',
  './assets/cat/tuanzi-eat-2.webp',
  './assets/cat/tuanzi-play-2.webp',
  './assets/cat/tuanzi-groom-2.webp',
  './assets/cat/tuanzi-walk-out-1.webp',
  './assets/cat/tuanzi-walk-out-2.webp',
  './assets/cat/tuanzi-walk-out-3.webp',
  './assets/cat/tuanzi-walk-in-1.webp',
  './assets/cat/tuanzi-walk-in-2.webp',
  './assets/cat/tuanzi-note.webp',
  './assets/icons/feather-wand.webp',
];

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

function syncCatSpriteAnimation(pose, baseSrc) {
  const sprite = $('tuanzi-sprite');
  if (!sprite) return;
  const key = `${pose}:${baseSrc}`;
  if (catFrameKey === key) return;
  stopCatSpriteCycle();
  catFrameKey = key;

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
  // 睁眼待机姿态自然眨眼（歪头好奇 / 乖坐期待每 3~4.6 秒轻眨一下眼睛）
  if (pose === 'curious' || (pose === 'wait' && baseSrc.includes('tuanzi-wait.webp'))) {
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

/** 团子在家时的自主活态生活循环：每 9~14 秒自然切换伸懒腰、打哈欠、舔爪洗脸、踩奶、歪头看你、揣手手、打盹 */
function startCatLifeLoop() {
  clearTimeout(catLifeTimer);
  const scheduleNext = () => {
    const delayMs = 9500 + Math.round(Math.random() * 5000);
    catLifeTimer = setTimeout(() => {
      scheduleNext();
      if (activeScreen !== 'nook' || decorMode || animOverride || state.status !== 'home' || state.pack?.food) return;
      if (getDerivedView(state).hasPendingReunion) return;
      const eq = state.equippedDecor || {};
      const outfitId = eq.outfit || 'outfit-default';
      if (outfitId !== 'outfit-default') {
        autoIdlePose = autoIdlePose === 'wait' ? 'nap' : 'wait';
      } else {
        const hour = new Date(getLiveNow() + 8 * 3600000).getUTCHours();
        const isLateNight = hour >= 23 || hour < 6;
        const pool = isLateNight
          ? ['nap', 'loaf', 'nap', 'yawn', 'groom', 'knead']
          : ['loaf', 'curious', 'groom', 'knead', 'yawn', 'stretch', 'nap'];
        const candidates = pool.filter(p => p !== currentCatPose);
        autoIdlePose = candidates[Math.floor(Math.random() * candidates.length)] || 'loaf';
      }
      renderNook();
      triggerPosePop();
    }, delayMs);
  };
  scheduleNext();
}

const $ = (id) => document.getElementById(id);
const phoneEl = $('phone-root');
const canvas = $('atmosphere-canvas');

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
  const rect = phoneEl.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    atmosphere.resize(rect.width, rect.height);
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

function enterDecorMode(slotId = 'desk') {
  activeScreen = 'nook';
  decorMode = true;
  selectedDecorSlot = slotId;
  const slotObj = DECOR_SLOTS.find(s => s.id === slotId);
  decorTab = slotObj ? slotObj.tab : 'all';
  $('screen-nook').classList.remove('hidden');
  $('screen-bag').classList.add('hidden');
  $('screen-gacha').classList.add('hidden');
  $('screen-book').classList.add('hidden');
  sound.paperTurn();
  renderAll();
}

function exitDecorMode() {
  decorMode = false;
  decorNightPreview = false;
  sound.paperTurn();
  renderAll();
}

function commit(nextState) {
  state = nextState;
  saveState(state);
  renderAll();
}

/* =========================================================
   RENDER: NOOK MAIN SCENE + 6 SCENES + IN-SITU DECOR + LIVE TUANZI
   ========================================================= */
function renderInSituDecorLayers(activeScene) {
  const plateEl = $('day1-plate-canvas');
  const plateImg = $('room-bg-day1');
  const coverImg = $('room-bg-day30');
  const layersEl = $('decor-layers');
  const slotsEl = $('decor-slots-overlay');
  const eq = state.equippedDecor || {};

  if (activeScene.layout === 'cover') {
    if (coverImg.getAttribute('src') !== activeScene.bg) coverImg.setAttribute('src', activeScene.bg);
    coverImg.style.opacity = '1';
    if (plateEl) plateEl.style.opacity = '0';
    layersEl.innerHTML = '';
    slotsEl.innerHTML = '';
    return;
  }

  // 同视角 768×1376 室内画板（初秋 / 仲春樱窗 / 雨巷听雨 / 盛夏萤夜 共用同一精确坐标系）
  if (plateImg.getAttribute('src') !== activeScene.bg) plateImg.setAttribute('src', activeScene.bg);
  if (plateEl) plateEl.style.opacity = '1';
  coverImg.style.opacity = '0';

  if (!activeScene.supportsDecor) {
    layersEl.innerHTML = '';
    slotsEl.innerHTML = '';
    return;
  }

  // 仅初秋自由装扮画板渲染 7 个原地融合羽化贴片（严格锁定原生 768×1376 百分比坐标，零贴纸漂移！）
  const patchHtml = [];
  for (const slot of DECOR_SLOTS) {
    if (slot.id === 'outfit') continue;
    const itemId = eq[slot.id];
    const item = itemId ? DECOR_ITEMS[itemId] : null;
    if (!item?.patch || !item?.rect) continue;
    patchHtml.push(
      `<img class="decor-patch" src="${item.patch}" alt="${item.name}" style="left:${item.rect.left}%; top:${item.rect.top}%; width:${item.rect.width}%; height:${item.rect.height}%;" />`
    );
  }
  layersEl.innerHTML = patchHtml.join('');

  // 仅装扮模式（切到摆件页签时）显示「一格一位」轻盈虚线框
  if (decorMode && decorTab !== 'scene' && decorTab !== 'outfit') {
    slotsEl.innerHTML = DECOR_SLOTS.map(slot => {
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
        e.stopPropagation();
        selectedDecorSlot = btn.dataset.selectSlot;
        const slotObj = DECOR_SLOTS.find(s => s.id === selectedDecorSlot);
        if (slotObj) decorTab = slotObj.tab;
        sound.paperTurn();
        renderNook();
        renderDecorDrawer();
      });
    });
  } else {
    slotsEl.innerHTML = '';
  }
}

function renderNook() {
  const view = getDerivedView(state);
  const eq = state.equippedDecor || {};
  // 在装扮抽屉编辑家具摆件时，自动展示「初秋午后」可摆件底图；在「场景 / 穿搭」页签下则实时预览当前选定场景！
  const activeScene = (decorMode && decorTab !== 'scene' && decorTab !== 'outfit')
    ? ROOM_SCENE_MAP['autumn-day']
    : view.activeScene;
  const isSnowRoom = activeScene.id === 'winter-snow';

  // 1. 装扮模式时上移整个实景舞台，露出全部木架、左桌台灯与团子
  $('screen-nook').classList.toggle('is-veranda', activeScene.id === 'sunset-veranda');
  $('nook-stage').classList.toggle('decor-mode', decorMode);
  $('nook-hud-layer').classList.toggle('hidden', decorMode);
  $('decor-ui-layer').classList.toggle('hidden', !decorMode);
  const canNightPreview = activeScene.supportsDecor;
  $('btn-decor-night').style.display = canNightPreview ? 'inline-flex' : 'none';
  $('night-preview-veil').classList.toggle('active', decorMode && canNightPreview && decorNightPreview);
  $('decor-night-label').textContent = decorNightPreview ? '切回初秋午后' : '试看雪夜灯效';

  renderInSituDecorLayers(activeScene);

  // 2. 更新窗外粒子气候 & 屋内动态台灯/廊灯/水母光晕 & 微尘
  const deskItem = eq.desk ? DECOR_ITEMS[eq.desk] : null;
  const effectiveLampGlow = activeScene.supportsDecor ? (deskItem?.lampGlow || null) : activeScene.lampGlow;
  const effectiveJellyGlow = activeScene.supportsDecor ? (eq.shelf1L === 's1l-jellyfish') : activeScene.hasJellyGlow;
  const effectiveWeather = (decorMode && canNightPreview && decorNightPreview) ? 'snow' : view.weather;

  atmosphere.setScene({
    weather: effectiveWeather,
    isEvolved: isSnowRoom,
    windowMode: activeScene.windowMode,
    dustLevel: decorMode ? 0 : state.dustLevel,
    lampGlow: effectiveLampGlow,
    hasJellyGlow: effectiveJellyGlow,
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
  if (view.sillPortions > 0 && !view.hasPendingReunion) {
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
    if (state.status === 'home' && !view.hasPendingReunion) {
      wandBtn.style.display = 'flex';
      const todayKey = new Date((state.now || Date.now()) + 8 * HOUR).toISOString().slice(0, 10);
      const playedToday = state.playStats?.dayKey === todayKey ? (state.playStats.count || 0) : 0;
      $('wand-play-label').textContent = playedToday < 3 ? `逗它玩 (${playedToday}/3)` : '逗它玩';
    } else {
      wandBtn.style.display = 'none';
    }
  }
  if (state.status === 'home' && !view.hasPendingReunion && fishCount > 0) {
    $('btn-feed-snack').style.display = 'flex';
    $('snack-count').textContent = `喂小鱼干 (${fishCount})`;
  } else {
    $('btn-feed-snack').style.display = 'none';
  }
  // 团子在旅途中时，显示实时旅途倒计时牌 + 咕咕加急飞鸽传书（出门/挥爪告别过场期间先让出舞台，演完再优雅浮现！）
  const inWalkCutscene = animOverride === 'departing' || animOverride === 'wave' || animOverride === 'returning';
  const rushRem = getAdRemaining(state, 'tripRush');
  const showRush = !inWalkCutscene && state.status === 'away' && Boolean(state.trip) && !view.hasPendingReunion && rushRem > 0;
  if (showRush) {
    $('btn-trip-rush').style.display = 'flex';
    $('trip-rush-sub').textContent = `▶ 看视频立刻带回明信片 (${rushRem}/2)`;
  } else {
    $('btn-trip-rush').style.display = 'none';
  }
  updateLiveTripCountdown(showRush, view.hasPendingReunion);

  // 5. 门口红丝带信捆火漆（重逢雪夜房或有积压未读信件时显示）
  const showBundle = isSnowRoom && (view.hasPendingReunion || view.unreadTotal >= 2);
  $('btn-bundle-seal').style.display = showBundle ? 'flex' : 'none';
  $('bundle-count').textContent = String(Math.max(view.unreadTotal, view.hasPendingReunion ? 5 : 0));

  // 6. 团子多帧活态姿态与整猫无缝穿搭（留守绿花坐垫永不消失，走路/挥爪/踩奶/洗脸/嚼鱼干/扑羽毛全多帧活起来！）
  const actor = $('tuanzi-actor');
  const cushionUnderlay = $('tuanzi-cushion-underlay');
  const zzz = $('zzz-layer');
  const wandFx = $('wand-teaser-fx');
  const outfit = DECOR_ITEMS[eq.outfit] || DECOR_ITEMS['outfit-default'];
  const wasWalking = actor.classList.contains('is-walking');
  actor.className = 'tuanzi-actor';
  if (activeScene.actorClass) actor.classList.add(activeScene.actorClass);
  if (state.winterScarfUnlocked) actor.classList.add('has-scarf');
  if (wandFx) wandFx.classList.toggle('active', !decorMode && animOverride === 'play');

  if (cushionUnderlay) {
    cushionUnderlay.className = 'tuanzi-cushion-underlay';
    if (activeScene.actorClass) cushionUnderlay.classList.add(activeScene.actorClass);
  }

  let resolvedPose = 'nap';
  let resolvedSrc = outfit.napSprite || './assets/cat/tuanzi-nap.webp';
  let showCushionUnderlay = false;
  let isWalkingPose = false;

  if (decorMode) {
    resolvedSrc = outfit.waitSprite || './assets/cat/tuanzi-wait.webp';
    actor.classList.add('pose-wait');
    zzz.classList.remove('show');
    resolvedPose = 'wait';
  } else if (animOverride === 'departing') {
    resolvedSrc = './assets/cat/tuanzi-walk-out-1.webp';
    actor.classList.add('pose-departing', 'is-walking');
    zzz.classList.remove('show');
    resolvedPose = 'departing';
    showCushionUnderlay = true;
    isWalkingPose = true;
  } else if (animOverride === 'wave') {
    resolvedSrc = './assets/cat/tuanzi-wave.webp';
    actor.classList.add('pose-wave');
    zzz.classList.remove('show');
    resolvedPose = 'wave';
    showCushionUnderlay = true;
  } else if (animOverride === 'returning') {
    resolvedSrc = './assets/cat/tuanzi-walk-in-1.webp';
    actor.classList.add('pose-returning', 'is-walking');
    zzz.classList.remove('show');
    resolvedPose = 'returning';
    showCushionUnderlay = true;
    isWalkingPose = true;
  } else if (animOverride && CAT_POSE_SPRITES[animOverride]) {
    resolvedSrc = CAT_POSE_SPRITES[animOverride];
    actor.classList.add(`pose-${animOverride}`);
    zzz.classList.remove('show');
    resolvedPose = animOverride;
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
  } else {
    const idlePose = outfit.id !== 'outfit-default'
      ? (autoIdlePose === 'wait' ? 'wait' : 'nap')
      : (autoIdlePose || getHomeIdlePose(state, getLiveNow()));
    resolvedPose = idlePose;
    if (idlePose === 'wait') {
      resolvedSrc = outfit.waitSprite || './assets/cat/tuanzi-wait.webp';
      actor.classList.add('pose-wait');
      zzz.classList.remove('show');
    } else if (CAT_POSE_SPRITES[idlePose]) {
      resolvedSrc = CAT_POSE_SPRITES[idlePose];
      actor.classList.add(`pose-${idlePose}`);
      zzz.classList.remove('show');
    } else {
      resolvedSrc = outfit.napSprite || './assets/cat/tuanzi-nap.webp';
      actor.classList.add('pose-nap');
      zzz.classList.add('show');
    }
  }

  if (!isWalkingPose && wasWalking && resolvedPose !== 'wave') {
    actor.style.left = '';
    actor.style.bottom = '';
    actor.style.transform = '';
    actor.style.opacity = '';
  }
  if (cushionUnderlay) {
    cushionUnderlay.classList.toggle('show', showCushionUnderlay);
  }
  syncCatSpriteAnimation(resolvedPose, resolvedSrc);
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
    } else if (resolvedPose === 'wave') {
      $('rug-whisper').textContent = '团子在木门边回头挥了挥毛茸茸的小爪子，约定路上寄信给你。';
    } else if (resolvedPose === 'returning') {
      $('rug-whisper').textContent = '门口铃铛叮咚一响，团子背着贝壳挂饰小跑回家啦！';
    } else if (state.status === 'away') {
      const foodName = ITEMS[state.trip?.food]?.name || '行囊';
      $('rug-whisper').textContent = `团子背着「${foodName}」出门旅行了，坐垫上留了一张爪印纸条。`;
    } else if (resolvedPose === 'belly') {
      $('rug-whisper').textContent = '团子开心得翻出软肚皮，四只小肉垫在空中一晃一晃。';
    } else if (resolvedPose === 'knead') {
      $('rug-whisper').textContent = '团子眯着眼在绿花坐垫上左踩右踩，正认真给你踩奶呢。';
    } else if (resolvedPose === 'curious') {
      $('rug-whisper').textContent = '团子歪着小脑袋瞪大绿眼睛看你，悄悄眨了眨眼。';
    } else if (resolvedPose === 'yawn') {
      $('rug-whisper').textContent = '团子张大嘴巴打了个圆滚滚的哈欠，粉红小舌头卷了起来。';
    } else if (resolvedPose === 'loaf') {
      $('rug-whisper').textContent = '团子把两只白爪爪揣进胸口，团成了一只暖乎乎的猫猫面包。';
    } else if (resolvedPose === 'purr') {
      $('rug-whisper').textContent = '团子眯起眼睛使劲蹭着你的手心，喉咙里咕噜咕噜响。';
    } else if (resolvedPose === 'eat') {
      $('rug-whisper').textContent = '团子抱着香酥小鱼干咔哧咔哧嚼得腮帮子鼓鼓的。';
    } else if (resolvedPose === 'play') {
      $('rug-whisper').textContent = '团子瞪大圆眼睛左右开弓，跟着羽毛逗猫棒连环扑腾！';
    } else if (resolvedPose === 'grumpy') {
      $('rug-whisper').textContent = '团子把耳朵压成飞机耳回头瞪你，尾巴气鼓鼓地蓬起来。';
    } else if (resolvedPose === 'groom') {
      $('rug-whisper').textContent = '团子正坐在绿花坐垫上舔舔爪子又洗洗脸，毛茸茸的好软。';
    } else if (resolvedPose === 'stretch') {
      $('rug-whisper').textContent = '团子伸了个大懒腰舒展筋骨，正等你摸摸它或陪它玩。';
    } else if (state.pack.food) {
      $('rug-whisper').textContent = '布包装好啦，你可以轻推小门送它走，或等离开后悄悄出发。';
    } else if (!activeScene.supportsDecor) {
      $('rug-whisper').textContent = activeScene.whisper;
    } else if (deskItem) {
      $('rug-whisper').textContent = `${deskItem.name}亮着暖光，团子在绿花垫子上安稳打盹。`;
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

  // 新手前 3 分钟非阻塞轻气泡引导
  const obEl = $('onboarding-bubble');
  if (obEl) {
    const cue = decorMode ? null : getOnboardingCue(state);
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
   RENDER: LIVE IN-SITU DECORATION DRAWER (实景布置小窝抽屉)
   ========================================================= */
function spawnSlotSparkles(slotId) {
  const slot = DECOR_SLOTS.find(s => s.id === slotId);
  if (!slot) return;
  const cx = -3 + ((slot.box.left + slot.box.width * 0.5) / 100) * 471;
  const cy = ((slot.box.top + slot.box.height * 0.5) / 100) * 844;
  atmosphere.spawnBurst(Math.max(24, Math.min(366, cx)), Math.max(80, Math.min(720, cy)), 'reunion');
}

function renderDecorDrawer() {
  if (!decorMode) return;
  document.querySelectorAll('#decor-tabs .d-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.dtab === decorTab);
  });

  const view = getDerivedView(state);
  const gridEl = $('decor-grid');

  // 专属「场景」图鉴页签：6 套手绘实景小窝一键切换！
  if (decorTab === 'scene') {
    const isAuto = !state.sceneOverride;
    $('decor-slot-hint').innerHTML = `
      <span>当前实景：<b>${view.activeScene.name}</b>${isAuto ? '（随节气自动）' : ''}</span>
      ${isAuto ? '<span>点卡片随时切换</span>' : '<button class="craft-btn scene-auto-link" id="btn-scene-auto">恢复随节气自动</button>'}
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
        atmosphere.spawnBurst(195, 360, 'chime');
        showToast(`已切换至「${sc.fullTitle}」`);
      });
    });
    return;
  }

  const eq = state.equippedDecor || {};
  const owned = state.ownedDecor || [];
  const allItems = Object.values(DECOR_ITEMS);

  // 若选中了具体槽位且与当前切签一致，则突出该槽位并展示该槽位的「暂空此位」按钮
  const slotObj = selectedDecorSlot ? DECOR_SLOTS.find(s => s.id === selectedDecorSlot) : null;
  let list;
  if (decorTab === 'all') {
    list = allItems;
    $('decor-slot-hint').innerHTML = `<span>全部原地融合摆件与穿搭</span><span>点屋里虚线框可按位筛选</span>`;
  } else if (slotObj && slotObj.tab === decorTab) {
    list = allItems.filter(it => it.slot === slotObj.id);
    $('decor-slot-hint').innerHTML = `<span>当前选中：<b>${slotObj.label}</b></span><span>点下方卡片立刻替换</span>`;
  } else {
    const matchingSlots = DECOR_SLOTS.filter(s => s.tab === decorTab).map(s => s.id);
    list = allItems.filter(it => matchingSlots.includes(it.slot));
    const names = DECOR_SLOTS.filter(s => s.tab === decorTab).map(s => s.short).join(' / ');
    $('decor-slot-hint').innerHTML = `<span>范围：${names}</span><span>点击即原地融合换上</span>`;
  }

  // 把已拥有且已摆放的排在前面，未获得的放后面方便浏览收集目标
  list = [...list].sort((a, b) => {
    const ea = eq[a.slot] === a.id ? 2 : owned.includes(a.id) ? 1 : 0;
    const eb = eq[b.slot] === b.id ? 2 : owned.includes(b.id) ? 1 : 0;
    return eb - ea;
  });

  const cards = list.map(item => {
    const isOwned = owned.includes(item.id);
    const isEquipped = eq[item.slot] === item.id;
    const stateCls = isEquipped ? 'on' : isOwned ? 'ready' : 'gacha';
    const stateText = isEquipped ? '已摆放' : isOwned ? '点击换上' : item.source.replace('摇奖·暖金珍品', '摇奖·金珠');
    return `
      <button class="craft-btn decor-card ${isEquipped ? 'equipped' : ''} ${!isOwned ? 'locked' : ''}"
        data-decor-id="${item.id}" data-decor-slot="${item.slot}">
        <img class="thumb" src="${item.thumb}" alt="${item.name}" />
        <div class="d-name">${item.name}</div>
        <div class="d-state ${stateCls}">${stateText}</div>
      </button>
    `;
  });

  // 针对单槽位（非团子穿搭）提供「暂空此位」一键收起
  if (slotObj && slotObj.id !== 'outfit' && slotObj.tab === decorTab) {
    const isEmpty = !eq[slotObj.id];
    cards.push(`
      <button class="craft-btn decor-card ${isEmpty ? 'equipped' : ''}" data-decor-clear="${slotObj.id}">
        <div class="empty-icon-ring">×</div>
        <div class="d-name">暂空此位</div>
        <div class="d-state empty">${isEmpty ? '已留白' : '收起摆件'}</div>
      </button>
    `);
  }

  gridEl.innerHTML = cards.join('');
  $('decor-progress').textContent = `已收集小窝珍品 ${owned.length} / ${allItems.length} 件`;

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
  const whisperEl = $('bag-whisper');
  const sendBtn = $('btn-send-off');

  const view = getDerivedView(state);

  if (bagSubTab === 'bag') {
    const slots = [
      { key: 'food', label: '口粮', empty: '必放吃的' },
      { key: 'tool', label: '器物', empty: '可放器物' },
      { key: 'wish', label: '心愿', empty: '可放信物' },
    ];
    pocketsEl.innerHTML = slots.map(sl => {
      const itemId = state.pack[sl.key];
      const item = itemId ? ITEMS[itemId] : null;
      return `
        <button class="craft-btn pocket-slot" data-unslot="${sl.key}">
          <div class="pocket-circle">
            ${item ? `<img src="${item.icon}" alt="${item.name}" />` : `<span>${sl.empty}</span>`}
          </div>
          <div class="pocket-lbl">${item ? item.name : sl.label}</div>
        </button>
      `;
    }).join('');

    pocketsEl.querySelectorAll('[data-unslot]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (state.status === 'away') return showToast('团子正在外面旅行，回来再重新装包吧');
        const slot = btn.dataset.unslot;
        if (!state.pack[slot]) return;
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
          : '先放一份口粮进布包，再配器物会触发意外旅途故事';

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

    const order = ['fish', 'onigiri', 'bento', 'osmanthus', 'camera', 'umbrella', 'token-apang', 'wish-grandma'];
    trayEl.innerHTML = order.map(id => {
      const item = ITEMS[id];
      const inBag = state.pack[item.slot] === id;
      const count = state.inventory[id] || 0;
      const owned = item.permanent ? count > 0 : count > 0 || inBag;
      const cntLabel = inBag ? '在包里' : item.permanent ? (count > 0 ? '永久' : '未得') : `余 ${count}`;
      return `
        <button class="craft-btn tray-cell ${inBag ? 'in-bag' : ''} ${!owned ? 'depleted' : ''}" data-pick-item="${id}">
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
        if (!inBag && count <= 0) return showToast('柜子里没有这件啦，去杂货铺看看吧');
        sound.waxSnap();
        commit(packBag(state, { ...state.pack, [item.slot]: inBag ? null : id }));
      });
    });

    sendBtn.style.opacity = state.status === 'away' || !state.pack.food ? '0.5' : '1';
    sendBtn.querySelector('span').textContent = state.status === 'away' ? '团子正在旅途中' : '装好，送它出门';
  } else if (bagSubTab === 'pantry') {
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
    const foods = ['fish', 'onigiri', 'bento', 'osmanthus'];
    trayEl.innerHTML = foods.map(id => {
      const item = ITEMS[id];
      const cnt = state.inventory[id] || 0;
      return `
        <button class="craft-btn tray-cell ${cnt <= 0 ? 'depleted' : ''}" data-pantry-add="${id}">
          <img src="${item.icon}" alt="${item.name}" />
          <div class="t-name">${item.name}</div>
          <div class="t-cnt">余 ${cnt}</div>
        </button>
      `;
    }).join('');
    trayEl.querySelectorAll('[data-pantry-add]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.pantryAdd;
        const emptyIdx = state.pantry.findIndex(x => !x);
        if (emptyIdx === -1) return showToast('备品篮 3 格放满啦，点上方可取出');
        if ((state.inventory[id] || 0) <= 0) return showToast('这份口粮用完了，去杂货铺补一点吧');
        sound.waxSnap();
        commit(togglePantrySlot(state, emptyIdx, id));
      });
    });
    sendBtn.style.opacity = '1';
    sendBtn.querySelector('span').textContent = '放好备粮回小窝';
  } else {
    // 窗台招待碟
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
      ? `窗台摆着「${cur.name}」，离线期间会吸引${NPCS[cur.treatTarget].name}来串门`
      : '在窗台小瓷碟放一份点心，路过的拾光镇熟人会进来留信';

    const treats = ['fish', 'onigiri', 'bento', 'osmanthus'];
    trayEl.innerHTML = treats.map(id => {
      const item = ITEMS[id];
      const cnt = state.inventory[id] || 0;
      const active = state.treatDish === id;
      return `
        <button class="craft-btn tray-cell ${active ? 'in-bag' : ''} ${cnt <= 0 && !active ? 'depleted' : ''}" data-treat-pick="${id}">
          <img src="${item.icon}" alt="${item.name}" />
          <div class="t-name">${item.name}</div>
          <div class="t-cnt">${active ? '在碟上' : `余 ${cnt}`}</div>
        </button>
      `;
    }).join('');
    trayEl.querySelectorAll('[data-treat-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.treatPick;
        if (state.treatDish !== id && (state.inventory[id] || 0) <= 0) return showToast('这份点心没有余量啦');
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
    if (!card.developed) prefetchPostcardFull(tpl);
    el.innerHTML = `
      ${topTabs}
      <div class="book-scroll">
        <div class="book-heading" style="margin-top:8px;">
          <h3 style="font-size:21px;">${tpl.fullTitle || tpl.title}</h3>
          <div class="date-line">
            ${tpl.isChina
              ? `<span class="cn-place-pill">${tpl.regionLabel}</span>${card.cnDate} · 寄自${tpl.place}`
              : `${card.seasonLabel} · ${card.cnDate} · 寄自${tpl.place}`}
          </div>
        </div>

        <div class="pc-stage-card">
          <img class="pc-tape" src="./assets/uikit/washi-tape.webp" alt="" />
          <div class="pc-photo-frame ${card.developed ? '' : 'undeveloped'}">
            <img src="${card.developed ? cardFullSrc : cardThumbSrc}" alt="${tpl.title}" decoding="async" onerror="this.onerror=null;this.src='${cardThumbSrc}'" />
            ${card.developed ? '' : `
              <div class="pc-mist-overlay">
                <strong style="font-size:17px;">记忆尚未显影</strong>
                <span style="font-size:13px; line-height:1.5;">拼完 24 片明信片<br/>即可看清全画并解锁更多片数</span>
              </div>
            `}
            <div class="pc-postmark-mini">
              <span>${tpl.postmark || '拾光镇'}</span>
              <span>${card.cnDate}</span>
            </div>
          </div>
        </div>

        <div class="pc-pager-row">
          ${cards.length > 1
            ? `<button class="craft-btn ink-turn" id="pc-prev" style="${cardIdx <= 0 ? 'opacity:0.35' : ''}">← 上一张</button>
               <span>第 ${cardIdx + 1} / ${cards.length} 张</span>
               <button class="craft-btn ink-turn" id="pc-next" style="${cardIdx >= cards.length - 1 ? 'opacity:0.35' : ''}">下一张 →</button>`
            : `<span>共 ${cards.length} 张明信片</span>`}
          <button class="craft-btn china-jump-link" id="pc-open-china">华夏集 ${chinaStats.collected}/${chinaStats.total} ›</button>
        </div>

        <div class="pc-quote-card">
          <div class="pc-quote-text">“${tpl.line}”</div>
          <div class="letter-sign">—— 团子</div>
        </div>

        ${card.developed ? `
          <div class="margin-stamp-row" style="margin-top:4px; padding-top:10px;">
            <img class="portrait" src="${NPCS[tpl.npcId].portrait}" alt="" style="width:48px; height:48px;" />
            <div>
              <div class="ms-title">隐形墨水后记已显现 · 已解锁至主图库</div>
              <div class="ms-sub">${tpl.hiddenNote}</div>
            </div>
          </div>
        ` : `
          <div class="pc-hint-strip">
            未显影明信片不耗体力：拼完 24 片即可获得 +30 金币与 +1 副券，并解锁至主游戏图库建房（支持 48 / 108 / 300 / 500 片多人共拼）。
          </div>
        `}
      </div>

      <div class="book-cta-center">
        ${unlockedMore ? `
          <button class="craft-btn book-wax-ribbon-btn" id="btn-pc-open-gallery">
            <img class="rb" src="./assets/uikit/paper-ribbon.webp" alt="" />
            <span>去图库开公开房</span>
            <img class="sl" src="./assets/uikit/wax-paw.webp" alt="" />
          </button>
          <div class="pc-main-sync-row">
            <button class="craft-btn pc-main-sync-btn" id="btn-play-pc" style="width:100%;">${saved24Count > 0 ? `继续 24 片重温（已拼 ${saved24Count}/24）` : '重温 24 片明信片'}</button>
          </div>
        ` : `
          <button class="craft-btn book-wax-ribbon-btn" id="btn-play-pc">
            <img class="rb" src="./assets/uikit/paper-ribbon.webp" alt="" />
            <span>${saved24Count > 0 ? `继续 24 片显影（已拼 ${saved24Count}/24）` : '开始 24 片显影 (+30 金币)'}</span>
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
    // 拾光来信（一屏一事，真实折纸回信）
    const letters = state.letters;
    if (!letters.length) {
      el.innerHTML = `
        ${topTabs}
        <div class="book-heading"><h3>拾光来信</h3></div>
        <div class="hand-prose" style="margin-top:26px;">
          还没有收到邻居和动物伙伴的来信。试试给团子装上「鱼肉便当 + 旧相机」，或者把时光快进 +7 天 / +30 天，拾光镇的熟人们就会陆续寄来暖心的信件。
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

    el.innerHTML = `
      ${topTabs}
      <div class="book-scroll">
        <div class="letter-head">
          <div class="letter-portrait-wrap">
            <img src="${npc.portrait}" alt="${npc.name}" />
            <div class="red-postmark">
              <span>${npc.postmark}</span>
              <span>${letter.cnDate.slice(0, 2)}</span>
            </div>
          </div>
          <div class="letter-who">
            <h3>${npc.name}的来信</h3>
            <div class="scribe">
              <img src="${NPCS.gugu.portrait}" alt="" />
              <span>${npc.scribe} · 第${['一', '二', '三'][letter.step - 1] || letter.step}封</span>
            </div>
          </div>
        </div>

        <div class="ruled-letter">
          ${tpl.salutation}<br/>
          ${tpl.body}
        </div>
        <div class="letter-sign">${tpl.sign}</div>
      </div>

      <div class="reply-zone">
        <div class="reply-prompt">
          ${letter.chosenReplyId ? '已托咕咕局长带回你的小纸条：' : '折一张小纸条，托咕咕局长带回去：'}
        </div>
        <div class="paper-slips">
          ${tpl.choices.map(ch => {
            const picked = letter.chosenReplyId === ch.id;
            return `
              <button class="paper-slip ${picked ? 'picked' : ''}" data-reply="${ch.id}" ${letter.chosenReplyId ? 'disabled' : ''}>
                ${ch.label}
                ${picked ? `<img class="mini-seal" src="./assets/uikit/wax-paw.webp" alt="" />` : ''}
              </button>
            `;
          }).join('')}
        </div>
        ${letters.length > 1 ? `
          <div style="display:flex; justify-content:space-between; margin-top:10px;">
            <button class="craft-btn ink-turn" id="lt-prev" style="${idx <= 0 ? 'opacity:0.35' : ''}">← 上一封</button>
            <span class="book-folio">${idx + 1} / ${letters.length}</span>
            <button class="craft-btn ink-turn" id="lt-next" style="${idx >= letters.length - 1 ? 'opacity:0.35' : ''}">下一封 →</button>
          </div>
        ` : ''}
      </div>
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
  const shopIds = ['fish', 'onigiri', 'bento', 'osmanthus', 'camera', 'umbrella'];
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
      <div class="date-line">通用主游戏金币 · 小鱼干可作团子零食</div>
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
function updateLiveTripCountdown(showRush = null, hasPendingReunion = null) {
  const card = $('trip-status-card');
  if (!card) return;
  if (animOverride === 'departing' || animOverride === 'wave' || animOverride === 'returning') {
    card.style.display = 'none';
    return;
  }
  const pendingReunion = hasPendingReunion === null ? Boolean(state.reunion && !state.reunion.claimed) : hasPendingReunion;
  const cd = !pendingReunion ? getTripCountdown(state, getLiveNow()) : null;
  if (!cd) {
    card.style.display = 'none';
    return;
  }
  const rushVisible = showRush === null ? ($('btn-trip-rush')?.style.display !== 'none') : showRush;
  card.style.display = 'block';
  card.classList.toggle('no-rush', !rushVisible);
  $('trip-status-head').textContent = cd.headline;
  $('trip-status-pct').textContent = `${cd.progressPct}%`;
  $('trip-status-eta').textContent = cd.etaLabel;
  $('trip-status-fill').style.width = `${cd.progressPct}%`;
  const markEl = $('trip-status-mark');
  if (markEl) {
    markEl.style.left = `${cd.postcardMarkPct}%`;
    markEl.classList.toggle('sent', cd.cardSent);
  }
  $('trip-status-sub').textContent = cd.subline;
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
  // 若刚刚完成持续顺毛摩擦，跳过紧随其后的合成 click 避免打断踩奶/翻肚皮
  if (Date.now() - lastRubHandledAt < 260) return;
  const actor = $('tuanzi-actor');
  const view = getDerivedView(state);
  if (animOverride === 'departing' || animOverride === 'returning' || animOverride === 'wave') return;
  if (state.status === 'away') {
    sound.paperTurn();
    showCatRibbon('坐垫纸条：团子正在路上，晚些寄明信片回来。');
    return;
  }

  const rect = actor.getBoundingClientRect();
  const phoneRect = phoneEl.getBoundingClientRect();
  const relX = ev && rect.width > 0 ? Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)) : 0.45;
  const relY = ev && rect.height > 0 ? Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)) : 0.38;
  const zone = classifyPetZone(relX, relY, currentCatPose);

  const nowTs = Date.now();
  const burstX = rect.left - phoneRect.left + rect.width * 0.5;
  const burstY = rect.top - phoneRect.top + rect.height * 0.36;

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
    // 丰富的阶梯式摸猫反馈：打盹轻点歪头看你 -> 眯眼蹭手 -> 双爪踩奶 -> 翻肚皮卖萌！
    if (petComboCount === 1 && (prevPose === 'nap' || prevPose === 'loaf' || prevPose === 'yawn')) {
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
  if (activeScene?.actorClass === 'in-evolved') {
    return { startLeft: 51, startBottom: 186, doorLeft: 75, doorBottom: 204 };
  }
  if (activeScene?.actorClass === 'scene-veranda') {
    return { startLeft: 55, startBottom: 188, doorLeft: 76, doorBottom: 202 };
  }
  return { startLeft: 58, startBottom: 158, doorLeft: 75, doorBottom: 188 };
}

/** 丝滑 60fps 多帧出门动画：坐垫原地保留 -> 3 帧小碎步带脚下烟尘走向木门 -> 门口回头挥爪告别 -> 融入门外暖光 */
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
  const walkDurMs = 1950;
  const startAt = performance.now();
  let lastDustStep = -1;

  const tickWalk = (nowTs) => {
    if (walkMotionToken !== myToken) return;
    const rawT = Math.min(1, (nowTs - startAt) / walkDurMs);
    // 前段柔和加速起步、临近木门轻盈收步
    const ease = rawT < 0.5 ? 2 * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 2) / 2;
    const xPct = coords.startLeft + (coords.doorLeft - coords.startLeft) * ease;
    const baseBottom = coords.startBottom + (coords.doorBottom - coords.startBottom) * ease;
    const steps = rawT * 5.2;
    const strideWave = Math.abs(Math.sin(steps * Math.PI));
    const bounceY = strideWave * 7.5;
    const leanDeg = Math.sin(steps * Math.PI * 2) * 2.1;
    const scale = 1.0 - 0.13 * ease;

    actor.style.left = `${xPct.toFixed(2)}%`;
    actor.style.bottom = `${(baseBottom + bounceY).toFixed(1)}px`;
    actor.style.transform = `translateX(-50%) rotate(${leanDeg.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
    actor.style.opacity = '1';
    if (shadow) {
      const shScale = 1.0 - strideWave * 0.16;
      shadow.style.transform = `translateX(-50%) translateY(${bounceY.toFixed(1)}px) scale(${shScale.toFixed(2)})`;
    }

    const stepBeat = Math.floor(steps);
    if (stepBeat > lastDustStep && rawT > 0.08 && rawT < 0.94) {
      lastDustStep = stepBeat;
      const phoneRect = phoneEl.getBoundingClientRect();
      const dustX = (xPct / 100) * phoneRect.width - 26;
      const dustY = phoneRect.height - baseBottom - 8;
      atmosphere.spawnStepDust(dustX, dustY, 1);
    }

    if (rawT < 1) {
      walkMotionRaf = requestAnimationFrame(tickWalk);
      return;
    }

    // 走到木门边：停步回头挥爪告别！（先清除 walk transform 避免样式残留，保持清晰可见）
    walkMotionRaf = 0;
    animOverride = 'wave';
    renderNook();
    actor.classList.remove('is-walking');
    actor.style.transition = '';
    actor.style.left = `${coords.doorLeft}%`;
    actor.style.bottom = `${coords.doorBottom}px`;
    actor.style.transform = '';
    actor.style.opacity = '1';
    sound.petCat();
    const phoneRect = phoneEl.getBoundingClientRect();
    atmosphere.spawnBurst((coords.doorLeft / 100) * phoneRect.width + 18, phoneRect.height - coords.doorBottom - 96, 'reunion');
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
        animTimer = 0;
        animOverride = null;
        renderAll();
      }, 360);
    }, 1150);
  };
  walkMotionRaf = requestAnimationFrame(tickWalk);
}

/** 丝滑 60fps 多帧回家动画：从右侧木门背着贝壳挂饰小跑进屋 -> 轻跳回绿花坐垫 -> 招手欢呼 -> 眯眼蹭手 */
function playReturnAnimation() {
  setScreen('nook');
  clearTimeout(animTimer);
  stopCatWalkMotion();
  const myToken = ++walkMotionToken;
  const activeScene = getDerivedView(state).activeScene;
  const coords = getSceneWalkCoords(activeScene);

  animOverride = 'returning';
  renderNook();
  sound.celebrate();
  showCatRibbon('团子背着装满贝壳挂饰的布包小跑回来啦！', 3200);

  const actor = $('tuanzi-actor');
  const shadow = $('tuanzi-ground-shadow');
  const walkDurMs = 1750;
  const startAt = performance.now();
  const enterLeft = coords.doorLeft + 10;
  const enterBottom = coords.doorBottom + 4;
  let lastDustStep = -1;

  const tickReturn = (nowTs) => {
    if (walkMotionToken !== myToken) return;
    const rawT = Math.min(1, (nowTs - startAt) / walkDurMs);
    const ease = 1 - Math.pow(1 - rawT, 2.2);
    const xPct = enterLeft + (coords.startLeft - enterLeft) * ease;
    const baseBottom = enterBottom + (coords.startBottom - enterBottom) * ease;
    const steps = rawT * 4.8;
    const strideWave = Math.abs(Math.sin(steps * Math.PI));
    const bounceY = strideWave * 8.5;
    const leanDeg = -Math.sin(steps * Math.PI * 2) * 2.2;
    const scale = 0.84 + 0.16 * ease;
    const alpha = Math.min(1, rawT * 4.5);

    actor.style.left = `${xPct.toFixed(2)}%`;
    actor.style.bottom = `${(baseBottom + bounceY).toFixed(1)}px`;
    actor.style.transform = `translateX(-50%) rotate(${leanDeg.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
    actor.style.opacity = alpha.toFixed(2);
    if (shadow) {
      const shScale = 1.0 - strideWave * 0.16;
      shadow.style.transform = `translateX(-50%) translateY(${bounceY.toFixed(1)}px) scale(${shScale.toFixed(2)})`;
    }

    const stepBeat = Math.floor(steps);
    if (stepBeat > lastDustStep && rawT > 0.10 && rawT < 0.90) {
      lastDustStep = stepBeat;
      const phoneRect = phoneEl.getBoundingClientRect();
      const dustX = (xPct / 100) * phoneRect.width + 24;
      const dustY = phoneRect.height - baseBottom - 8;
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
    const phoneRect = phoneEl.getBoundingClientRect();
    atmosphere.spawnBurst((coords.startLeft / 100) * phoneRect.width, phoneRect.height - coords.startBottom - 90, 'reunion');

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

// 绑定主场景点击 + 持续顺毛抚摸交互（滑一滑直接触发两帧踩奶 -> 翻肚皮！）
$('tuanzi-actor').addEventListener('click', triggerPetCat);
$('tuanzi-actor').addEventListener('pointerdown', (ev) => {
  if (state.status !== 'home' || animOverride === 'departing' || animOverride === 'returning') return;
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
  const phoneRect = phoneEl.getBoundingClientRect();
  if (!catRubSession.rubTriggered) {
    catRubSession.rubTriggered = true;
    setCatReaction('knead', 4600);
    sound.purr();
    sound.haptic(12);
    showCatRibbon(KNEAD_WHISPERS[kneadIndex++ % KNEAD_WHISPERS.length], 4000);
  }
  const nowTs = Date.now();
  if (nowTs - catRubSession.lastSparkAt > 240) {
    catRubSession.lastSparkAt = nowTs;
    atmosphere.spawnBurst(ev.clientX - phoneRect.left, ev.clientY - phoneRect.top, 'pet');
  }
  if (!catRubSession.bellyTriggered && catRubSession.travel > 135 && nowTs - catRubSession.startedAt > 900) {
    catRubSession.bellyTriggered = true;
    setCatReaction('belly', 4800);
    sound.purr();
    sound.haptic([12, 30, 14]);
    atmosphere.spawnBurst(ev.clientX - phoneRect.left, ev.clientY - phoneRect.top, 'reunion');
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

$('btn-play-wand')?.addEventListener('click', () => {
  const res = playWithWand(state);
  if (!res.ok) return showToast(res.reason);
  const actor = $('tuanzi-actor');
  setCatReaction('play', 4000);
  sound.bellPlay();
  sound.haptic([10, 30, 10]);
  const rect = actor.getBoundingClientRect();
  const phoneRect = phoneEl.getBoundingClientRect();
  atmosphere.spawnBurst(rect.left - phoneRect.left + rect.width * 0.45, rect.top - phoneRect.top + rect.height * 0.22, 'reunion');
  showCatRibbon(WAND_WHISPERS[wandIndex++ % WAND_WHISPERS.length], 3600);
  commit(res.state);
  if (res.bonusFish > 0) {
    sound.fishChime();
    showToast('团子玩嗨啦！从坐垫边扑出 +1 条藏着的小鱼干零食！', 3600);
  }
});

$('btn-feed-snack').addEventListener('click', () => {
  const res = feedSnack(state);
  if (!res.ok) return showToast(res.reason);
  const actor = $('tuanzi-actor');
  setCatReaction('eat', 3600);
  actor.classList.remove('petting');
  void actor.offsetWidth;
  actor.classList.add('petting');
  sound.crunch();
  sound.haptic(14);
  const rect = actor.getBoundingClientRect();
  const phoneRect = phoneEl.getBoundingClientRect();
  atmosphere.spawnBurst(rect.left - phoneRect.left + rect.width * 0.5, rect.top - phoneRect.top + rect.height * 0.35, 'fish');
  showCatRibbon('咔哧咔哧……抱着香酥小鱼干大口啃最幸福啦！', 3500);
  commit(res.state);
});

$('hotspot-windchime').addEventListener('click', () => {
  if (decorMode) return;
  const view = getDerivedView(state);
  const sid = view.activeSceneId;
  const hasPlaced = sid === 'autumn-day' && state.equippedDecor?.window === 'win-windchime';
  const hasBuiltIn = ['winter-snow', 'spring-sakura', 'summer-firefly', 'sunset-veranda'].includes(sid);
  if (!hasBuiltIn && !hasPlaced) return;
  sound.windchime();
  atmosphere.spawnBurst(sid === 'sunset-veranda' ? 278 : 154, sid === 'sunset-veranda' ? 190 : 240, 'chime');
  showToast(sid === 'summer-firefly' ? '叮铃——玻璃风铃在夏夜微风里清脆轻响' : '叮当——海湾贝壳风铃在微风里轻轻摇晃');
});

$('hotspot-musicbox').addEventListener('click', () => {
  if (decorMode) return;
  const sid = getDerivedView(state).activeSceneId;
  const hasBox = (sid === 'autumn-day' && state.equippedDecor?.shelf1R === 's1r-musicbox') || sid === 'rainy-alley';
  if (!hasBox) return;
  sound.musicBox();
  atmosphere.spawnBurst(328, 232, 'reunion');
  showToast('叮叮咚咚……黄铜木八音盒奏起一小段摇篮曲');
});

// 实景装扮入口与抽屉事件
$('btn-open-decor').addEventListener('click', () => {
  const cur = getDerivedView(state).activeScene;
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

$('hotspot-apang').addEventListener('click', () => {
  if (!getDerivedView(state).activeScene.hasApang) return;
  sound.petCat();
  atmosphere.spawnBurst(316, 750, 'pet');
  showToast('大橘阿胖在角落蒲团上翻了个身，呼噜呼噜睡得正香');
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
  const rect = phoneEl.getBoundingClientRect();
  const pt = e.touches ? e.touches[0] : e;
  const x = pt.clientX - rect.left;
  const y = pt.clientY - rect.top;
  atmosphere.wipeAt(x, y);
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
  if (!state.pack.food) return showToast('请先往左边的口粮袋放一份吃的');
  const liveNow = getLiveNow();
  if (!hasUrlDemo && liveNow > state.now) {
    state = advanceRealClock(state, liveNow).state;
  }
  const res = sendOffNow(state);
  if (res.departed) {
    state = res.state;
    saveState(state);
    playDepartureAnimation();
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
    shelf1L: 's1l-jellyfish',
    shelf1R: 's1r-musicbox',
    shelf2L: 's2l-vase',
    shelf2R: 's2r-sailboat',
    shelf3: 's3-map',
    outfit: 'outfit-postman',
  };
  saveState(state);
  sound.celebrate();
  enterDecorMode('desk');
  showToast('已解锁全部 18 件原地融合摆件与团子穿搭，自由混搭吧！');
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
  state.ownedDecor = Object.keys(DECOR_ITEMS);
  state.equippedDecor = {
    desk: 'lamp-mushroom',
    window: 'win-windchime',
    shelf1L: 's1l-jellyfish',
    shelf1R: 's1r-musicbox',
    shelf2L: 's2l-vase',
    shelf2R: 's2r-sailboat',
    shelf3: 's3-map',
    outfit: 'outfit-postman',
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
  selectedDecorSlot = initTab === 'scene' ? null : 'desk';
  decorTab = ['scene', 'desk', 'shelf', 'window', 'outfit'].includes(initTab) ? initTab : 'desk';
} else if (['bag', 'gacha', 'shop', 'mailbox', 'scrapbook', 'reunion'].includes(initScreen)) {
  activeScreen = initScreen;
  $('screen-nook').classList.toggle('hidden', true);
  $('screen-bag').classList.toggle('hidden', initScreen !== 'bag');
  $('screen-gacha').classList.toggle('hidden', initScreen !== 'gacha');
  $('screen-book').classList.toggle('hidden', !['shop', 'mailbox', 'scrapbook', 'reunion'].includes(initScreen));
}

preloadCatInteractionSprites();
renderAll();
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
