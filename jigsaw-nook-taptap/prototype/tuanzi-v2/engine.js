// 「团子去旅行 2.0」纯函数确定性离线世界演进引擎（浏览器 & Node.js 通用）
import {
  AD_PLACEMENTS, CHINA_POSTCARD_IDS, CHINA_REGIONS, CHINA_REGION_MILESTONES, DAY, DECOR_ITEMS, DECOR_SLOT_MAP, FOOD_ITEM_IDS, GACHA_CONFIG, HOUR, ITEMS, NPCS, PERSONALITIES,
  POSTCARD_POOL, ROOM_SCENE_MAP, SOUVENIRS, SYNERGIES, TOOL_ITEM_IDS, WALL_FRAME_SLOT_IDS, WISH_ITEM_IDS, getCalendarInfo, matchSynergy,
} from './catalog.js';

export const STARTER_DECOR_IDS = [
  'win-teru',
  'sill-sprout',
  's1l-teapot',
  's2l-vase',
  'rug-tapestry',
  'cushion-floral',
  'bench-teatray',
  'door-mailbag',
  'outfit-default',
];

export const DEFAULT_EQUIPPED_DECOR = {
  desk: null,
  window: 'win-teru',
  sillPlant: 'sill-sprout',
  leftFloor: null,
  shelf1L: 's1l-teapot',
  shelf1R: null,
  shelf2L: 's2l-vase',
  shelf2R: null,
  shelf3: null,
  shelf4L: null,
  shelf4R: null,
  centerRug: 'rug-tapestry',
  cushion: 'cushion-floral',
  benchL: 'bench-teatray',
  benchR: null,
  catCorner: null,
  doorWall: 'door-mailbag',
  outfit: 'outfit-default',
};

export const DEFAULT_WALL_POSTCARDS = {
  wallFrame1: 'grandma-shop',
  wallFrame2: null,
  wallFrame3: null,
};

/** 判定某件家具/摆件是否允许摆入指定槽位（支持书架 6 格、长凳 2 格、窗边地置等跨位自由混搭！） */
export function isDecorAllowedInSlot(slotId, decorId) {
  const slot = DECOR_SLOT_MAP[slotId];
  const item = DECOR_ITEMS[decorId];
  if (!slot || !item) return false;
  if (item.slot === slotId) return true;
  if (slot.category && item.category && slot.category === item.category) return true;
  // 跨区柔性混搭：窗边地置允许放藤篮、金鱼缸、阿胖蒲团；青瓷茶壶可放窗台/书架/长凳
  if (slotId === 'leftFloor' && ['bench-basket', 'bench-fishbowl', 'corner-apang'].includes(decorId)) return true;
  if ((slotId === 'benchL' || slotId === 'benchR') && ['sill-tea', 'bench-basket', 'bench-fishbowl', 's1l-teapot', 's1r-musicbox'].includes(decorId)) return true;
  if (slot.category === 'shelf' && decorId === 'sill-tea') return true;
  return false;
}

/** 平滑升级旧存档到 2 屏全景宽房（自动补齐新增初始家具与明信片展示墙，不覆盖玩家已摆设内容） */
export function normalizeWideRoomState(prevState) {
  if (!prevState || typeof prevState !== 'object') return prevState;
  let changed = false;
  const state = structuredClone(prevState);

  if (!Array.isArray(state.ownedDecor)) {
    state.ownedDecor = [...STARTER_DECOR_IDS];
    changed = true;
  } else {
    for (const sid of STARTER_DECOR_IDS) {
      if (!state.ownedDecor.includes(sid)) {
        state.ownedDecor.push(sid);
        changed = true;
      }
    }
    if (state.apangHouseguest && !state.ownedDecor.includes('corner-apang')) {
      state.ownedDecor.push('corner-apang');
      changed = true;
    }
  }

  if (!state.equippedDecor || typeof state.equippedDecor !== 'object') {
    state.equippedDecor = { ...DEFAULT_EQUIPPED_DECOR };
    changed = true;
  } else {
    // 仅当新槽位键完全不存在（undefined，非用户主动清空的 null）时补默认值
    for (const [k, defVal] of Object.entries(DEFAULT_EQUIPPED_DECOR)) {
      if (!(k in state.equippedDecor)) {
        state.equippedDecor[k] = defVal;
        changed = true;
      }
    }
    if (state.apangHouseguest && !state.equippedDecor.catCorner) {
      state.equippedDecor.catCorner = 'corner-apang';
      changed = true;
    }
  }

  if (!state.wallPostcards || typeof state.wallPostcards !== 'object') {
    const devChina = (state.postcards || []).filter(c => c.developed && POSTCARD_POOL[c.templateId]?.isChina);
    state.wallPostcards = {
      wallFrame1: devChina[0]?.templateId || 'grandma-shop',
      wallFrame2: devChina[1]?.templateId || null,
      wallFrame3: devChina[2]?.templateId || null,
    };
    changed = true;
  } else {
    for (const fid of WALL_FRAME_SLOT_IDS) {
      if (!(fid in state.wallPostcards)) {
        state.wallPostcards[fid] = DEFAULT_WALL_POSTCARDS[fid] || null;
        changed = true;
      }
    }
  }

  return changed ? state : prevState;
}

/** 确定性伪随机生成器 (mulberry32) */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 初始起点：设定在一个温暖的初秋午后（10月18日 15:20），用于确定性测试与演示；正式游戏会传入服务器实时 serverNow */
export const DEFAULT_START_TS = Date.parse('2026-10-18T15:20:00+08:00');

/** 北京时间自然日（YYYY-MM-DD），与主游戏保持统一 */
export function beijingDayKey(ts) {
  return new Date((Number(ts) || DEFAULT_START_TS) + 8 * HOUR).toISOString().slice(0, 10);
}

export function createInitialState(startTs = DEFAULT_START_TS) {
  const initCal = getCalendarInfo(startTs);
  return {
    version: 4,
    startedAt: startTs,
    now: startTs,
    lastActiveAt: startTs,
    lastSimAt: startTs,
    coins: 180, // 与《拼图小窝》主游戏统一使用金币（完成一局 48 片拼图约得 72 金币）
    tickets: 3, // 奶奶摇奖匣「旅途副券」（初始赠 3 张，旅行归来/明信片显影/重逢都会送）
    gachaPity: 2, // 初始距首次保底暖金仅 3 抽，新手用自带 3 张免费副券必得 1 件珍品摆件/穿搭！
    gachaTotal: 0,
    ownedDecor: [...STARTER_DECOR_IDS],
    equippedDecor: { ...DEFAULT_EQUIPPED_DECOR },
    wallPostcards: { ...DEFAULT_WALL_POSTCARDS },
    status: 'home', // 'home' | 'away'
    pack: { food: null, tool: null, wish: null },
    pantry: ['onigiri', null, null], // 玄关备品篮（最多 3 份，离线多日自动续行）
    treatDish: 'fish', // 窗台招待碟（摆上小鱼干零食，最吸引大橘阿胖来串门）
    trip: null,
    trips: 0,
    inventory: {
      fish: 3, // 小鱼干现在是团子的专属零食，可投喂、装包或摆招待碟
      onigiri: 2,
      bento: 1,
      osmanthus: 1,
      camera: 1,
      umbrella: 1,
      'token-apang': 1,
      'wish-grandma': 1,
    },
    sill: { lastClaimedAt: startTs - 6 * HOUR }, // 初始窗台正好晒好 2 条香酥小鱼干零食可收
    plantGrowth: 6, // 0..100（6=双叶小苗，45=抽枝，75=含苞，90+=垂蔓开冬花）
    dustLevel: 0, // 0..1（离家 >= 7 天浮起温暖阳光金尘，可手势拂去）
    winterScarfUnlocked: false,
    apangHouseguest: false,
    traits: { water: 1, street: 1, wild: 1, town: 2 },
    bonds: {
      apang: { xp: 0, level: 0, repliedIds: [] },
      grandpa: { xp: 15, level: 1, repliedIds: [] },
      gugu: { xp: 15, level: 1, repliedIds: [] },
      manman: { xp: 0, level: 0, repliedIds: [] },
    },
    postcards: [
      {
        uid: 'pc-init-cn-hz',
        templateId: 'cn-hangzhou',
        arrivedAt: startTs - 1 * HOUR,
        seasonLabel: initCal.seasonLabel,
        cnDate: initCal.cnDate,
        read: false,
        developed: false,
      },
      {
        uid: 'pc-init-1',
        templateId: 'grandma-shop',
        arrivedAt: startTs - 3 * HOUR,
        seasonLabel: initCal.seasonLabel,
        cnDate: initCal.cnDate,
        read: true,
        developed: true,
      },
    ],
    letters: [],
    souvenirs: [], // { id, obtainedAt, tripNo, seasonLabel, placed: true }
    memories: [
      {
        id: 'mem-start',
        at: startTs,
        cnDate: initCal.cnDate,
        title: '团子搬进奶奶小店',
        summary: `${initCal.seasonLabel}的${initCal.period}，小禾把绿花坐垫铺在窗下，团子蜷成一团睡着了。`,
      },
    ],
    reunion: null, // { awayDays, pages: [...], giftId, seen: false, claimed: false }
    logs: [`${initCal.cnDate} ${initCal.seasonLabel}${initCal.period} · 团子搬进了奶奶的小店。`],
    weatherOverride: null, // null = 随真实公历自动，或 'snow' | 'rain' | 'autumn' | 'sakura' | 'firefly'
    sceneOverride: null, // null = 随公历与气候自动切换，或 6 套 ROOM_SCENES id 之一
    nextGuaranteedCardId: null, // 激励广告「顺风定向签」锁定的下一趟中国目的地
    unlockedMainGallery: ['grandma-shop'], // 24 片显影后已同步解锁到主游戏大厅高片数图集的明信片 ID
    cleared48Postcards: [], // 已在团子独立拼图台完成 48 片进阶挑战的明信片 ID
    claimedRegionMilestones: [], // 已领取的华夏六大区域/全集阶段里程碑 key
    onboardingDismissed: false, // 玩家是否已手动收起新手轻气泡引导
    onboardingSteps: {}, // 轻量记录新手步骤完成标记（如窗台收鱼干）
    adClaims: { dayKey: beijingDayKey(startTs), counts: {} }, // 各激励视频点位每日已领次数（北京时间）
  };
}

function addBondXp(state, npcId, delta) {
  const b = state.bonds[npcId];
  if (!b) return false;
  const oldLv = b.level;
  b.xp = Math.min(100, b.xp + delta);
  // 四阶羁绊阈值：10 -> Lv1, 35 -> Lv2, 65 -> Lv3, 90 -> Lv4
  const nextLv = b.xp >= 90 ? 4 : b.xp >= 65 ? 3 : b.xp >= 35 ? 2 : b.xp >= 10 ? 1 : 0;
  b.level = Math.max(oldLv, nextLv);
  if (npcId === 'apang' && b.level >= 3) {
    state.apangHouseguest = true;
    unlockDecor(state, 'corner-apang', true);
  }
  return b.level > oldLv;
}

function ensurePostcard(state, templateId, at, { allowFallback = true } = {}) {
  const tpl = POSTCARD_POOL[templateId];
  if (!tpl) return null;
  const cal = getCalendarInfo(at);
  const existing = state.postcards.find(c => c.templateId === templateId);
  if (existing) {
    if (!allowFallback) return null;
    const unseenChina = CHINA_POSTCARD_IDS.find(id => !state.postcards.some(c => c.templateId === id));
    const unseen = unseenChina || Object.keys(POSTCARD_POOL).find(id => !state.postcards.some(c => c.templateId === id));
    if (unseen) return ensurePostcard(state, unseen, at, { allowFallback: false });
    return null;
  }
  const card = {
    uid: `pc-${templateId}-${Math.floor(at / 60000)}`,
    templateId,
    arrivedAt: at,
    seasonLabel: cal.seasonLabel,
    cnDate: cal.cnDate,
    read: false,
    developed: false,
  };
  state.postcards.unshift(card);
  return card;
}

function ensureLetter(state, npcId, at) {
  const npc = NPCS[npcId];
  if (!npc) return null;
  const nextTpl = npc.letters.find(l => !state.letters.some(x => x.npcId === npcId && x.step === l.step));
  if (!nextTpl) return null;
  const cal = getCalendarInfo(at);
  const letter = {
    uid: `lt-${npcId}-${nextTpl.step}`,
    npcId,
    step: nextTpl.step,
    arrivedAt: at,
    cnDate: cal.cnDate,
    read: false,
    chosenReplyId: null,
  };
  state.letters.unshift(letter);
  return letter;
}

function unlockDecor(state, decorId, autoEquipIfEmpty = false) {
  if (!DECOR_ITEMS[decorId]) return false;
  if (!Array.isArray(state.ownedDecor)) state.ownedDecor = [...STARTER_DECOR_IDS];
  const newly = !state.ownedDecor.includes(decorId);
  if (newly) state.ownedDecor.push(decorId);
  const item = DECOR_ITEMS[decorId];
  if (autoEquipIfEmpty && state.equippedDecor && !state.equippedDecor[item.slot]) {
    state.equippedDecor[item.slot] = decorId;
  }
  return newly;
}

function ensureSouvenir(state, souvenirId, at, tripNo) {
  if (!SOUVENIRS[souvenirId]) return null;
  // 旅途风物自动同步解锁对应的原地融合小窝摆件
  const linked = Object.values(DECOR_ITEMS).find(d => d.souvenirLink === souvenirId);
  if (linked) unlockDecor(state, linked.id, true);
  if (souvenirId === 'red-scarf') unlockDecor(state, 'outfit-redscarf', false);
  if (state.souvenirs.some(s => s.id === souvenirId)) return null;
  const cal = getCalendarInfo(at);
  const entry = {
    id: souvenirId,
    obtainedAt: at,
    placedAt: at,
    tripNo,
    seasonLabel: cal.seasonLabel,
    placed: true,
  };
  state.souvenirs.push(entry);
  return entry;
}

function getSeasonalLeadCities(cal) {
  return cal.season === 'winter'
    ? ['cn-beijing', 'cn-harbin', 'cn-changbaishan', 'cn-xuexiang', 'cn-wusong', 'cn-mohe', 'cn-shenyang']
    : cal.season === 'spring'
      ? ['cn-hangzhou', 'cn-suzhou', 'cn-yangzhou', 'cn-luoyang', 'cn-linzhi', 'cn-wuhan']
      : cal.season === 'summer'
        ? ['cn-dali', 'cn-qinghai', 'cn-chaka', 'cn-sailimu', 'cn-hulunbuir', 'cn-sanya', 'cn-qingdao']
        : ['cn-nanjing', 'cn-wuyuan', 'cn-greatwall', 'cn-jiuzhaigou', 'cn-kanas', 'cn-huangshan'];
}

function getItemSteeredCandidates(pack, cal) {
  const food = pack?.food ? ITEMS[pack.food] : null;
  const tool = pack?.tool ? ITEMS[pack.tool] : null;
  const wish = pack?.wish ? ITEMS[pack.wish] : null;
  const seasonalLead = getSeasonalLeadCities(cal);

  const preferred = [];
  if (wish?.preferredCities) preferred.push(...wish.preferredCities);
  if (food?.preferredCities) preferred.push(...food.preferredCities);
  if (tool?.preferredCities) preferred.push(...tool.preferredCities);

  const byLegacyAffinity = CHINA_POSTCARD_IDS.filter(id => {
    const af = POSTCARD_POOL[id]?.foodAffinity;
    return af && ((food && af === food.id) || (tool && af === tool.id));
  });

  const biasedRegions = [...new Set([wish?.regionBias, food?.regionBias, tool?.regionBias].filter(Boolean))];
  const byRegion = biasedRegions.length
    ? CHINA_POSTCARD_IDS.filter(id => biasedRegions.includes(POSTCARD_POOL[id]?.chinaRegion))
    : [];

  const directPool = [...new Set([...preferred, ...byLegacyAffinity])].filter(id => POSTCARD_POOL[id]);
  const regionPool = [...new Set([...byRegion])].filter(id => POSTCARD_POOL[id]);
  return { food, tool, wish, seasonalLead, directPool, regionPool, biasedRegions };
}

function planTrip(state, at, pack, source = 'manual') {
  const r = seeded((at & 0xffffffff) ^ ((state.trips + 1) * 2654435761));
  const isEmptyBag = !pack?.food;
  const cal = getCalendarInfo(at);
  const { food, tool, wish, seasonalLead, directPool, regionPool } = getItemSteeredCandidates(pack, cal);
  const syn = isEmptyBag ? null : matchSynergy(pack);
  const hours = isEmptyBag
    ? (6 + 4 * r())
    : (food.hours[0] + (food.hours[1] - food.hours[0]) * r());
  const returnAt = Math.round(at + hours * HOUR);
  const ownedSet = new Set((state.postcards || []).map(c => c.templateId));

  let cardId = null;
  // 1. 顺风定向签：下趟必达许愿城市
  if (state.nextGuaranteedCardId && POSTCARD_POOL[state.nextGuaranteedCardId]) {
    cardId = state.nextGuaranteedCardId;
    state.nextGuaranteedCardId = null;
  }
  // 2. 隐藏默契组合 / 心愿定向（未集过直飞目标城，若已集过则智能改飞同片区未集新城市）
  if (!cardId && syn?.cardId && POSTCARD_POOL[syn.cardId]) {
    if (!ownedSet.has(syn.cardId)) {
      cardId = syn.cardId;
    } else {
      const synReg = POSTCARD_POOL[syn.cardId]?.chinaRegion;
      const altWish = (wish?.preferredCities || []).filter(id => !ownedSet.has(id) && POSTCARD_POOL[id]);
      const altReg = synReg
        ? CHINA_POSTCARD_IDS.filter(id => POSTCARD_POOL[id]?.chinaRegion === synReg && !ownedSet.has(id))
        : [];
      const altPool = altWish.length ? altWish : altReg;
      cardId = altPool.length ? altPool[Math.floor(r() * Math.min(4, altPool.length))] : syn.cardId;
    }
  }
  // 3. 口粮 / 器物 / 心愿片区定向 + 节气偏好（优先从未收集城市挑选，空包则附近/当季随机漫游）
  if (!cardId) {
    const tiers = isEmptyBag
      ? [
          directPool.filter(id => !ownedSet.has(id)),
          regionPool.filter(id => !ownedSet.has(id)),
          seasonalLead.filter(id => !ownedSet.has(id)),
          CHINA_POSTCARD_IDS.filter(id => !ownedSet.has(id)),
          directPool.length ? directPool : seasonalLead,
          CHINA_POSTCARD_IDS,
        ]
      : [
          directPool.filter(id => !ownedSet.has(id)),
          regionPool.filter(id => !ownedSet.has(id)),
          seasonalLead.filter(id => !ownedSet.has(id)),
          CHINA_POSTCARD_IDS.filter(id => !ownedSet.has(id)),
          directPool,
          regionPool,
          CHINA_POSTCARD_IDS,
        ];
    const pickedTier = tiers.find(t => t.length > 0) || CHINA_POSTCARD_IDS;
    const pickSpan = Math.min(4, pickedTier.length);
    cardId = pickedTier[Math.floor(r() * pickSpan)];
  }
  const tpl = POSTCARD_POOL[cardId];
  const souvenirOrder = ['windchime', 'sailboat', 'jellyfish'];
  // 空包溜达仅在近处闲逛，不带回稀有书架风物；备齐口粮远行才会带回风物摆件
  const nextSouvenir = isEmptyBag
    ? null
    : (souvenirOrder.find(id => !state.souvenirs.some(s => s.id === id)) || null);

  return {
    id: `trip-${state.trips + 1}-${Math.floor(at / 60000)}`,
    source,
    isEmptyBag,
    food: food?.id || null,
    tool: tool?.id || null,
    wish: wish?.id || null,
    synergyId: syn?.id || null,
    departedAt: at,
    postcardAt: Math.round(at + hours * HOUR * 0.52),
    returnAt,
    cardId,
    cardSent: false,
    npcId: syn?.npcId || wish?.npcId || tpl.npcId,
    souvenirId: nextSouvenir,
    returned: false,
  };
}

function settleTripAt(state, now, events) {
  const trip = state.trip;
  if (!trip || state.status !== 'away') return;

  if (!trip.cardSent && now >= trip.postcardAt) {
    trip.cardSent = true;
    const card = ensurePostcard(state, trip.cardId, trip.postcardAt);
    if (card) {
      const tpl = POSTCARD_POOL[card.templateId];
      events.push(`寄回了明信片《${tpl.title}》`);
    }
  }

  if (now >= trip.returnAt) {
    trip.returned = true;
    state.status = 'home';
    const tpl = POSTCARD_POOL[trip.cardId];
    if (tpl) state.traits[tpl.region] = (state.traits[tpl.region] || 0) + (trip.isEmptyBag ? 1 : 3);
    if (trip.npcId) {
      const leveled = addBondXp(state, trip.npcId, trip.isEmptyBag ? 12 : 25);
      if (leveled) events.push(`与${NPCS[trip.npcId].name}的关系更近了一步`);
    }
    if (trip.souvenirId) {
      const sv = ensureSouvenir(state, trip.souvenirId, trip.returnAt, state.trips);
      if (sv) events.push(`带回了风物「${SOUVENIRS[sv.id].name}」并摆上木架`);
    }
    // 每次旅行归来获赠 1 张免费旅途副券
    state.tickets = (state.tickets || 0) + 1;
    // 归来概率收到对应伙伴来信
    if (trip.npcId) {
      const lt = ensureLetter(state, trip.npcId, trip.returnAt + 20 * 60 * 1000);
      if (lt) events.push(`收到来自${NPCS[lt.npcId].name}的拾光来信`);
    }
    state.trip = null;
  }
}

/**
 * 核心确定性惰性演进：从 state.lastSimAt 推进到 targetNow
 * 不论离开 4 小时、7 天、30 天还是 90 天，单次 O(min(days, 60)) 平滑演进，零惩罚、零信息轰炸！
 */
export function simulateTo(prevState, targetNow) {
  const state = structuredClone(prevState);
  if (targetNow <= state.now) return { state, summary: [] };

  const awayMs = targetNow - state.lastActiveAt;
  const awayDays = awayMs / DAY;
  const startCal = getCalendarInfo(state.lastActiveAt);
  const endCal = getCalendarInfo(targetNow);
  const events = [];

  // 1. 若玩家已装包在家且离开 >= 20 分钟，自动出发第一趟；若空包且备品篮也为空、已出过门且离开 2 小时以上，也会自己出门轻装溜达一圈
  if (state.status === 'home' && state.pack.food && awayMs >= 20 * 60 * 1000) {
    const departAt = state.lastActiveAt + 18 * 60 * 1000;
    const bagCopy = { ...state.pack };
    state.pack = { food: null, tool: null, wish: null };
    state.trips += 1;
    state.trip = planTrip(state, departAt, bagCopy, 'bag');
    state.status = 'away';
    events.push(`背着「${ITEMS[bagCopy.food].name}」悄悄出发了`);
  } else if (state.status === 'home' && !state.pack.food && !state.pantry.some(Boolean) && state.trips > 0 && awayMs >= 2 * HOUR && awayDays < 1) {
    const departAt = state.lastActiveAt + 90 * 60 * 1000;
    const bagCopy = { ...state.pack };
    state.pack = { food: null, tool: null, wish: null };
    state.trips += 1;
    state.trip = planTrip(state, departAt, bagCopy, 'empty');
    state.status = 'away';
    events.push('空着小布包出去附近溜达了一圈');
  }

  // 2. 分步推进（短离按实时，多日按天演进，上限 60 步）
  const spanDays = Math.max(0, Math.floor((targetNow - state.lastSimAt) / DAY));
  const steps = Math.min(60, Math.max(1, spanDays));

  for (let i = 1; i <= steps; i++) {
    const t = i === steps ? targetNow : Math.round(state.lastSimAt + ((targetNow - state.lastSimAt) * i) / steps);

    // 结算在途行程
    settleTripAt(state, t, events);

    // 若在家且离开多日，检查玄关备品篮自动续航
    if (state.status === 'home' && spanDays >= 1) {
      const pantryIdx = state.pantry.findIndex(Boolean);
      if (pantryIdx !== -1 && t < targetNow - 6 * HOUR) {
        const foodId = state.pantry[pantryIdx];
        state.pantry[pantryIdx] = null;
        const ownedTools = TOOL_ITEM_IDS.filter(id => (state.inventory[id] || 0) > 0);
        const autoTool = ownedTools.length ? ownedTools[state.trips % ownedTools.length] : null;
        state.trips += 1;
        state.trip = planTrip(state, t, { food: foodId, tool: autoTool, wish: null }, 'pantry');
        state.status = 'away';
        events.push(`从玄关备品篮叼了「${ITEMS[foodId].name}」自主出发`);
        settleTripAt(state, Math.min(targetNow, t + 48 * HOUR), events);
      }
    }

    // 窗台时光盆栽自然生长（永不枯死，离线也会悄悄抽枝开花）
    if (spanDays >= 1) {
      state.plantGrowth = Math.min(100, state.plantGrowth + (spanDays >= 20 ? 3.2 : 2.8));
    }
  }

  // 3. 中长期离线（>= 3 天）：无粮兜底自主日常 & 邻居串门 & 关系自然升温
  if (awayDays >= 3) {
    // 招待碟吸引访客
    const dishItem = state.treatDish ? ITEMS[state.treatDish] : null;
    const visitorId = dishItem?.treatTarget || 'grandpa';
    addBondXp(state, visitorId, 18);
    if (state.treatDish) {
      events.push(`${NPCS[visitorId].name}闻着窗台的「${dishItem.name}」来串了门`);
      state.treatDish = null;
    }
    ensureLetter(state, visitorId, targetNow - DAY);
    state.traits.street += 2;
    state.traits.water += 2;
  }

  // 4. 久别（>= 7 天）：阳光微尘 + 阿胖升温 + 浓缩重逢手账
  if (awayDays >= 7) {
    const roundedDays = Math.round(awayDays);
    state.dustLevel = awayDays >= 20 ? 1 : 0.65;
    state.plantGrowth = Math.min(100, Math.max(state.plantGrowth, awayDays >= 20 ? 96 : 62));

    // 确保关系演进与核心风物、跨季明信片沉淀（精选压缩，绝不垃圾轰炸）
    addBondXp(state, 'apang', awayDays >= 20 ? 70 : 35);
    addBondXp(state, 'grandpa', awayDays >= 20 ? 35 : 20);
    addBondXp(state, 'gugu', awayDays >= 20 ? 35 : 20);
    addBondXp(state, 'manman', awayDays >= 20 ? 20 : 12);

    if (state.postcards.length < 6) ensurePostcard(state, 'cn-beijing', state.lastActiveAt + 2 * DAY, { allowFallback: false });
    if (state.postcards.length < 6) ensurePostcard(state, 'cn-guilin', state.lastActiveAt + Math.max(3, Math.floor(awayDays * 0.45)) * DAY, { allowFallback: false });
    if (awayDays >= 14 && state.postcards.length < 6) {
      ensurePostcard(state, 'cn-harbin', targetNow - 3 * DAY, { allowFallback: false });
    }
    ensureSouvenir(state, 'windchime', state.lastActiveAt + 4 * DAY, Math.max(2, state.trips));
    if (awayDays >= 14) {
      ensureSouvenir(state, 'sailboat', state.lastActiveAt + 10 * DAY, Math.max(3, state.trips));
      ensureSouvenir(state, 'jellyfish', targetNow - 5 * DAY, Math.max(4, state.trips));
    }
    ensureLetter(state, 'apang', state.lastActiveAt + 5 * DAY);
    if (awayDays >= 15) {
      ensureLetter(state, 'apang', targetNow - 2 * DAY);
      ensureLetter(state, 'gugu', targetNow - DAY);
      state.winterScarfUnlocked = true;
      state.apangHouseguest = true;
      unlockDecor(state, 'corner-apang', true);
      ensureSouvenir(state, 'red-scarf', targetNow - DAY, Math.max(5, state.trips));
      state.inventory['token-manman'] = 1;
    }

    // 生成 4 页浓缩绘本手账《你不在的这些日子》
    const dayMid1 = getCalendarInfo(state.lastActiveAt + Math.round(awayDays * 0.18) * DAY);
    const dayMid2 = getCalendarInfo(state.lastActiveAt + Math.round(awayDays * 0.48) * DAY);
    const dayMid3 = getCalendarInfo(state.lastActiveAt + Math.round(awayDays * 0.82) * DAY);

    const pages = [
      {
        act: '第一幕',
        dateLine: `${dayMid1.cnDate} · 雾湖码头 · 晨雾`,
        photo: './assets/postcards/misty-lake.webp',
        photoCapLeft: '雾湖码头的金光',
        photoCapRight: dayMid1.cnDate,
        prose: `你离开后的头几天，团子背着装好的旧布包去了雾湖码头。清晨湖面起雾的时候，它安静地坐在木栈道尽头，替你看了整场日出，还捡回一串会响的贝壳风铃。`,
        stampPortrait: NPCS.manman.portrait,
        stampTitle: '新风物 · 贝壳风铃已挂上顶层木架',
        stampSub: '摆满半月后，起风时团子总爱抬头拨弄它。',
      },
      {
        act: '第二幕',
        dateLine: `${dayMid2.cnDate} · 旧书巷 · 小雨`,
        photo: './assets/postcards/rainy-bookshop.webp',
        photoCapLeft: '旧书巷的屋檐下',
        photoCapRight: dayMid2.cnDate,
        prose: `备品篮里的饭团吃完了，福爷爷每天路过都留半个温包子。下雨那天在旧书巷，大橘阿胖把半条小鱼干推给我——后来你不在的日子，它常翻窗来小窝陪我打盹。`,
        stampPortrait: NPCS.apang.portrait,
        stampTitle: '新记事 · 与阿胖成了挚友',
        stampSub: '如今它常来小窝角落蒲团蹭午睡，不再怕生了。',
      },
      {
        act: '第三幕',
        dateLine: `${dayMid3.cnDate} · 星空营地 · 晚风`,
        photo: './assets/postcards/starry-camp.webp',
        photoCapLeft: '寒星下的松果营地',
        photoCapRight: dayMid3.cnDate,
        prose: `天气渐渐转凉，窗台的小苗一路爬藤开出了细白小花。咕咕局长怕信箱塞不下，把明信片和来信用红丝带扎成整齐的一捆，轻轻放在门口木凳上等你回来。`,
        stampPortrait: NPCS.gugu.portrait,
        stampTitle: `时光流转 · ${startCal.seasonLabel}悄悄走到了${endCal.seasonLabel}`,
        stampSub: '窗外景致已换季，屋里的玻璃台灯替你一直留着暖光。',
      },
      {
        act: '重逢礼',
        dateLine: `${endCal.cnDate} · 奶奶的小店 · 等你归来`,
        photo: './assets/rooms/day30-reunion-full.webp',
        photoCapLeft: '团子的重逢礼物',
        photoCapRight: endCal.cnDate,
        prose: `离开的这 ${roundedDays} 天里，团子没有一刻孤单，却一直在窗台等你推门。它和福爷爷、阿胖一起为你备好了一份重逢礼——戴上暖绒红围巾，它正跑过来蹭你的手呢。`,
        stampPortrait: NPCS.grandpa.portrait,
        stampTitle: '等你的礼物 · 冬日红绒围巾 & +120 金币',
        stampSub: '小窝已点亮所有收藏与红丝带信捆。',
        isGiftPage: true,
      },
    ];

    state.reunion = {
      id: `reunion-${Math.floor(targetNow / DAY)}`,
      awayDays: roundedDays,
      fromLabel: `${startCal.cnDate}（${startCal.seasonLabel}）`,
      toLabel: `${endCal.cnDate}（${endCal.seasonLabel}）`,
      pages,
      giftCoins: Math.min(180, 60 + Math.floor(awayDays * 2)),
      seen: false,
      claimed: false,
    };

    state.memories.unshift({
      id: `mem-reunion-${roundedDays}-${Math.floor(targetNow / DAY)}`,
      at: targetNow,
      cnDate: endCal.cnDate,
      title: `阔别${roundedDays}日后的重逢`,
      summary: `从${startCal.seasonLabel}走到${endCal.seasonLabel}，窗台藤蔓开了花，阿胖也成了小窝常客。`,
    });
    events.push(`生成《你不在的这 ${roundedDays} 天》四幕重逢手账`);
  }

  // 离家久了团子一定在家等你推门
  if (awayDays >= 5 && state.status === 'away') {
    state.status = 'home';
    state.trip = null;
  }

  state.now = targetNow;
  state.lastSimAt = targetNow;
  state.lastActiveAt = targetNow;

  if (events.length) {
    state.logs = [`[${endCal.cnDate}] ${events.join('；')}`, ...state.logs].slice(0, 16);
  }
  return { state, summary: events };
}

/**
 * 按服务器权威实时时间推进离线/在途世界（只前进不倒退）
 */
export function advanceRealClock(prevState, serverNow) {
  const targetNow = Math.floor(Number(serverNow) || 0);
  if (!Number.isFinite(targetNow) || targetNow <= (prevState?.now || 0)) {
    return { state: prevState, changed: false, returned: false, postcardArrived: false, reunionTriggered: false, summary: [] };
  }
  const wasAway = prevState.status === 'away';
  const prevCardSent = Boolean(prevState.trip?.cardSent);
  const prevPostcards = (prevState.postcards || []).length;
  const hadReunion = Boolean(prevState.reunion && !prevState.reunion.claimed);
  const res = simulateTo(prevState, targetNow);
  const returned = wasAway && res.state.status === 'home';
  const postcardArrived = (res.state.postcards || []).length > prevPostcards || (!prevCardSent && Boolean(res.state.trip?.cardSent));
  const reunionTriggered = !hadReunion && Boolean(res.state.reunion && !res.state.reunion.claimed);
  return {
    state: res.state,
    changed: true,
    returned,
    postcardArrived,
    reunionTriggered,
    summary: res.summary,
  };
}

/** 将毫秒剩余时长格式化为自然中文倒计时 */
export function formatCountdownCn(ms, { includeSeconds = true } = {}) {
  const secTotal = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  if (secTotal <= 0) return '即将到家';
  const hours = Math.floor(secTotal / 3600);
  const mins = Math.floor((secTotal % 3600) / 60);
  const secs = secTotal % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remH = hours % 24;
    return remH > 0 ? `${days} 天 ${remH} 小时` : `${days} 天`;
  }
  if (hours >= 1) {
    return mins > 0
      ? (includeSeconds ? `${hours} 小时 ${String(mins).padStart(2, '0')} 分` : `${hours} 小时 ${mins} 分`)
      : `${hours} 小时整`;
  }
  if (mins >= 1) {
    return includeSeconds ? `${mins} 分 ${String(secs).padStart(2, '0')} 秒` : `${mins} 分钟`;
  }
  return `${secs} 秒`;
}

/** 计算在途旅行实时倒计时与进度条数据（寄出前只提示片区方向，保留明信片惊喜感） */
export function getTripCountdown(state, nowMs = state?.now) {
  if (!state || state.status !== 'away' || !state.trip) return null;
  const trip = state.trip;
  const current = Math.max(trip.departedAt || 0, Number(nowMs) || state.now || 0);
  const totalMs = Math.max(1, (trip.returnAt || current) - (trip.departedAt || 0));
  const elapsedMs = Math.max(0, current - (trip.departedAt || 0));
  const progress = Math.max(0, Math.min(1, elapsedMs / totalMs));
  const remainingReturnMs = Math.max(0, (trip.returnAt || current) - current);
  const remainingPostcardMs = Math.max(0, (trip.postcardAt || current) - current);
  const cardSent = Boolean(trip.cardSent) || remainingPostcardMs <= 0;
  const postcardMarkPct = Math.round(
    Math.max(0.15, Math.min(0.85, ((trip.postcardAt || trip.departedAt) - (trip.departedAt || 0)) / totalMs)) * 100,
  );
  const tpl = POSTCARD_POOL[trip.cardId];
  const regionHint = tpl?.regionLabel ? tpl.regionLabel.split('·')[0].trim() : '拾光远方';
  const foodName = trip.isEmptyBag ? '空布包轻装溜达' : (ITEMS[trip.food]?.name || '行囊');
  const headline = cardSent ? '明信片已寄回 · 正在归途' : `正前往「${regionHint}」方向`;
  const etaLabel = remainingReturnMs > 0
    ? `预计 ${formatCountdownCn(remainingReturnMs)} 后归来`
    : '团子马上推门回家啦！';
  const subline = cardSent
    ? '快去信箱拆开刚寄到的明信片吧'
    : trip.isEmptyBag
      ? `预计 ${formatCountdownCn(remainingPostcardMs, { includeSeconds: false })} 后寄回沿途明信片 · 空包轻装溜达中`
      : `预计 ${formatCountdownCn(remainingPostcardMs, { includeSeconds: false })} 后寄回明信片 · 带着${foodName}`;
  return {
    regionHint,
    foodName,
    cardSent,
    progress,
    progressPct: Math.round(progress * 100),
    postcardMarkPct,
    remainingReturnMs,
    remainingPostcardMs,
    headline,
    etaLabel,
    subline,
    returnAt: trip.returnAt,
    postcardAt: trip.postcardAt,
  };
}

/** 窗台下一条小鱼干还需晒多久（已满 3 条时返回 0） */
export function getNextSillMs(state, nowMs = state?.now) {
  const current = Number(nowMs) || state?.now || 0;
  const elapsed = Math.max(0, current - (state?.sill?.lastClaimedAt || 0));
  const portions = Math.min(3, Math.floor(elapsed / (3 * HOUR)));
  if (portions >= 3) return 0;
  return Math.max(0, (portions + 1) * 3 * HOUR - elapsed);
}

/** 玩家行为：装入/卸下旧布包 */
export function packBag(prevState, nextPack) {
  const state = structuredClone(prevState);
  if (state.status === 'away') return state;

  for (const slot of ['food', 'tool', 'wish']) {
    const oldId = state.pack[slot];
    const newId = nextPack[slot] ?? null;
    if (oldId === newId) continue;
    if (oldId && !ITEMS[oldId]?.permanent) {
      state.inventory[oldId] = (state.inventory[oldId] || 0) + 1;
    }
    if (newId && !ITEMS[newId]?.permanent) {
      if ((state.inventory[newId] || 0) <= 0) continue;
      state.inventory[newId] -= 1;
    }
    state.pack[slot] = newId;
  }
  return state;
}

/** 玩家行为：轻推小门，立刻送团子出发（支持带满口粮远行，也支持空包轻装溜达！） */
export function sendOffNow(prevState) {
  const state = structuredClone(prevState);
  if (state.status === 'away') return { state, departed: false, isEmptyBag: false };
  const bagCopy = { ...state.pack };
  const isEmptyBag = !bagCopy.food;
  state.pack = { food: null, tool: null, wish: null };
  state.trips += 1;
  state.trip = planTrip(state, state.now, bagCopy, isEmptyBag ? 'empty' : 'manual');
  state.status = 'away';
  const cal = getCalendarInfo(state.now);
  const carryNote = !isEmptyBag
    ? `送背着「${ITEMS[bagCopy.food].name}」的团子出门旅行。`
    : bagCopy.tool || bagCopy.wish
      ? `团子带着「${ITEMS[bagCopy.tool || bagCopy.wish].name}」轻装出门溜达啦。`
      : '团子空着小布包出门去附近溜达一圈。';
  state.logs = [`[${cal.cnDate}] 轻推小门，${carryNote}`, ...state.logs].slice(0, 16);
  return { state, departed: true, isEmptyBag };
}

/** 玩家行为：设置玄关备品篮槽位（0..2） */
export function togglePantrySlot(prevState, slotIndex, foodId) {
  const state = structuredClone(prevState);
  if (slotIndex < 0 || slotIndex > 2) return state;
  const current = state.pantry[slotIndex];
  if (current) {
    state.inventory[current] = (state.inventory[current] || 0) + 1;
    state.pantry[slotIndex] = null;
    if (current === foodId) return state;
  }
  if (foodId && (state.inventory[foodId] || 0) > 0) {
    state.inventory[foodId] -= 1;
    state.pantry[slotIndex] = foodId;
  }
  return state;
}

/** 玩家行为：放窗台招待碟 */
export function setTreatDish(prevState, foodId) {
  const state = structuredClone(prevState);
  if (state.treatDish === foodId) {
    if (foodId) state.inventory[foodId] = (state.inventory[foodId] || 0) + 1;
    state.treatDish = null;
    return state;
  }
  if (state.treatDish) {
    state.inventory[state.treatDish] = (state.inventory[state.treatDish] || 0) + 1;
  }
  if (foodId && (state.inventory[foodId] || 0) > 0) {
    state.inventory[foodId] -= 1;
    state.treatDish = foodId;
  }
  return state;
}

/** 将主游戏共享钱包余额同步到团子视图状态（唯一真源为主游戏 mobile_collection_wallets） */
export function syncWalletCoins(prevState, mainGameCoins) {
  const coins = Math.max(0, Math.floor(Number(mainGameCoins) || 0));
  if (prevState.coins === coins) return prevState;
  const state = structuredClone(prevState);
  state.coins = coins;
  return state;
}

/** 玩家行为：杂货铺直接使用主游戏共享金币购买 */
export function buyItem(prevState, itemId) {
  const item = ITEMS[itemId];
  if (!item || item.price <= 0) return { state: prevState, ok: false, reason: '不可购买', coinDelta: 0, ledgerSource: null };
  if (item.permanent && prevState.inventory[itemId] > 0) return { state: prevState, ok: false, reason: '已经拥有这件器物啦', coinDelta: 0, ledgerSource: null };
  if (prevState.coins < item.price) return { state: prevState, ok: false, reason: '主游戏金币不够啦，拼一张图或显影明信片就能攒到', coinDelta: 0, ledgerSource: null };
  const state = structuredClone(prevState);
  state.coins -= item.price;
  state.inventory[itemId] = (state.inventory[itemId] || 0) + 1;
  state.walletTxSeq = (state.walletTxSeq || 0) + 1;
  const cal = getCalendarInfo(state.now);
  state.logs = [`[${cal.cnDate}] 在杂货铺换了「${item.name}」（主游戏钱包 -${item.price} 金币）。`, ...state.logs].slice(0, 16);
  return { state, ok: true, coinDelta: -item.price, ledgerSource: `tuanzi:shop:${itemId}:${state.now}:${state.walletTxSeq}` };
}

/** 玩家行为：收下窗台晒好的香酥小鱼干零食（进入零食库，不再是货币） */
export function claimSill(prevState) {
  const portions = getSillPortions(prevState);
  if (portions <= 0) return { state: prevState, gained: 0 };
  const state = structuredClone(prevState);
  const gained = portions; // 每 3 小时晒好 1 条香酥小鱼干，最多叠 3 条
  state.inventory.fish = (state.inventory.fish || 0) + gained;
  state.sill.lastClaimedAt = state.now;
  state.onboardingSteps = { ...(state.onboardingSteps || {}), sill: true };
  const cal = getCalendarInfo(state.now);
  state.logs = [`[${cal.cnDate}] 收下窗台晒好的 ${gained} 条香酥小鱼干零食。`, ...state.logs].slice(0, 16);
  return { state, gained };
}

/** 玩家行为：直接投喂一条香酥小鱼干零食给团子 */
export function feedSnack(prevState) {
  if (prevState.status === 'away') return { state: prevState, ok: false, reason: '团子出门旅行中，回来再喂它吃小鱼干吧' };
  if ((prevState.inventory.fish || 0) <= 0) return { state: prevState, ok: false, reason: '小鱼干零食吃完啦，等窗台晒好或去杂货铺买一点吧' };
  const state = structuredClone(prevState);
  state.inventory.fish -= 1;
  state.traits.town = (state.traits.town || 0) + 1;
  addBondXp(state, 'apang', 4);
  const cal = getCalendarInfo(state.now);
  state.logs = [`[${cal.cnDate}] 给团子喂了一条香酥小鱼干，它抱在怀里咔哧咔哧啃得超开心。`, ...state.logs].slice(0, 16);
  return { state, ok: true };
}

/** 玩家行为：免费拿逗猫棒陪团子玩耍（每日首 3 次涨亲密度，第 3 次惊喜扑出 +1 小鱼干） */
export function playWithWand(prevState) {
  if (!prevState || prevState.status === 'away') {
    return { state: prevState, ok: false, reason: '团子出门旅行中，回来再挥逗猫棒陪它玩吧', bonusFish: 0, dayCount: 0 };
  }
  const state = structuredClone(prevState);
  const dayKey = beijingDayKey(state.now);
  const prev = state.playStats && state.playStats.dayKey === dayKey
    ? state.playStats
    : { dayKey, count: 0, bonusClaimed: false };
  const nextCount = (prev.count || 0) + 1;
  let bonusFish = 0;
  let bonusClaimed = Boolean(prev.bonusClaimed);

  if (nextCount <= 3) {
    state.traits.town = (state.traits.town || 0) + 1;
    addBondXp(state, 'apang', 3);
  }
  if (nextCount === 3 && !bonusClaimed) {
    bonusFish = 1;
    bonusClaimed = true;
    state.inventory.fish = (state.inventory.fish || 0) + 1;
    const cal = getCalendarInfo(state.now);
    state.logs = [`[${cal.cnDate}] 拿逗猫棒陪团子疯玩了一阵，它从垫子边扑出 +1 条藏着的小鱼干！`, ...(state.logs || [])].slice(0, 16);
  } else if (nextCount === 1) {
    const cal = getCalendarInfo(state.now);
    state.logs = [`[${cal.cnDate}] 挥起羽毛逗猫棒陪团子玩，它圆眼睛亮晶晶地扑个不停。`, ...(state.logs || [])].slice(0, 16);
  }
  state.playStats = { dayKey, count: nextCount, bonusClaimed };
  return { state, ok: true, bonusFish, dayCount: nextCount };
}

/** 根据现实北京时段自然轮换团子在家的丰富生活姿态（伸懒腰、打哈欠、舔爪洗脸、歪头好奇、揣手手、踩奶、打盹） */
export function getHomeIdlePose(state, nowMs = state?.now) {
  const ts = Number(nowMs) || state?.now || DEFAULT_START_TS;
  const cal = getCalendarInfo(ts);
  // 深夜 22:00 ~ 05:59 安稳打盹
  if (cal.hour >= 22 || cal.hour < 6) return 'nap';
  // 每 10 分钟时段基准轮换（实机停留期间还会由自主生活循环更自然地切换）
  const slot = Math.floor(ts / (10 * 60 * 1000)) % 6;
  if (cal.hour >= 6 && cal.hour < 11) {
    return ['stretch', 'yawn', 'groom', 'curious', 'knead', 'nap'][slot];
  }
  if (cal.hour >= 11 && cal.hour < 18) {
    return ['loaf', 'groom', 'knead', 'nap', 'curious', 'stretch'][slot];
  }
  return ['knead', 'loaf', 'groom', 'yawn', 'nap', 'curious'][slot];
}

/** 区分摸团子的部位（尾巴/屁股傲娇彩蛋 vs 肚皮深撸 vs 摸头蹭手） */
export function classifyPetZone(relX, relY, pose = 'nap') {
  const x = Number.isFinite(relX) ? relX : 0.5;
  const y = Number.isFinite(relY) ? relY : 0.4;
  if (pose === 'belly' && x >= 0.30 && x <= 0.78 && y >= 0.32 && y <= 0.78) {
    return 'belly';
  }
  if (pose === 'purr' || pose === 'play' || pose === 'eat' || pose === 'curious' || pose === 'knead') {
    if (x <= 0.24 && y >= 0.36) return 'tail';
    return 'head';
  }
  // 趴睡/揣手手/伸懒腰/打哈欠/理毛/傲娇时，点尾巴或后臀区触发傲娇飞机耳
  if (x >= 0.72 && y >= 0.38) return 'tail';
  return 'head';
}

export function getSillPortions(state) {
  const elapsed = Math.max(0, state.now - state.sill.lastClaimedAt);
  return Math.min(3, Math.floor(elapsed / (3 * HOUR)));
}

/** 玩家行为：完成独立拼图台的明信片拼图（24 片显影解锁高片数 / 48 片进阶挑战） */
export function workbenchProgressKey(uid, pieceCount = 24) {
  return `${uid}:${pieceCount >= 48 ? 48 : 24}`;
}

export function getWorkbenchProgress(state, uid, pieceCount = 24) {
  const key = workbenchProgressKey(uid, pieceCount);
  const entry = state?.workbenchProgress?.[key];
  if (!entry || typeof entry !== 'object') return null;
  const lockedIds = Array.isArray(entry.lockedIds) ? entry.lockedIds.filter(n => Number.isInteger(n) && n >= 0) : [];
  const tablePieces = Array.isArray(entry.tablePieces) ? entry.tablePieces.filter(p => p && Number.isInteger(p.id) && Number.isFinite(p.rx) && Number.isFinite(p.ry)) : [];
  if (!lockedIds.length && !tablePieces.length) return null;
  return {
    lockedIds,
    tablePieces,
    freeHintUsed: Boolean(entry.freeHintUsed),
    updatedAt: Number(entry.updatedAt) || 0,
  };
}

export function saveWorkbenchProgress(prevState, uid, pieceCount = 24, snapshot = null) {
  if (!prevState || !uid) return prevState;
  const key = workbenchProgressKey(uid, pieceCount);
  const total = pieceCount >= 48 ? 48 : 24;
  const lockedIds = Array.isArray(snapshot?.lockedIds)
    ? [...new Set(snapshot.lockedIds.filter(n => Number.isInteger(n) && n >= 0 && n < total))]
    : [];
  const lockedSet = new Set(lockedIds);
  const tablePieces = Array.isArray(snapshot?.tablePieces)
    ? snapshot.tablePieces
        .filter(p => p && Number.isInteger(p.id) && p.id >= 0 && p.id < total && !lockedSet.has(p.id) && Number.isFinite(Number(p.rx)) && Number.isFinite(Number(p.ry)))
        .slice(0, total)
        .map(p => ({
          id: p.id,
          rx: Math.round(Number(p.rx) * 1000) / 1000,
          ry: Math.round(Number(p.ry) * 1000) / 1000,
          groupId: Number.isInteger(p.groupId) && p.groupId >= 0 && p.groupId < total ? p.groupId : p.id,
        }))
    : [];

  const nextMap = { ...(prevState.workbenchProgress || {}) };
  if (snapshot?.solved || lockedIds.length >= total || (!lockedIds.length && !tablePieces.length)) {
    delete nextMap[key];
  } else {
    nextMap[key] = {
      lockedIds,
      tablePieces,
      freeHintUsed: Boolean(snapshot?.freeHintUsed),
      updatedAt: Number(prevState.now) || Date.now(),
    };
    const keys = Object.keys(nextMap);
    if (keys.length > 12) {
      keys
        .sort((a, b) => (nextMap[a]?.updatedAt || 0) - (nextMap[b]?.updatedAt || 0))
        .slice(0, keys.length - 12)
        .forEach(oldKey => delete nextMap[oldKey]);
    }
  }
  return { ...prevState, workbenchProgress: nextMap };
}

export function clearWorkbenchProgress(prevState, uid, pieceCount = 24) {
  if (!prevState?.workbenchProgress) return prevState;
  const key = workbenchProgressKey(uid, pieceCount);
  if (!Object.prototype.hasOwnProperty.call(prevState.workbenchProgress, key)) return prevState;
  const nextMap = { ...prevState.workbenchProgress };
  delete nextMap[key];
  return { ...prevState, workbenchProgress: nextMap };
}

export function completePostcard(prevState, uid, pieceCount = 24) {
  const state = structuredClone(prevState);
  const card = state.postcards.find(c => c.uid === uid);
  if (!card) return { state, reward: 0, ticketReward: 0, unlockedHigherPieces: false };
  const tpl = POSTCARD_POOL[card.templateId];
  const cal = getCalendarInfo(state.now);
  if (!Array.isArray(state.unlockedMainGallery)) state.unlockedMainGallery = ['grandma-shop'];
  if (!Array.isArray(state.cleared48Postcards)) state.cleared48Postcards = [];
  if (state.workbenchProgress) {
    delete state.workbenchProgress[workbenchProgressKey(uid, pieceCount)];
  }

  const newlyDeveloped = !card.developed;
  const is48 = pieceCount >= 48;
  const newlyCleared48 = is48 && !state.cleared48Postcards.includes(card.templateId);

  card.read = true;
  card.developed = true;

  let unlockedHigherPieces = false;
  if (!state.unlockedMainGallery.includes(card.templateId)) {
    state.unlockedMainGallery.push(card.templateId);
    unlockedHigherPieces = true;
  }

  let reward = 0;
  let ticketReward = 0;
  let ledgerSource = null;

  if (newlyDeveloped) {
    reward = 30;
    ticketReward = 1;
    state.coins += reward;
    state.tickets = (state.tickets || 0) + ticketReward;
    if (tpl) state.traits[tpl.region] = (state.traits[tpl.region] || 0) + 1;
    ledgerSource = `tuanzi:postcard:${uid}`;
    state.logs = [`[${cal.cnDate}] 24 片异形显影《${tpl?.title || '旅拍'}》（+30 金币、+1 副券，已解锁 48 片与主游戏高片数大图）。`, ...state.logs].slice(0, 16);
  }
  if (newlyCleared48) {
    state.cleared48Postcards.push(card.templateId);
    const bonus48 = 50;
    reward += bonus48;
    ticketReward += 1;
    state.coins += bonus48;
    state.tickets = (state.tickets || 0) + 1;
    ledgerSource = ledgerSource ? `${ledgerSource}:48p` : `tuanzi:postcard48:${uid}`;
    state.logs = [`[${cal.cnDate}] 通关《${tpl?.title || '旅拍'}》48 片异形进阶拼图（+${bonus48} 金币、+1 副券）。`, ...state.logs].slice(0, 16);
  }

  return {
    state,
    reward,
    ticketReward,
    newlyDeveloped,
    newlyCleared48,
    unlockedHigherPieces,
    pieceCount: is48 ? 48 : 24,
    coinDelta: reward,
    ledgerSource,
  };
}

/* =========================================================
   激励视频广告经济结算（纯函数，日上限追踪，零强制插屏）
   ========================================================= */
function adDayKey(state) {
  return beijingDayKey(state.now);
}

function ensureAdClaims(state) {
  const key = adDayKey(state);
  if (!state.adClaims || state.adClaims.dayKey !== key) {
    state.adClaims = { dayKey: key, counts: {} };
  }
  return state.adClaims;
}

export function getAdRemaining(state, placementId) {
  const cfg = AD_PLACEMENTS[placementId];
  if (!cfg) return 0;
  const key = adDayKey(state);
  const used = state.adClaims?.dayKey === key ? (state.adClaims.counts?.[placementId] || 0) : 0;
  return Math.max(0, cfg.dailyLimit - used);
}

/** 将服务端返回的权威广告每日次数同步到本地状态，防止本地缓存被改写导致剩余次数错乱 */
export function syncServerAdClaims(prevState, serverAdClaims) {
  if (!prevState || !serverAdClaims || typeof serverAdClaims.dayKey !== 'string' || !serverAdClaims.counts || typeof serverAdClaims.counts !== 'object') {
    return prevState;
  }
  const counts = {};
  for (const key of Object.keys(AD_PLACEMENTS)) {
    const val = Number(serverAdClaims.counts[key]);
    counts[key] = Number.isFinite(val) && val > 0 ? Math.trunc(val) : 0;
  }
  return {
    ...prevState,
    adClaims: { dayKey: serverAdClaims.dayKey, counts },
  };
}

/** 领取主游戏双向联动送达的助力礼与访客谢礼便签（纯函数 + 按 inbox id 去重防重复发放） */
export function applyMainGameInboxItems(prevState, items) {
  if (!prevState || !Array.isArray(items) || items.length === 0) {
    return {
      state: prevState,
      changed: false,
      claimedIds: [],
      totalTickets: 0,
      totalCoins: 0,
      expeditedCount: 0,
      guestNotes: [],
      summaryToast: '',
    };
  }
  const state = structuredClone(prevState);
  const appliedSet = new Set(Array.isArray(state.appliedInboxIds) ? state.appliedInboxIds : []);
  if (!Array.isArray(state.memories)) state.memories = [];
  if (!Array.isArray(state.logs)) state.logs = [];

  const claimedIds = [];
  const guestNotes = [];
  let totalTickets = 0;
  let totalCoins = 0;
  let expeditedCount = 0;
  let changed = false;

  for (const item of items) {
    const id = Number(item?.id);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    claimedIds.push(id);
    if (appliedSet.has(id)) continue;
    appliedSet.add(id);
    changed = true;

    const at = typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : (state.now || Date.now());
    const cal = getCalendarInfo(at);
    const tickets = Math.max(0, Math.trunc(Number(item.tickets) || 0));
    const coins = Math.max(0, Math.trunc(Number(item.coins) || 0));

    if (tickets > 0) {
      state.tickets = (state.tickets || 0) + tickets;
      totalTickets += tickets;
    }

    if (item.kind === 'guest_thanks') {
      totalCoins += coins;
      const guestName = String(item.guestName || '拼图朋友').slice(0, 24);
      const cardTitle = String(item.cardTitle || '华夏明信片').slice(0, 40);
      const pieces = Number(item.pieces) > 0 ? `${Math.trunc(Number(item.pieces))}片` : '';
      const memId = `mem-guest-${id}`;
      const summary = `${guestName} 来你开的《${cardTitle}》${pieces}房间一起拼完图，留下 +${coins} 主游戏金币与 +${tickets} 张旅途副券！`;
      if (!state.memories.some(m => m.id === memId)) {
        state.memories.unshift({
          id: memId,
          at,
          cnDate: cal.cnDate,
          title: `访客谢礼便签 · ${guestName}`,
          summary,
        });
      }
      state.logs = [`[${cal.cnDate}] 收到 ${guestName} 的访客谢礼便签：《${cardTitle}》完局赠 +${coins} 金币、+${tickets} 副券。`, ...state.logs].slice(0, 16);
      guestNotes.push({ id, guestName, cardTitle, coins, tickets });
    } else if (item.mode === 'expedite') {
      expeditedCount += 1;
      const roomTitle = String(item.roomTitle || '主游戏拼图').slice(0, 40);
      state.logs = [`[${cal.cnDate}] 完成主游戏《${roomTitle}》助力，团子回程提前 1 小时！`, ...state.logs].slice(0, 16);
    } else if (tickets > 0) {
      const roomTitle = String(item.roomTitle || '主游戏拼图').slice(0, 40);
      state.logs = [`[${cal.cnDate}] 完成主游戏《${roomTitle}》助力，获赠 +${tickets} 张旅途副券。`, ...state.logs].slice(0, 16);
    }
  }

  state.appliedInboxIds = [...appliedSet].slice(-60);
  if (state.memories.length > 60) state.memories = state.memories.slice(0, 60);

  const parts = [];
  if (guestNotes.length === 1) {
    const g = guestNotes[0];
    parts.push(`收到 ${g.guestName} 访客谢礼：+${g.coins}金币、+${g.tickets}副券`);
  } else if (guestNotes.length > 1) {
    parts.push(`收到 ${guestNotes.length} 张访客谢礼：+${totalCoins}金币、+${guestNotes.reduce((s, g) => s + g.tickets, 0)}副券`);
  }
  const boostTickets = totalTickets - guestNotes.reduce((s, g) => s + g.tickets, 0);
  if (expeditedCount > 0) {
    parts.push(`主游戏助力已为团子提速 ${expeditedCount} 小时`);
  }
  if (boostTickets > 0) {
    parts.push(`主游戏完局获赠 +${boostTickets} 张旅途副券`);
  }
  const summaryToast = parts.length > 0 ? parts.join('；') : '';

  return {
    state,
    changed,
    claimedIds,
    totalTickets,
    totalCoins,
    expeditedCount,
    guestNotes,
    summaryToast,
  };
}

/** 广告位 1（P0）：摇奖匣看视频免费领 1 张旅途副券 */
export function claimAdGachaTicket(prevState, opts = {}) {
  if (!opts.skipCapCheck && getAdRemaining(prevState, 'gachaFree') <= 0) {
    return { state: prevState, ok: false, reason: '今日免费副券已领完，明天再来帮奶奶擦亮摇奖匣吧' };
  }
  const state = structuredClone(prevState);
  const claims = ensureAdClaims(state);
  claims.counts.gachaFree = (claims.counts.gachaFree || 0) + 1;
  state.tickets = (state.tickets || 0) + 1;
  const cal = getCalendarInfo(state.now);
  state.logs = [`[${cal.cnDate}] 帮奶奶擦亮黄铜摇奖匣，获赠 +1 张免费旅途副券。`, ...state.logs].slice(0, 16);
  return { state, ok: true, tickets: 1 };
}

/** 广告位 2（P0）：明信片拼图结算双倍邮戳奖励（金币翻倍 + 额外 1 副券） */
export function claimAdPuzzleDouble(prevState, uid, baseCoins = 30, opts = {}) {
  if (!opts.skipCapCheck && getAdRemaining(prevState, 'puzzleDouble') <= 0) {
    return { state: prevState, ok: false, reason: '今日双倍邮戳次数已用完' };
  }
  const state = structuredClone(prevState);
  const claims = ensureAdClaims(state);
  claims.counts.puzzleDouble = (claims.counts.puzzleDouble || 0) + 1;
  const extraCoins = typeof opts.serverCoins === 'number' && opts.serverCoins > 0
    ? Math.trunc(opts.serverCoins)
    : Math.max(30, Number(baseCoins) || 30);
  state.coins += extraCoins;
  state.tickets = (state.tickets || 0) + 1;
  state.walletTxSeq = (state.walletTxSeq || 0) + 1;
  const cal = getCalendarInfo(state.now);
  state.logs = [`[${cal.cnDate}] 咕咕加盖双倍邮戳：额外入账 +${extraCoins} 主游戏金币与 +1 副券。`, ...state.logs].slice(0, 16);
  return {
    state,
    ok: true,
    extraCoins,
    extraTickets: 1,
    coinDelta: extraCoins,
    ledgerSource: `tuanzi:ad:double:${uid}:${state.walletTxSeq}`,
  };
}

/** 广告位 3（P1）：咕咕加急飞鸽传书，立刻带回在途明信片并提前回家 */
export function claimAdTripRush(prevState, opts = {}) {
  if (prevState.status !== 'away' || !prevState.trip) {
    return { state: prevState, ok: false, reason: '团子正在小窝里，出发旅行后才需要咕咕加急哦' };
  }
  if (!opts.skipCapCheck && getAdRemaining(prevState, 'tripRush') <= 0) {
    return { state: prevState, ok: false, reason: '咕咕局长今天已经飞了两趟加急件，休息一下明天再来吧' };
  }
  const state = structuredClone(prevState);
  const claims = ensureAdClaims(state);
  claims.counts.tripRush = (claims.counts.tripRush || 0) + 1;
  const events = [];
  const arrivalAt = Math.max(state.now, state.trip.returnAt);
  settleTripAt(state, arrivalAt, events);
  const cal = getCalendarInfo(state.now);
  const newCard = state.postcards[0] || null;
  state.logs = [`[${cal.cnDate}] 咕咕加急飞鸽带回了明信片《${POSTCARD_POOL[newCard?.templateId]?.title || '旅途风物'}》，团子提前到家！`, ...state.logs].slice(0, 16);
  return { state, ok: true, postcard: newCard, events };
}

/** 广告位 4（P1）：《华夏行记》顺风定向签，锁定下一趟必去的中国城市 */
export function claimAdChinaWish(prevState, cardId, opts = {}) {
  if (!POSTCARD_POOL[cardId]?.isChina) {
    return { state: prevState, ok: false, reason: '请选择一座中国城市求签' };
  }
  if (!opts.skipCapCheck && getAdRemaining(prevState, 'chinaWish') <= 0) {
    return { state: prevState, ok: false, reason: '今日顺风定向签已求过，明日可再求一张' };
  }
  const state = structuredClone(prevState);
  const claims = ensureAdClaims(state);
  claims.counts.chinaWish = (claims.counts.chinaWish || 0) + 1;
  state.nextGuaranteedCardId = cardId;
  const tpl = POSTCARD_POOL[cardId];
  const cal = getCalendarInfo(state.now);
  state.logs = [`[${cal.cnDate}] 求得「顺风定向签」：团子下一次出门必去【${tpl.fullTitle}】！`, ...state.logs].slice(0, 16);
  return { state, ok: true, cardId, title: tpl.fullTitle };
}

/** 广告位 5A（P2）：独立拼图台看视频自动拼好 2 块 */
export function claimAdPuzzleHint(prevState, opts = {}) {
  if (!opts.skipCapCheck && getAdRemaining(prevState, 'puzzleHint') <= 0) {
    return { state: prevState, ok: false, reason: '今日广告拼图提示已用完' };
  }
  const state = structuredClone(prevState);
  const claims = ensureAdClaims(state);
  claims.counts.puzzleHint = (claims.counts.puzzleHint || 0) + 1;
  return { state, ok: true, hintPieces: 2 };
}

/** 广告位 5B（P2）：窗台晒好的小鱼干零食看视频直接双倍收获 */
export function claimAdSillDouble(prevState, opts = {}) {
  const portions = getSillPortions(prevState);
  if (portions <= 0) return { state: prevState, ok: false, reason: '窗台还没有晒好小鱼干' };
  if (!opts.skipCapCheck && getAdRemaining(prevState, 'sillDouble') <= 0) {
    return { state: prevState, ok: false, reason: '今日双倍晒鱼干次数已用完' };
  }
  const state = structuredClone(prevState);
  const claims = ensureAdClaims(state);
  claims.counts.sillDouble = (claims.counts.sillDouble || 0) + 1;
  const gained = portions * 2;
  state.inventory.fish = (state.inventory.fish || 0) + gained;
  state.sill.lastClaimedAt = state.now;
  state.onboardingSteps = { ...(state.onboardingSteps || {}), sill: true };
  const cal = getCalendarInfo(state.now);
  state.logs = [`[${cal.cnDate}] 趁好阳光再晒一盘，双倍收下 +${gained} 条香酥小鱼干零食！`, ...state.logs].slice(0, 16);
  return { state, ok: true, gained };
}

/** 玩家行为：给拾光来信贴上折纸回信 */
export function replyLetter(prevState, uid, choiceId) {
  const state = structuredClone(prevState);
  const letter = state.letters.find(l => l.uid === uid);
  if (!letter || letter.chosenReplyId) return { state, ok: false };
  const npc = NPCS[letter.npcId];
  const tpl = npc?.letters.find(l => l.step === letter.step);
  const choice = tpl?.choices.find(c => c.id === choiceId);
  if (!choice) return { state, ok: false };
  letter.read = true;
  letter.chosenReplyId = choiceId;
  addBondXp(state, choice.bonusNpc || letter.npcId, 16);
  const cal = getCalendarInfo(state.now);
  state.memories.unshift({
    id: `mem-reply-${uid}`,
    at: state.now,
    cnDate: cal.cnDate,
    title: `回信给${npc.name}`,
    summary: choice.memory,
  });
  state.logs = [`[${cal.cnDate}] 折好纸条托咕咕寄给了${npc.name}：${choice.label}`, ...state.logs].slice(0, 16);
  return { state, ok: true };
}

/** 玩家行为：拆开重逢手账礼物 */
export function claimReunionGift(prevState) {
  const state = structuredClone(prevState);
  if (!state.reunion || state.reunion.claimed) return { state, coins: 0, tickets: 0, coinDelta: 0, ledgerSource: null };
  state.reunion.seen = true;
  state.reunion.claimed = true;
  const coins = state.reunion.giftCoins || 120;
  const tickets = 3;
  state.coins += coins;
  state.tickets = (state.tickets || 0) + tickets;
  state.winterScarfUnlocked = true;
  unlockDecor(state, 'outfit-redscarf', false);
  if (state.equippedDecor) state.equippedDecor.outfit = 'outfit-redscarf';
  const cal = getCalendarInfo(state.now);
  state.logs = [`[${cal.cnDate}] 拆开重逢礼物：获得冬日红绒围巾、+${coins} 金币（入主游戏钱包）与 +${tickets} 张旅途副券。`, ...state.logs].slice(0, 16);
  return { state, coins, tickets, coinDelta: coins, ledgerSource: `tuanzi:reunion:${state.reunion.id}` };
}

/** 玩家行为：实时装扮小窝（支持 2 屏宽房全槽位与自由混搭切换，同件摆件换位自动移位不重复） */
export function equipDecor(prevState, slotId, decorId) {
  const state = structuredClone(prevState);
  if (!state.equippedDecor) state.equippedDecor = { ...DEFAULT_EQUIPPED_DECOR };
  if (!DECOR_SLOT_MAP[slotId]) return { state: prevState, ok: false, reason: '未知的摆放位置' };
  if (decorId === null || decorId === '') {
    if (slotId === 'outfit') {
      state.equippedDecor.outfit = 'outfit-default';
    } else {
      state.equippedDecor[slotId] = null;
    }
    return { state, ok: true, cleared: true };
  }
  const item = DECOR_ITEMS[decorId];
  if (!item || !isDecorAllowedInSlot(slotId, decorId)) return { state: prevState, ok: false, reason: '该摆件不能放在这个位置' };
  if (!state.ownedDecor?.includes(decorId)) return { state: prevState, ok: false, reason: '尚未获得这件珍品，去奶奶摇奖匣试试手气吧' };
  // 同一件珍品如果已摆在其它自由混搭格，自动把它移到当前选中的新格子（避免出现双份重影）
  for (const [otherSlot, placedId] of Object.entries(state.equippedDecor)) {
    if (otherSlot !== slotId && placedId === decorId) {
      state.equippedDecor[otherSlot] = null;
    }
  }
  state.equippedDecor[slotId] = decorId;
  const slotMeta = DECOR_SLOT_MAP[slotId];
  const cal = getCalendarInfo(state.now);
  state.logs = [`[${cal.cnDate}] 将「${item.name}」布置到了${slotMeta?.label || item.slotLabel}。`, ...state.logs].slice(0, 16);
  return { state, ok: true, item };
}

/** 玩家行为：把已显影的中国明信片装框挂上右侧暖米灰展示墙（wallFrame1..3） */
export function equipWallPostcard(prevState, frameSlotId, cardTemplateId) {
  if (!WALL_FRAME_SLOT_IDS.includes(frameSlotId)) {
    return { state: prevState, ok: false, reason: '请选择右侧展示墙上的木画框' };
  }
  const state = structuredClone(prevState);
  if (!state.wallPostcards) state.wallPostcards = { ...DEFAULT_WALL_POSTCARDS };
  if (cardTemplateId === null || cardTemplateId === '') {
    state.wallPostcards[frameSlotId] = null;
    return { state, ok: true, cleared: true };
  }
  const tpl = POSTCARD_POOL[cardTemplateId];
  if (!tpl) return { state: prevState, ok: false, reason: '找不到这张明信片' };
  const ownedDeveloped = (state.postcards || []).some(c => c.templateId === cardTemplateId && c.developed);
  if (!ownedDeveloped) {
    return { state: prevState, ok: false, reason: '这张明信片还没显影，先去信箱拼完 24 片显影就能装框上墙啦' };
  }
  // 同一张明信片换到另一个画框时，原画框自动腾空
  for (const fid of WALL_FRAME_SLOT_IDS) {
    if (fid !== frameSlotId && state.wallPostcards[fid] === cardTemplateId) {
      state.wallPostcards[fid] = null;
    }
  }
  state.wallPostcards[frameSlotId] = cardTemplateId;
  const cal = getCalendarInfo(state.now);
  state.logs = [`[${cal.cnDate}] 将显影明信片《${tpl.fullTitle || tpl.title}》装进橡木框挂上了小窝展示墙。`, ...state.logs].slice(0, 16);
  return { state, ok: true, card: tpl };
}

/** 玩家行为：转动奶奶的黄铜摇奖匣（1 次或 5 连，优先消耗免费旅途副券，无券用主游戏金币） */
export function spinGacha(prevState, count = 1, randFn = null) {
  const times = count === 5 ? 5 : 1;
  const state = structuredClone(prevState);
  state.tickets = state.tickets || 0;
  state.gachaPity = state.gachaPity || 0;
  state.gachaTotal = state.gachaTotal || 0;
  if (!Array.isArray(state.ownedDecor)) state.ownedDecor = [...STARTER_DECOR_IDS];

  let costType = 'ticket';
  let costAmount = times;
  if (state.tickets >= times) {
    state.tickets -= times;
  } else {
    costType = 'coins';
    costAmount = times === 5 ? GACHA_CONFIG.fiveCoins : GACHA_CONFIG.singleCoins;
    if (state.coins < costAmount) {
      return {
        state: prevState,
        ok: false,
        reason: times === 5
          ? `需要 5 张副券或 ${GACHA_CONFIG.fiveCoins} 金币（当前 ${state.tickets} 券 / ${state.coins} 金币）`
          : `需要 1 张副券或 ${GACHA_CONFIG.singleCoins} 金币（完成明信片显影可免费得副券和金币）`,
        results: [],
      };
    }
    state.coins -= costAmount;
  }

  const rng = randFn || seeded(((state.now & 0xffffffff) ^ ((state.gachaTotal + 17) * 2654435761)) >>> 0);
  const goldCatalog = Object.values(DECOR_ITEMS).filter(d => d.gachaGold);
  const results = [];
  let sawHighTier = false;

  for (let i = 0; i < times; i++) {
    state.gachaTotal += 1;
    state.gachaPity += 1;

    let tier = 'green';
    const roll = rng();
    if (state.gachaPity >= GACHA_CONFIG.pityMax) {
      tier = 'gold';
    } else if (times === 5 && i === 4 && !sawHighTier) {
      tier = roll < 0.45 ? 'gold' : 'red';
    } else if (roll < 0.24) {
      tier = 'gold';
    } else if (roll < 0.48) {
      tier = 'red';
    } else if (roll < 0.78) {
      tier = 'blue';
    } else {
      tier = 'green';
    }

    if (tier === 'gold' || tier === 'red') sawHighTier = true;

    if (tier === 'gold') {
      state.gachaPity = 0;
      const unowned = goldCatalog.filter(d => !state.ownedDecor.includes(d.id));
      const pool = unowned.length ? unowned : goldCatalog;
      // 优先让首次出金容易抽到超惊艳的猫爬架 / 台灯 / 邮差帽 / 八音盒 / 水母瓶 / 云朵窝
      const featured = unowned.find(d => ['corner-cattree', 'lamp-mushroom', 'outfit-postman', 's1r-musicbox', 's1l-jellyfish', 'cushion-cloud', 'rug-sakura', 'lamp-lantern'].includes(d.id));
      const picked = featured && rng() < 0.68 ? featured : pool[Math.floor(rng() * pool.length)];
      const isNew = !state.ownedDecor.includes(picked.id);
      if (isNew) {
        state.ownedDecor.push(picked.id);
        state.inventory.fish = (state.inventory.fish || 0) + 1;
      } else {
        // 重复珍品绝不空手：折算 香酥小鱼干×3 + 30 金币
        state.inventory.fish = (state.inventory.fish || 0) + 3;
        state.coins += 30;
      }
      results.push({
        tier: 'gold',
        isNew,
        decorId: picked.id,
        slot: picked.slot,
        name: picked.name,
        slotLabel: picked.slotLabel,
        thumb: picked.thumb,
        story: picked.story,
        bonusText: isNew ? '另赠附礼：香酥小鱼干零食 +1' : '已收录珍品自动折为：香酥小鱼干 ×3 与 +30 金币',
      });
    } else if (tier === 'red') {
      const picked = GACHA_CONFIG.redPool[Math.floor(rng() * GACHA_CONFIG.redPool.length)];
      if (picked.itemId && ITEMS[picked.itemId]) {
        const it = ITEMS[picked.itemId];
        if (it.permanent) {
          if ((state.inventory[picked.itemId] || 0) > 0) {
            state.inventory.fish = (state.inventory.fish || 0) + 2;
          } else {
            state.inventory[picked.itemId] = 1;
          }
        } else {
          state.inventory[picked.itemId] = (state.inventory[picked.itemId] || 0) + (picked.qty || 1);
        }
      }
      if (picked.bonusItem) state.inventory[picked.bonusItem] = (state.inventory[picked.bonusItem] || 0) + (picked.bonusQty || 1);
      if (picked.bonusTicket) state.tickets += picked.bonusTicket;
      results.push({
        tier: 'red',
        isNew: false,
        name: picked.name,
        slotLabel: '行囊心愿 / 稀有茶点',
        thumb: picked.icon,
        story: picked.story,
        bonusText: '已放入奶奶的旧布包柜子里',
      });
    } else if (tier === 'blue') {
      const picked = GACHA_CONFIG.bluePool[Math.floor(rng() * GACHA_CONFIG.bluePool.length)];
      state.inventory[picked.itemId] = (state.inventory[picked.itemId] || 0) + (picked.qty || 1);
      results.push({
        tier: 'blue',
        isNew: false,
        name: picked.name,
        slotLabel: '旅途手工口粮',
        thumb: picked.icon,
        story: picked.story,
        bonusText: '装进布包或玄关备品篮随时可用',
      });
    } else {
      const picked = GACHA_CONFIG.greenPool[0];
      state.inventory.fish = (state.inventory.fish || 0) + (picked.qty || 3);
      results.push({
        tier: 'green',
        isNew: false,
        name: picked.name,
        slotLabel: '团子的最爱零食',
        thumb: picked.icon,
        story: picked.story,
        bonusText: '回小窝就能喂团子咔哧咔哧吃小鱼干',
      });
    }
  }

  const coinsBefore = prevState.coins;
  const cal = getCalendarInfo(state.now);
  const topNames = results.map(r => r.name).slice(0, 2).join('、');
  state.logs = [`[${cal.cnDate}] 摇动奶奶的黄铜摇奖匣 ${times} 次：获得${topNames}${results.length > 2 ? '等' : ''}。`, ...state.logs].slice(0, 16);
  const coinDelta = state.coins - coinsBefore;
  state.walletTxSeq = (state.walletTxSeq || 0) + 1;
  return {
    state,
    ok: true,
    costType,
    costAmount,
    results,
    coinDelta,
    ledgerSource: coinDelta !== 0 ? `tuanzi:gacha:${times}:${state.now}:${state.walletTxSeq}` : null,
  };
}

/** 玩家行为：拂去阳光金尘 */
export function clearDust(prevState) {
  const state = structuredClone(prevState);
  state.dustLevel = 0;
  return state;
}

/** 计算《华夏行记》中国各地明信片收集进度与称号印章 */
export function getChinaCollectionStats(state) {
  const byId = new Map();
  for (const c of state.postcards || []) {
    if (!byId.has(c.templateId) || c.developed) byId.set(c.templateId, c);
  }
  const items = CHINA_POSTCARD_IDS.map(id => {
    const tpl = POSTCARD_POOL[id];
    const owned = byId.get(id) || null;
    return {
      id,
      tpl,
      owned,
      collected: Boolean(owned),
      developed: Boolean(owned?.developed),
    };
  });
  const collected = items.filter(x => x.collected).length;
  const developed = items.filter(x => x.developed).length;
  const total = items.length;
  const rankSeal = collected >= total
    ? '九州漫游宗师'
    : collected >= 35
      ? '万里山河旅猫'
      : collected >= 20
        ? '半壁华夏行者'
        : collected >= 8
          ? '初游四方旅猫'
          : collected >= 1
            ? '初踏华夏行记'
            : '整装待发';
  return { total, collected, developed, items, rankSeal };
}

/** 计算华夏全集 / 指定六大区域的阶段集邮里程碑状态 */
export function getChinaRegionMilestones(state, regionId = 'all') {
  const cfg = CHINA_REGION_MILESTONES[regionId] || CHINA_REGION_MILESTONES.all;
  const stats = getChinaCollectionStats(state);
  const scoped = regionId === 'all'
    ? stats.items
    : stats.items.filter(it => it.tpl.chinaRegion === regionId);
  const collected = scoped.filter(it => it.collected).length;
  const total = scoped.length;
  const claimedSet = new Set(Array.isArray(state?.claimedRegionMilestones) ? state.claimedRegionMilestones : []);
  const tiers = cfg.tiers.map(tier => {
    const unlocked = collected >= tier.target;
    const claimed = claimedSet.has(tier.id);
    return {
      ...tier,
      unlocked,
      claimed,
      claimable: unlocked && !claimed,
    };
  });
  return {
    regionId: CHINA_REGION_MILESTONES[regionId] ? regionId : 'all',
    regionLabel: cfg.regionLabel,
    collected,
    total,
    tiers,
    claimableCount: tiers.filter(t => t.claimable).length,
  };
}

/** 汇总所有可领取的区域与全集里程碑数量（用于手账角标与区域标签红点） */
export function getTotalClaimableMilestones(state) {
  const byRegion = {};
  let total = 0;
  for (const regId of Object.keys(CHINA_REGION_MILESTONES)) {
    const cnt = getChinaRegionMilestones(state, regId).claimableCount;
    byRegion[regId] = cnt;
    total += cnt;
  }
  return { total, byRegion };
}

/** 玩家行为：领取华夏集邮里程碑奖励（主游戏共享金币 + 旅途副券 + 地区风物印章） */
export function claimChinaRegionMilestone(prevState, milestoneId) {
  let matchedRegion = null;
  let matchedCfg = null;
  let matchedTier = null;
  for (const [regId, cfg] of Object.entries(CHINA_REGION_MILESTONES)) {
    const found = cfg.tiers.find(t => t.id === milestoneId);
    if (found) {
      matchedRegion = regId;
      matchedCfg = cfg;
      matchedTier = found;
      break;
    }
  }
  if (!matchedTier) return { state: prevState, ok: false, reason: '里程碑不存在', coinDelta: 0, ledgerSource: null };
  const progress = getChinaRegionMilestones(prevState, matchedRegion);
  if (progress.collected < matchedTier.target) {
    return { state: prevState, ok: false, reason: `再集齐 ${matchedTier.target - progress.collected} 座城即可领奖`, coinDelta: 0, ledgerSource: null };
  }
  const claimed = Array.isArray(prevState.claimedRegionMilestones) ? prevState.claimedRegionMilestones : [];
  if (claimed.includes(milestoneId)) {
    return { state: prevState, ok: false, reason: '这份集邮奖励已经领过啦', coinDelta: 0, ledgerSource: null };
  }

  const state = structuredClone(prevState);
  if (!Array.isArray(state.claimedRegionMilestones)) state.claimedRegionMilestones = [];
  state.claimedRegionMilestones.push(milestoneId);
  state.coins = (state.coins || 0) + matchedTier.coins;
  state.tickets = (state.tickets || 0) + matchedTier.tickets;

  const cal = getCalendarInfo(state.now);
  state.logs = [
    `[${cal.cnDate}] 达成《${matchedCfg.regionLabel}》${matchedTier.title}：获赠 +${matchedTier.coins} 主游戏金币、+${matchedTier.tickets} 副券，刻下「${matchedTier.seal}」印章！`,
    ...(state.logs || []),
  ].slice(0, 16);

  if (matchedTier.coins >= 100) {
    if (!Array.isArray(state.memories)) state.memories = [];
    const memId = `mem-ms-${milestoneId}`;
    if (!state.memories.some(m => m.id === memId)) {
      state.memories.unshift({
        id: memId,
        at: state.now,
        cnDate: cal.cnDate,
        title: `集邮印章 · ${matchedTier.seal}`,
        summary: `团子走遍《${matchedCfg.regionLabel}》，达成「${matchedTier.title}」，收获 +${matchedTier.coins} 主游戏金币与 +${matchedTier.tickets} 张旅途副券！`,
      });
      if (state.memories.length > 60) state.memories = state.memories.slice(0, 60);
    }
  }

  return {
    state,
    ok: true,
    milestoneId,
    regionId: matchedRegion,
    regionLabel: matchedCfg.regionLabel,
    title: matchedTier.title,
    seal: matchedTier.seal,
    coins: matchedTier.coins,
    tickets: matchedTier.tickets,
    coinDelta: matchedTier.coins,
    ledgerSource: `tuanzi:milestone:${milestoneId}`,
  };
}

const REGION_LABEL_MAP = Object.fromEntries(CHINA_REGIONS.map(r => [r.id, r.label]));

function formatTripRangeCn(hoursPair) {
  if (!hoursPair) return '轻装 6~10 小时';
  const [minH, maxH] = hoursPair;
  if (maxH <= 22) return `预计 ${minH}~${maxH} 小时`;
  if (minH < 24) return `预计 ${minH}~${maxH} 小时（约1天）`;
  return `预计 ${minH}~${maxH} 小时（1~2天）`;
}

/** 计算行囊打包的方向预报：告诉玩家当前口粮/器物/心愿最容易把团子带去哪些片区与未收集城市 */
export function getBagRouteForecast(state, pack = state?.pack) {
  const activePack = pack || { food: null, tool: null, wish: null };
  const ownedSet = new Set((state?.postcards || []).map(c => c.templateId));
  const stats = getChinaCollectionStats(state || createInitialState());
  const food = activePack.food ? ITEMS[activePack.food] : null;
  const tool = activePack.tool ? ITEMS[activePack.tool] : null;
  const wish = activePack.wish ? ITEMS[activePack.wish] : null;
  const durationLabel = formatTripRangeCn(food?.hours);

  if (state?.nextGuaranteedCardId && POSTCARD_POOL[state.nextGuaranteedCardId]) {
    const tpl = POSTCARD_POOL[state.nextGuaranteedCardId];
    const regName = tpl.regionLabel || REGION_LABEL_MAP[tpl.chinaRegion] || '华夏名胜';
    return {
      mode: 'wish_guaranteed',
      durationLabel,
      headline: `顺风签生效 · 下趟必访【${tpl.fullTitle}】`,
      regions: [{ id: tpl.chinaRegion || 'all', label: regName, unseenCount: ownedSet.has(tpl.id) ? 0 : 1 }],
      previewCities: [tpl.fullTitle],
      hintTip: food ? '已装好口粮，现在送团子出门立刻启程！' : '不放口粮也能出发，带份口粮可拿满额羁绊与风物',
    };
  }

  if (!food && !tool && !wish) {
    return {
      mode: 'empty',
      durationLabel: '空包溜达 6~10 小时',
      headline: '空着布包也能出门溜达（随机逛近处）',
      regions: [],
      previewCities: [],
      hintTip: '空包出门途中仍会寄回随机明信片；带口粮 + 器物 / 心愿可锁定片区、触发 20 组隐藏搭配并拿风物！',
    };
  }

  const syn = food ? matchSynergy(activePack) : null;
  if (syn && POSTCARD_POOL[syn.cardId]) {
    const tpl = POSTCARD_POOL[syn.cardId];
    const alreadyOwned = ownedSet.has(tpl.id);
    const regName = tpl.regionLabel || REGION_LABEL_MAP[tpl.chinaRegion] || '拾光镇';
    return {
      mode: 'synergy',
      durationLabel,
      headline: alreadyOwned
        ? `默契组合已集过「${tpl.city || tpl.title}」· 将改飞同区新城市`
        : `默契组合 · 飞往【${tpl.fullTitle || tpl.title}】`,
      regions: tpl.chinaRegion ? [{ id: tpl.chinaRegion, label: regName, unseenCount: alreadyOwned ? 0 : 1 }] : [],
      previewCities: [tpl.fullTitle || tpl.title],
      hintTip: syn.whisper,
    };
  }

  const cal = getCalendarInfo(state?.now || DEFAULT_START_TS);
  const { seasonalLead, directPool, regionPool, biasedRegions } = getItemSteeredCandidates(activePack, cal);
  const uncollectedPool = [...new Set([...directPool, ...regionPool, ...seasonalLead, ...CHINA_POSTCARD_IDS])].filter(id => !ownedSet.has(id));
  const topCandidates = (uncollectedPool.length ? uncollectedPool : [...new Set([...directPool, ...regionPool, ...seasonalLead])]).slice(0, 12);

  // Tally top favored regions among carried items + seasonal candidates
  const regWeights = new Map();
  for (const r of biasedRegions) {
    regWeights.set(r, (regWeights.get(r) || 0) + 6);
  }
  for (const id of directPool) {
    const r = POSTCARD_POOL[id]?.chinaRegion;
    if (r) regWeights.set(r, (regWeights.get(r) || 0) + (ownedSet.has(id) ? 1 : 3.5));
  }
  for (const id of seasonalLead) {
    const r = POSTCARD_POOL[id]?.chinaRegion;
    if (r) regWeights.set(r, (regWeights.get(r) || 0) + (ownedSet.has(id) ? 0.4 : 1.2));
  }
  const regions = [...regWeights.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([id]) => {
      const regItems = stats.items.filter(it => it.tpl.chinaRegion === id);
      return {
        id,
        label: CHINA_REGION_MILESTONES[id]?.regionLabel || REGION_LABEL_MAP[id] || id,
        unseenCount: regItems.filter(it => !it.collected).length,
        total: regItems.length,
      };
    });

  const previewCities = topCandidates.slice(0, 3).map(id => {
    const t = POSTCARD_POOL[id];
    return `${t.city}·${t.title}`;
  });

  // Dynamic synergy hint for any of the 14 foods!
  let dynamicHint = '';
  if (!food) {
    dynamicHint = `当前未放口粮（轻装溜达不带回风物），加上口粮可解锁更多羁绊与隐藏搭配`;
  } else if (!tool) {
    const matchingSyns = SYNERGIES.filter(s => s.food === food.id && s.tool && ITEMS[s.tool]);
    if (matchingSyns.length) {
      const tips = matchingSyns.slice(0, 2).map(s => {
        const dest = POSTCARD_POOL[s.cardId];
        return `配「${ITEMS[s.tool].name}」易去${dest?.city || dest?.title || '秘境'}`;
      });
      dynamicHint = tips.join('，');
    } else {
      dynamicHint = '添一件器物或心愿信物可锁定隐藏目的地';
    }
  } else {
    dynamicHint = `${cal.seasonLabel}顺风行囊已就绪，可能寄回：${previewCities.slice(0, 2).join('、')}`;
  }

  return {
    mode: food ? 'forecast' : 'light_stroll',
    durationLabel,
    headline: !food
      ? `轻装溜达 · 偏往${regions.slice(0, 2).map(r => r.label).join(' / ') || '附近城邦'}`
      : regions.length
        ? `本趟易去：${regions.slice(0, 2).map(r => r.label).join(' / ')}`
        : `${cal.seasonLabel}自由漫游华夏`,
    regions,
    previewCities,
    hintTip: dynamicHint,
  };
}

/** 新手前 3 分钟非阻塞轻气泡引导（零黑幕遮罩、可随时点 × 收起） */
export function getOnboardingCue(state) {
  if (!state || state.onboardingDismissed) return null;
  if (state.reunion && !state.reunion.claimed) return null;
  if ((state.dustLevel || 0) > 0.15) return null;

  const sillPortions = getSillPortions(state);
  if (sillPortions > 0 && (state.trips || 0) === 0 && !state.onboardingSteps?.sill) {
    return {
      step: 1,
      total: 4,
      target: 'sill',
      ctaLabel: '收小鱼干',
      text: '窗台晒好了香酥小鱼干，先点一下收进小兜吧',
    };
  }

  const undeveloped = (state.postcards || []).find(c => !c.developed && POSTCARD_POOL[c.templateId]?.isChina);
  if (undeveloped) {
    const title = POSTCARD_POOL[undeveloped.templateId]?.city || '西湖';
    return {
      step: 2,
      total: 4,
      target: 'mailbox',
      ctaLabel: '去显影',
      text: `信箱里有一张${title}明信片，24 片显影即可解锁大图开房！`,
    };
  }

  if (state.status === 'home' && (state.trips || 0) === 0) {
    return {
      step: 3,
      total: 4,
      target: 'bag',
      ctaLabel: '装行囊',
      text: '给团子装份口粮和器物，送她踏上第一趟华夏之旅吧',
    };
  }

  if ((state.gacha?.total || 0) === 0 && (state.tickets || 0) > 0) {
    return {
      step: 4,
      total: 4,
      target: 'gacha',
      ctaLabel: '去摇奖',
      text: `手头有 ${state.tickets} 张旅途副券，点右上摇奖匣抽件小窝摆件吧`,
    };
  }

  return null;
}

/** 手动收起新手轻气泡引导 */
export function dismissOnboarding(prevState) {
  if (!prevState || prevState.onboardingDismissed) return prevState;
  const state = structuredClone(prevState);
  state.onboardingDismissed = true;
  return state;
}

/** 玩家行为：手动切换小窝实景场景（null / 'auto' 恢复随四季节气自动变化） */
export function setSceneOverride(prevState, sceneId) {
  const state = structuredClone(prevState);
  if (!sceneId || sceneId === 'auto' || !ROOM_SCENE_MAP[sceneId]) {
    state.sceneOverride = null;
  } else {
    state.sceneOverride = sceneId;
  }
  return state;
}

/** 计算派生视图：主导性格、房间演化阶段、有效场景与天气、未读数等 */
export function getDerivedView(state) {
  const cal = getCalendarInfo(state.now);
  const daysTogether = Math.max(1, Math.floor((state.now - state.startedAt) / DAY) + 1);
  const isEvolvedRoom = daysTogether >= 14 || state.souvenirs.length >= 2 || state.apangHouseguest || cal.season === 'winter';
  const hasPendingReunion = Boolean(state.reunion && !state.reunion.claimed);

  // 智能解析当前实景场景：优先手动选定 -> 其次手动气候 -> 其次真实公历四季与演化阶段
  let activeSceneId = null;
  if (state.sceneOverride && ROOM_SCENE_MAP[state.sceneOverride]) {
    activeSceneId = state.sceneOverride;
  } else if (state.weatherOverride) {
    activeSceneId = {
      sakura: 'spring-sakura',
      rain: 'rainy-alley',
      firefly: 'summer-firefly',
      snow: 'winter-snow',
      autumn: 'autumn-day',
    }[state.weatherOverride] || 'autumn-day';
  } else if (hasPendingReunion || cal.season === 'winter') {
    activeSceneId = 'winter-snow';
  } else if (cal.season === 'spring') {
    activeSceneId = cal.defaultWeather === 'rain' ? 'rainy-alley' : 'spring-sakura';
  } else if (cal.season === 'summer') {
    activeSceneId = cal.isNight || cal.defaultWeather === 'firefly' ? 'summer-firefly' : 'sunset-veranda';
  } else if (cal.defaultWeather === 'rain') {
    activeSceneId = 'rainy-alley';
  } else if (isEvolvedRoom) {
    activeSceneId = 'winter-snow';
  } else {
    activeSceneId = 'autumn-day';
  }

  const activeScene = ROOM_SCENE_MAP[activeSceneId] || ROOM_SCENE_MAP['autumn-day'];
  const weather = state.weatherOverride || (state.sceneOverride ? activeScene.defaultWeather : cal.defaultWeather);

  // 主导气质（用于手盖红泥印章，摒弃冰冷百分比）
  const entries = Object.entries(state.traits);
  entries.sort((a, b) => b[1] - a[1]);
  const topTrait = entries[0]?.[0] || 'town';
  const personality = PERSONALITIES[topTrait] || PERSONALITIES.town;

  const unreadPostcards = state.postcards.filter(c => !c.read || !c.developed).length;
  const unreadLetters = state.letters.filter(l => !l.chosenReplyId).length;

  const plantStageLabel =
    state.plantGrowth >= 90 ? '垂蔓已开冬花'
      : state.plantGrowth >= 60 ? '青藤爬上窗格'
        : state.plantGrowth >= 30 ? '抽出嫩绿新枝'
          : '双叶时光小苗';

  return {
    cal,
    daysTogether,
    isEvolvedRoom,
    activeSceneId,
    activeScene,
    weather,
    personality,
    sillPortions: getSillPortions(state),
    unreadPostcards,
    unreadLetters,
    unreadTotal: unreadPostcards + unreadLetters,
    plantStageLabel,
    synergy: matchSynergy(state.pack),
    hasPendingReunion,
  };
}
