// 「团子去旅行 2.0」独立全屏异形咬合拼图台引擎（24 片默认显影 / 解锁 48 片进阶挑战）
// 采用与《拼图小窝》主游戏 lib/puzzle-engine.ts 完全一致的三次贝塞尔凹凸咬合曲线！
// 支持：桌面散块相邻互吸编组、手机托盘竖滑防误触、断点自动保存与跨屏分辨率续拼、轻震动反馈

export const PUZZLE_TIERS = {
  24: { count: 24, cols: 6, rows: 4, label: '24 片显影', rewardCoins: 30, rewardTickets: 1 },
  48: { count: 48, cols: 8, rows: 6, label: '48 片进阶', rewardCoins: 50, rewardTickets: 1 },
};

const WORKBENCH_IMAGE_CACHE = new Map();
function rememberCachedImage(url, image) {
  if (!url || !image) return;
  if (WORKBENCH_IMAGE_CACHE.size >= 12) {
    const oldest = WORKBENCH_IMAGE_CACHE.keys().next().value;
    if (oldest) WORKBENCH_IMAGE_CACHE.delete(oldest);
  }
  WORKBENCH_IMAGE_CACHE.set(url, image);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 生成完全互锁的异形拼图拓扑（相邻边严格正负互补） */
export function buildJigsawPieces(cols, rows, seed) {
  const rand = mulberry32(seed);
  const pieces = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const id = row * cols + col;
      const top = row === 0 ? 0 : -pieces[id - cols].edges[2];
      const right = col === cols - 1 ? 0 : (rand() > 0.5 ? 1 : -1);
      const bottom = row === rows - 1 ? 0 : (rand() > 0.5 ? 1 : -1);
      const left = col === 0 ? 0 : -pieces[id - 1].edges[1];
      pieces.push({
        id,
        row,
        col,
        border: row === 0 || col === 0 || row === rows - 1 || col === cols - 1,
        edges: [top, right, bottom, left],
      });
    }
  }
  return pieces;
}

/**
 * 纯函数：区分手机端底部托盘「列表滚动」与「上拖取块」意图，避免浏览托盘时误扯拼块
 * @returns {'scroll' | 'lift' | 'pending'}
 */
export function classifyTrayGesture({
  pointerType = 'touch',
  dx = 0,
  dy = 0,
  scrollDelta = 0,
  clientY = 0,
  trayTop = 0,
  trayCanScroll = true,
}) {
  if (pointerType === 'mouse') {
    return Math.hypot(dx, dy) >= 4 ? 'lift' : 'pending';
  }
  // 托盘容器已经发生原生滚动 -> 明确判定为浏览托盘，绝不误取块
  if (Math.abs(scrollDelta) >= 4) return 'scroll';
  // 向下拖或近水平滑动且托盘可滚 -> 交给原生滚动
  if (trayCanScroll && dy >= 10 && Math.abs(dy) >= Math.abs(dx) * 0.9) return 'scroll';
  // 手指已经拖出托盘上沿进入画布区 -> 立刻起块
  if (clientY < trayTop + 6 && dy <= -8) return 'lift';
  // 明显向正上方拖出（且托盘未滚动） -> 起块
  if (dy <= -14 && -dy >= Math.abs(dx) * 1.15) return 'lift';
  // 托盘无需滚动时（剩余块很少一屏装下），轻微拖动也可直接起块
  if (!trayCanScroll && Math.hypot(dx, dy) >= 10) return 'lift';
  return 'pending';
}

/**
 * 纯函数：检测桌面上松散编组与其它桌面相邻拼块之间的互吸合并机会
 * @returns {{ movingPiece: object, anchorPiece: object, shiftX: number, shiftY: number, seamX: number, seamY: number } | null}
 */
export function findClusterMerge(members, allPieces, pw, ph, snapTol) {
  if (!members || !members.length) return null;
  const movingGroupId = members[0].groupId;
  let best = null;
  let bestDist = Infinity;

  for (const a of members) {
    for (const b of allPieces) {
      if (b.zone !== 'table' || b.groupId === movingGroupId) continue;
      const dRow = a.row - b.row;
      const dCol = a.col - b.col;
      if (Math.abs(dRow) + Math.abs(dCol) !== 1) continue;
      const expectedAx = b.x + dCol * pw;
      const expectedAy = b.y + dRow * ph;
      const dist = Math.hypot(a.x - expectedAx, a.y - expectedAy);
      if (dist <= snapTol && dist < bestDist) {
        bestDist = dist;
        best = {
          movingPiece: a,
          anchorPiece: b,
          shiftX: expectedAx - a.x,
          shiftY: expectedAy - a.y,
          seamX: b.x + (dCol === 1 ? pw : dCol === -1 ? 0 : pw * 0.5),
          seamY: b.y + (dRow === 1 ? ph : dRow === -1 ? 0 : ph * 0.5),
        };
      }
    }
  }
  return best;
}

/** 绘制与主游戏 lib/puzzle-engine.ts 同源的圆润凹凸咬合路径 */
export function traceJigsawPath(ctx, edges, ox, oy, pw, ph) {
  const d = Math.min(pw, ph) * 0.23;
  const sides = [
    [0, 0, pw, 0, 0, -1],
    [pw, 0, 0, ph, 1, 0],
    [pw, ph, -pw, 0, 0, 1],
    [0, ph, 0, -ph, -1, 0],
  ];
  ctx.beginPath();
  ctx.moveTo(ox, oy);
  for (let i = 0; i < 4; i++) {
    const [sx, sy, tx, ty, nx, ny] = sides[i];
    const sign = edges[i];
    const px = (t, v) => ox + sx + tx * t + nx * d * v * sign;
    const py = (t, v) => oy + sy + ty * t + ny * d * v * sign;
    if (!sign) {
      ctx.lineTo(px(1, 0), py(1, 0));
    } else {
      ctx.lineTo(px(0.32, 0), py(0.32, 0));
      ctx.bezierCurveTo(px(0.40, 0), py(0.40, 0), px(0.44, 0), py(0.44, 0), px(0.42, 0.16), py(0.42, 0.16));
      ctx.bezierCurveTo(px(0.30, 0.70), py(0.30, 0.70), px(0.36, 1.0), py(0.36, 1.0), px(0.50, 1.0), py(0.50, 1.0));
      ctx.bezierCurveTo(px(0.64, 1.0), py(0.64, 1.0), px(0.70, 0.70), py(0.70, 0.70), px(0.58, 0.16), py(0.58, 0.16));
      ctx.bezierCurveTo(px(0.56, 0), py(0.56, 0), px(0.60, 0), py(0.60, 0), px(0.68, 0), py(0.68, 0));
      ctx.lineTo(px(1, 0), py(1, 0));
    }
  }
  ctx.closePath();
}

/**
 * 挂载独立全屏异形拼图工作台
 * 支持：真实拖拽吸附、桌面散块相邻互吸编组、手机端托盘防误触、断点自动保存与续拼、仅看边角、提示归位、轻震动
 */
export function mountWorkbenchPuzzle({
  canvas,
  trayEl,
  imageSrc,
  fallbackSrc = '',
  seedKey = 'default',
  cols = 6,
  rows = 4,
  initialProgress = null,
  onSnap,
  onGroupSnap,
  onLift,
  onProgress,
  onStateChange,
  onComplete,
}) {
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const total = cols * rows;
  const seed = hashString(`${seedKey}:${cols}x${rows}`);
  const topo = buildJigsawPieces(cols, rows, seed);

  // 画布逻辑尺寸（贴合 390px 竖屏舞台，最大视野给 3:2 明信片画框）
  let stageW = 390;
  let stageH = 446;
  let board = { x: 15, y: 86, w: 360, h: 240 };
  let pw = board.w / cols;
  let ph = board.h / rows;
  let tabPad = Math.ceil(Math.min(pw, ph) * 0.28) + 4;

  let img = null;
  let imgReady = false;
  let spriteCache = new Map();
  let ghostOpacity = 0; // 不显示透视底图，仅保留淡雅咬合线底纹
  let edgeOnly = false;
  let solved = false;
  let destroyed = false;
  let rafId = 0;

  // 状态：每块拼图位于 'tray' | 'table' | 'locked'，同编组散块共享 groupId
  const rng = mulberry32(seed ^ 0x9E3779B9);
  const shuffledIds = topo.map(p => p.id);
  for (let i = shuffledIds.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffledIds[i], shuffledIds[j]] = [shuffledIds[j], shuffledIds[i]];
  }

  const pieces = topo.map(p => ({
    ...p,
    zone: 'tray', // 'tray' | 'table' | 'locked'
    groupId: p.id,
    x: 0,
    y: 0,
    z: 0,
  }));
  let zCounter = 1;
  // drag: { groupId, members, anchorPiece, pointerId, pointerStartX, pointerStartY, startPositions: Map<id,{x,y}>, fromTray, moved }
  let drag = null;
  // pendingTray: { piece, el, pointerId, pointerType, startX, startY, startScrollTop, holdTimer }
  let pendingTray = null;
  let flashes = []; // { x, y, w, h, edges, startedAt }
  let sparkles = []; // { x, y, vx, vy, life, maxLife, size }
  let flying = []; // { piece, sx, sy, ex, ey, startedAt, duration }

  function getGroupMembers(groupId) {
    return pieces.filter(p => p.zone === 'table' && p.groupId === groupId);
  }

  function clampClusterToCanvas(members) {
    if (!members.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const m of members) {
      if (m.x < minX) minX = m.x;
      if (m.y < minY) minY = m.y;
      if (m.x + pw > maxX) maxX = m.x + pw;
      if (m.y + ph > maxY) maxY = m.y + ph;
    }
    let dx = 0;
    let dy = 0;
    if (minX < 6) dx = 6 - minX;
    else if (maxX > stageW - 6) dx = (stageW - 6) - maxX;
    if (minY < 6) dy = 6 - minY;
    else if (maxY > stageH - 6) dy = (stageH - 6) - maxY;
    if (dx !== 0 || dy !== 0) {
      for (const m of members) {
        m.x += dx;
        m.y += dy;
      }
    }
  }

  function exportProgressSnapshot() {
    const lockedIds = [];
    const tablePieces = [];
    for (const p of pieces) {
      if (p.zone === 'locked') {
        lockedIds.push(p.id);
      } else if (p.zone === 'table') {
        tablePieces.push({
          id: p.id,
          rx: Math.round(((p.x - board.x) / pw) * 1000) / 1000,
          ry: Math.round(((p.y - board.y) / ph) * 1000) / 1000,
          groupId: p.groupId,
        });
      }
    }
    return { lockedIds, tablePieces, solved };
  }

  function emitStateChange() {
    if (destroyed) return;
    onStateChange?.(exportProgressSnapshot());
  }

  function applyInitialProgress(progress) {
    if (!progress || typeof progress !== 'object') return;
    const lockedSet = new Set(Array.isArray(progress.lockedIds) ? progress.lockedIds : []);
    for (const p of pieces) {
      if (lockedSet.has(p.id)) {
        p.zone = 'locked';
        p.groupId = p.id;
        p.x = board.x + p.col * pw;
        p.y = board.y + p.row * ph;
      }
    }
    const tableList = Array.isArray(progress.tablePieces) ? progress.tablePieces : [];
    const restoredGroups = new Map();
    for (const item of tableList) {
      if (!item || typeof item.id !== 'number') continue;
      const p = pieces[item.id];
      if (!p || p.zone === 'locked') continue;
      const rx = Number(item.rx);
      const ry = Number(item.ry);
      if (!Number.isFinite(rx) || !Number.isFinite(ry)) continue;
      p.zone = 'table';
      p.x = board.x + rx * pw;
      p.y = board.y + ry * ph;
      p.groupId = Number.isInteger(item.groupId) ? item.groupId : p.id;
      p.z = ++zCounter;
      if (!restoredGroups.has(p.groupId)) restoredGroups.set(p.groupId, []);
      restoredGroups.get(p.groupId).push(p);
    }
    for (const members of restoredGroups.values()) {
      // 统一按首块校准编组内相对间距，确保跨分辨率恢复依然严丝合缝
      const root = members[0];
      for (let i = 1; i < members.length; i++) {
        const m = members[i];
        m.x = root.x + (m.col - root.col) * pw;
        m.y = root.y + (m.row - root.row) * ph;
      }
      clampClusterToCanvas(members);
    }
    if (lockedCount() === total) solved = true;
  }

  function recomputeLayout() {
    const prevBoard = { ...board };
    const prevPw = pw;
    const prevPh = ph;
    const rect = canvas.parentElement?.getBoundingClientRect();
    stageW = Math.max(320, Math.round(rect?.width || 390));
    stageH = Math.max(340, Math.round(rect?.height || 446));
    canvas.width = Math.round(stageW * dpr);
    canvas.height = Math.round(stageH * dpr);
    canvas.style.width = `${stageW}px`;
    canvas.style.height = `${stageH}px`;

    const maxW = stageW - 26;
    const maxH = stageH - 118;
    // 严格保持 3:2 明信片比例（6×4 与 8×6 恰好均为 3:2！）
    const finalW = Math.min(maxW, Math.round(maxH * 1.5));
    const finalH = Math.round(finalW * (2 / 3));
    board = {
      x: Math.round((stageW - finalW) / 2),
      y: Math.round((stageH - finalH) / 2) - 8,
      w: finalW,
      h: finalH,
    };
    pw = board.w / cols;
    ph = board.h / rows;
    tabPad = Math.ceil(Math.min(pw, ph) * 0.28) + 4;

    // 同步已锁定块与桌面散块坐标（按比例缩放以保持编组严丝合缝）
    for (const p of pieces) {
      if (p.zone === 'locked') {
        p.x = board.x + p.col * pw;
        p.y = board.y + p.row * ph;
      } else if (p.zone === 'table' && prevPw > 0 && prevPh > 0) {
        p.x = board.x + ((p.x - prevBoard.x) / prevPw) * pw;
        p.y = board.y + ((p.y - prevBoard.y) / prevPh) * ph;
      }
    }
    if (imgReady) buildPieceSprites();
  }

  function buildPieceSprites() {
    spriteCache.clear();
    const cw = Math.ceil((pw + tabPad * 2) * dpr);
    const ch = Math.ceil((ph + tabPad * 2) * dpr);

    for (const p of pieces) {
      const c = document.createElement('canvas');
      c.width = cw;
      c.height = ch;
      const g = c.getContext('2d');
      g.scale(dpr, dpr);

      g.save();
      traceJigsawPath(g, p.edges, tabPad, tabPad, pw, ph);
      g.clip();
      const drawX = tabPad - p.col * pw;
      const drawY = tabPad - p.row * ph;
      g.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, drawX, drawY, board.w, board.h);

      // 立体纸板微高光与内阴影，带来真实厚木卡纸手感
      g.strokeStyle = 'rgba(255, 248, 232, 0.42)';
      g.lineWidth = 1.6;
      traceJigsawPath(g, p.edges, tabPad + 0.6, tabPad + 0.6, pw, ph);
      g.stroke();
      g.restore();

      g.strokeStyle = 'rgba(66, 39, 22, 0.56)';
      g.lineWidth = 1.05;
      traceJigsawPath(g, p.edges, tabPad, tabPad, pw, ph);
      g.stroke();

      spriteCache.set(p.id, c);
    }
  }

  function spawnSnapBurst(cx, cy, count = 14) {
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const spd = 28 + Math.random() * 68;
      sparkles.push({
        x: cx,
        y: cy,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0,
        maxLife: 0.48 + Math.random() * 0.34,
        size: 3.5 + Math.random() * 3.5,
      });
    }
  }

  function lockedCount() {
    return pieces.filter(p => p.zone === 'locked').length;
  }

  function notifyProgress() {
    onProgress?.(lockedCount(), total);
  }

  function lockPiecesBatch(targetList, silent = false) {
    if (!targetList.length) return;
    const nowTs = performance.now();
    for (const p of targetList) {
      p.zone = 'locked';
      p.groupId = p.id;
      p.x = board.x + p.col * pw;
      p.y = board.y + p.row * ph;
      flashes.push({
        x: p.x,
        y: p.y,
        w: pw,
        h: ph,
        edges: p.edges,
        startedAt: nowTs,
      });
      spawnSnapBurst(p.x + pw * 0.5, p.y + ph * 0.5, targetList.length > 1 ? 8 : 12);
    }
    if (!silent) onSnap?.(targetList.length);
    renderTray();
    notifyProgress();
    emitStateChange();

    if (!solved && lockedCount() === total) {
      solved = true;
      spawnSnapBurst(board.x + board.w * 0.5, board.y + board.h * 0.5, 28);
      setTimeout(() => {
        if (!destroyed) onComplete?.();
      }, 520);
    }
  }

  function lockPiece(p, silent = false) {
    lockPiecesBatch([p], silent);
  }

  function clearPendingTray() {
    if (!pendingTray) return;
    clearTimeout(pendingTray.holdTimer);
    pendingTray.el?.classList.remove('lifting');
    pendingTray = null;
  }

  function beginDragFromTray(p, clientX, clientY, pointerId) {
    const rect = canvas.getBoundingClientRect();
    const cx = clientX - rect.left;
    const cy = clientY - rect.top;
    p.zone = 'table';
    p.groupId = p.id;
    p.z = ++zCounter;
    // 拖拽起点在指尖上方微偏，避免手指遮挡拼图块
    p.x = cx - pw * 0.5;
    p.y = Math.min(cy - ph * 0.65, stageH - ph * 0.55);
    const startPositions = new Map([[p.id, { x: p.x, y: p.y }]]);
    drag = {
      groupId: p.groupId,
      members: [p],
      anchorPiece: p,
      pointerId,
      pointerStartX: clientX,
      pointerStartY: clientY,
      startPositions,
      fromTray: true,
      moved: true,
    };
    trayEl?.classList.add('dragging-out');
    onLift?.();
    renderTray();
  }

  function placeTrayPieceOnDesk(p) {
    p.zone = 'table';
    p.groupId = p.id;
    p.z = ++zCounter;
    p.x = Math.max(12, Math.min(stageW - pw - 12, board.x + rng() * Math.max(12, board.w - pw)));
    p.y = stageH - ph - 12;
    onLift?.();
    renderTray();
    emitStateChange();
  }

  /** 渲染底部木托盘中的真实凹凸异形拼图块 */
  function renderTray() {
    if (!trayEl) return;
    const prevScroll = trayEl.scrollTop;
    const inTray = shuffledIds
      .map(id => pieces[id])
      .filter(p => p.zone === 'tray' && (!edgeOnly || p.border));

    if (!inTray.length) {
      trayEl.innerHTML = `<div class="wb-tray-empty">${
        lockedCount() === total
          ? '全部拼图块已归位！'
          : edgeOnly
            ? '所有边角块已取出，关闭「仅看边角」继续拼中间块吧'
            : '托盘已空，把桌面上的散片拼回画框吧'
      }</div>`;
      return;
    }

    trayEl.innerHTML = '';
    const thumbSize = cols >= 8 ? 58 : 66;
    for (const p of inTray) {
      const btn = document.createElement('div');
      btn.className = `wb-tray-cell${p.border ? ' is-border' : ''}`;
      btn.dataset.pieceId = String(p.id);

      const tc = document.createElement('canvas');
      tc.width = Math.round(thumbSize * dpr);
      tc.height = Math.round(thumbSize * dpr);
      tc.style.width = `${thumbSize}px`;
      tc.style.height = `${thumbSize}px`;
      const tg = tc.getContext('2d');
      tg.scale(dpr, dpr);

      const sp = spriteCache.get(p.id);
      if (sp) {
        const spW = pw + tabPad * 2;
        const spH = ph + tabPad * 2;
        const scale = Math.min((thumbSize - 6) / spW, (thumbSize - 6) / spH);
        const dw = spW * scale;
        const dh = spH * scale;
        tg.shadowColor = 'rgba(34, 18, 8, 0.35)';
        tg.shadowBlur = 4;
        tg.shadowOffsetY = 2;
        tg.drawImage(sp, (thumbSize - dw) / 2, (thumbSize - dh) / 2, dw, dh);
      }

      btn.appendChild(tc);
      btn.addEventListener('pointerdown', (e) => {
        if (solved || !imgReady || drag) return;
        clearPendingTray();
        const isMouse = e.pointerType === 'mouse';
        if (isMouse) {
          // 桌面鼠标即时响应，丝滑顺手
          e.preventDefault();
          const rect = canvas.getBoundingClientRect();
          const cx = e.clientX - rect.left;
          const cy = e.clientY - rect.top;
          p.zone = 'table';
          p.groupId = p.id;
          p.z = ++zCounter;
          p.x = cx - pw * 0.5;
          p.y = Math.min(cy - ph * 0.65, stageH - ph * 0.6);
          drag = {
            groupId: p.groupId,
            members: [p],
            anchorPiece: p,
            pointerId: e.pointerId,
            pointerStartX: e.clientX,
            pointerStartY: e.clientY,
            startPositions: new Map([[p.id, { x: p.x, y: p.y }]]),
            fromTray: true,
            moved: false,
          };
          renderTray();
          return;
        }
        // 手机触摸端：先进入待判定态（不 preventDefault），竖向滑动自然滚托盘，上拖或轻按 220ms 才起块！
        const startScrollTop = trayEl.scrollTop;
        const holdTimer = setTimeout(() => {
          if (!pendingTray || pendingTray.pointerId !== e.pointerId) return;
          if (Math.abs(trayEl.scrollTop - pendingTray.startScrollTop) >= 4) {
            clearPendingTray();
            return;
          }
          const pt = pendingTray;
          clearPendingTray();
          beginDragFromTray(pt.piece, pt.lastX, pt.lastY, pt.pointerId);
        }, 220);
        btn.classList.add('lifting');
        pendingTray = {
          piece: p,
          el: btn,
          pointerId: e.pointerId,
          pointerType: e.pointerType || 'touch',
          startX: e.clientX,
          startY: e.clientY,
          lastX: e.clientX,
          lastY: e.clientY,
          startScrollTop,
          holdTimer,
        };
      });
      trayEl.appendChild(btn);
    }
    trayEl.scrollTop = prevScroll;
  }

  function hitTablePiece(cx, cy) {
    const tablePieces = pieces
      .filter(p => p.zone === 'table')
      .sort((a, b) => b.z - a.z);
    for (const p of tablePieces) {
      if (cx >= p.x - tabPad * 0.5 && cx <= p.x + pw + tabPad * 0.5 && cy >= p.y - tabPad * 0.5 && cy <= p.y + ph + tabPad * 0.5) {
        return p;
      }
    }
    return null;
  }

  function onCanvasPointerDown(e) {
    if (solved || !imgReady) return;
    clearPendingTray();
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const hit = hitTablePiece(cx, cy);
    if (!hit) return;
    e.preventDefault();
    const members = getGroupMembers(hit.groupId);
    const nextZ = ++zCounter;
    const startPositions = new Map();
    for (const m of members) {
      m.z = nextZ;
      startPositions.set(m.id, { x: m.x, y: m.y });
    }
    drag = {
      groupId: hit.groupId,
      members,
      anchorPiece: hit,
      pointerId: e.pointerId,
      pointerStartX: e.clientX,
      pointerStartY: e.clientY,
      startPositions,
      fromTray: false,
      moved: false,
    };
  }

  function onWindowPointerMove(e) {
    if (pendingTray && e.pointerId === pendingTray.pointerId) {
      pendingTray.lastX = e.clientX;
      pendingTray.lastY = e.clientY;
      const trayRect = trayEl?.getBoundingClientRect();
      const trayCanScroll = Boolean(trayEl && trayEl.scrollHeight > trayEl.clientHeight + 4);
      const verdict = classifyTrayGesture({
        pointerType: pendingTray.pointerType,
        dx: e.clientX - pendingTray.startX,
        dy: e.clientY - pendingTray.startY,
        scrollDelta: (trayEl?.scrollTop || 0) - pendingTray.startScrollTop,
        clientY: e.clientY,
        trayTop: trayRect ? trayRect.top : 0,
        trayCanScroll,
      });
      if (verdict === 'scroll') {
        clearPendingTray();
        return;
      }
      if (verdict === 'lift') {
        const pt = pendingTray;
        clearPendingTray();
        e.preventDefault?.();
        beginDragFromTray(pt.piece, e.clientX, e.clientY, pt.pointerId);
      }
      return;
    }

    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.pointerStartX;
    const dy = e.clientY - drag.pointerStartY;
    if (Math.hypot(dx, dy) > 6) {
      drag.moved = true;
    }
    if (drag.fromTray && drag.members.length === 1) {
      const rect = canvas.getBoundingClientRect();
      const p = drag.anchorPiece;
      p.x = (e.clientX - rect.left) - pw * 0.5;
      p.y = (e.clientY - rect.top) - ph * 0.65;
    } else {
      for (const m of drag.members) {
        const origin = drag.startPositions.get(m.id);
        if (!origin) continue;
        m.x = origin.x + dx;
        m.y = origin.y + dy;
      }
    }
  }

  function onWindowPointerUp(e) {
    if (pendingTray && e.pointerId === pendingTray.pointerId) {
      const pt = pendingTray;
      const moved = Math.hypot(e.clientX - pt.startX, e.clientY - pt.startY);
      const scrolled = Math.abs((trayEl?.scrollTop || 0) - pt.startScrollTop);
      clearPendingTray();
      // 轻点托盘块（未拖动且未滚动）：温和放到桌面下方空白处
      if (e.type !== 'pointercancel' && moved < 9 && scrolled < 4 && pt.piece.zone === 'tray') {
        placeTrayPieceOnDesk(pt.piece);
      }
      return;
    }

    if (!drag || e.pointerId !== drag.pointerId) return;
    const { members, anchorPiece, fromTray, moved } = drag;
    drag = null;
    trayEl?.classList.remove('dragging-out');

    // 鼠标轻点托盘块（未拖动）：放到桌面下方空白处方便观察
    if (fromTray && !moved && members.length === 1) {
      const p = members[0];
      p.x = Math.max(12, Math.min(stageW - pw - 12, board.x + rng() * Math.max(12, board.w - pw)));
      p.y = stageH - ph - 12;
      emitStateChange();
      return;
    }

    // 单块拖回底部托盘区域时收回托盘（已拼好的多块编组保留在桌面避免误拆）
    const rect = canvas.getBoundingClientRect();
    const cy = e.clientY - rect.top;
    if (members.length === 1 && cy > stageH + 8) {
      const p = members[0];
      p.zone = 'tray';
      p.groupId = p.id;
      renderTray();
      emitStateChange();
      return;
    }

    // 1. 画框格位磁吸判定（整个编组一同丝滑归位！）
    const boardSnapTol = Math.min(pw, ph) * 0.44;
    const anchorTargetX = board.x + anchorPiece.col * pw;
    const anchorTargetY = board.y + anchorPiece.row * ph;
    if (Math.hypot(anchorPiece.x - anchorTargetX, anchorPiece.y - anchorTargetY) <= boardSnapTol) {
      lockPiecesBatch(members);
      return;
    }

    // 2. 桌面散块相邻互吸编组（支持一次落下连吸多块！）
    let activeMembers = members;
    let mergedAny = false;
    const neighborSnapTol = Math.min(pw, ph) * 0.36;
    for (let pass = 0; pass < 4; pass++) {
      const match = findClusterMerge(activeMembers, pieces, pw, ph, neighborSnapTol);
      if (!match) break;
      const targetGroupId = match.anchorPiece.groupId;
      const nextZ = ++zCounter;
      for (const m of activeMembers) {
        m.x += match.shiftX;
        m.y += match.shiftY;
        m.groupId = targetGroupId;
        m.z = nextZ;
      }
      const combined = getGroupMembers(targetGroupId);
      for (const m of combined) m.z = nextZ;
      const nowTs = performance.now();
      flashes.push({
        x: match.movingPiece.x,
        y: match.movingPiece.y,
        w: pw,
        h: ph,
        edges: match.movingPiece.edges,
        startedAt: nowTs,
      });
      flashes.push({
        x: match.anchorPiece.x,
        y: match.anchorPiece.y,
        w: pw,
        h: ph,
        edges: match.anchorPiece.edges,
        startedAt: nowTs,
      });
      spawnSnapBurst(match.seamX, match.seamY, 10);
      activeMembers = combined;
      mergedAny = true;
    }

    // 若合并后正好贴合画框格位，顺势直接整组归位！
    if (mergedAny) {
      const m0 = activeMembers[0];
      if (Math.hypot(m0.x - (board.x + m0.col * pw), m0.y - (board.y + m0.row * ph)) <= boardSnapTol) {
        lockPiecesBatch(activeMembers);
        return;
      }
      clampClusterToCanvas(activeMembers);
      onGroupSnap?.(activeMembers.length);
      emitStateChange();
      return;
    }

    // 留在工作台桌面内（整组刚体限幅，绝不破坏内部接缝）
    clampClusterToCanvas(activeMembers);
    emitStateChange();
  }

  function onTrayScroll() {
    if (pendingTray && Math.abs((trayEl?.scrollTop || 0) - pendingTray.startScrollTop) >= 4) {
      clearPendingTray();
    }
  }

  canvas.addEventListener('pointerdown', onCanvasPointerDown);
  trayEl?.addEventListener('scroll', onTrayScroll, { passive: true });
  window.addEventListener('pointermove', onWindowPointerMove, { passive: false });
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('pointercancel', onWindowPointerUp);

  let lastFrame = performance.now();
  function renderLoop(now) {
    if (destroyed) return;
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;

    // 更新飞行提示块
    for (let i = flying.length - 1; i >= 0; i--) {
      const f = flying[i];
      const u = Math.min(1, (now - f.startedAt) / f.duration);
      const ease = 1 - Math.pow(1 - u, 3);
      f.piece.x = f.sx + (f.ex - f.sx) * ease;
      f.piece.y = f.sy + (f.ey - f.sy) * ease;
      if (u >= 1) {
        flying.splice(i, 1);
        lockPiece(f.piece);
      }
    }

    // 更新吸附粒子
    for (let i = sparkles.length - 1; i >= 0; i--) {
      const s = sparkles[i];
      s.life += dt;
      if (s.life >= s.maxLife) {
        sparkles.splice(i, 1);
        continue;
      }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vx *= 0.94;
      s.vy *= 0.94;
    }
    flashes = flashes.filter(f => now - f.startedAt < 520);

    // 开始绘制
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, stageW, stageH);

    // 1. 画框木底槽（暖胡桃木内嵌相框）
    ctx.save();
    ctx.shadowColor = 'rgba(20, 10, 4, 0.42)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = '#4e3120';
    ctx.beginPath();
    ctx.roundRect(board.x - 7, board.y - 7, board.w + 14, board.h + 14, 10);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = '#f3e7d1';
    ctx.fillRect(board.x, board.y, board.w, board.h);

    // 2. 底稿与极轻盈咬合参考线
    if (imgReady) {
      if (solved) {
        ctx.drawImage(img, board.x, board.y, board.w, board.h);
      } else {
        if (ghostOpacity > 0) {
          ctx.save();
          ctx.globalAlpha = ghostOpacity;
          ctx.drawImage(img, board.x, board.y, board.w, board.h);
          ctx.restore();
        }
        ctx.save();
        ctx.strokeStyle = 'rgba(128, 92, 62, 0.22)';
        ctx.lineWidth = 0.85;
        for (const p of pieces) {
          traceJigsawPath(ctx, p.edges, board.x + p.col * pw, board.y + p.row * ph, pw, ph);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 3. 已归位拼图块（未全解时逐片渲染，全解后融合无接缝！）
    if (imgReady && !solved) {
      for (const p of pieces) {
        if (p.zone !== 'locked') continue;
        const sp = spriteCache.get(p.id);
        if (sp) ctx.drawImage(sp, p.x - tabPad, p.y - tabPad, pw + tabPad * 2, ph + tabPad * 2);
      }
    }

    // 4. 吸附瞬间暖金高光闪烁
    for (const f of flashes) {
      const k = 1 - (now - f.startedAt) / 520;
      ctx.save();
      ctx.strokeStyle = `rgba(255, 226, 134, ${k * 0.95})`;
      ctx.lineWidth = 3 * k + 1;
      ctx.fillStyle = `rgba(255, 236, 168, ${k * 0.36})`;
      traceJigsawPath(ctx, f.edges, f.x, f.y, f.w, f.h);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 5. 桌面上自由摆放的未归位拼图块（按编组整体绘制，拖拽编组绕质心浮起保持接缝严丝合缝！）
    if (imgReady) {
      const loose = pieces.filter(p => p.zone === 'table');
      const byGroup = new Map();
      for (const p of loose) {
        if (!byGroup.has(p.groupId)) byGroup.set(p.groupId, []);
        byGroup.get(p.groupId).push(p);
      }
      const orderedGroups = [...byGroup.entries()].sort(([, a], [, b]) => {
        const za = Math.max(...a.map(x => x.z));
        const zb = Math.max(...b.map(x => x.z));
        return za - zb;
      });

      for (const [gid, groupMembers] of orderedGroups) {
        const isHeld = drag?.groupId === gid;
        ctx.save();
        if (isHeld) {
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (const m of groupMembers) {
            if (m.x < minX) minX = m.x;
            if (m.y < minY) minY = m.y;
            if (m.x + pw > maxX) maxX = m.x + pw;
            if (m.y + ph > maxY) maxY = m.y + ph;
          }
          const gcx = (minX + maxX) * 0.5;
          const gcy = (minY + maxY) * 0.5;
          const liftScale = groupMembers.length > 1 ? 1.04 : 1.08;
          ctx.translate(gcx, gcy);
          ctx.scale(liftScale, liftScale);
          ctx.translate(-gcx, -gcy);
          ctx.shadowColor = 'rgba(24, 12, 4, 0.50)';
          ctx.shadowBlur = 14;
          ctx.shadowOffsetY = 7;
        } else {
          ctx.shadowColor = 'rgba(24, 12, 4, 0.32)';
          ctx.shadowBlur = 6;
          ctx.shadowOffsetY = 3;
        }
        for (const p of groupMembers) {
          const sp = spriteCache.get(p.id);
          if (!sp) continue;
          ctx.drawImage(sp, p.x - tabPad, p.y - tabPad, pw + tabPad * 2, ph + tabPad * 2);
        }
        ctx.restore();
      }
    }

    // 6. 四芒星辉粒子
    for (const s of sparkles) {
      const k = 1 - s.life / s.maxLife;
      ctx.save();
      ctx.globalAlpha = Math.max(0, k);
      ctx.fillStyle = '#ffe394';
      ctx.translate(s.x, s.y);
      const r = s.size;
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.quadraticCurveTo(r * 0.2, -r * 0.2, r, 0);
      ctx.quadraticCurveTo(r * 0.2, r * 0.2, 0, r);
      ctx.quadraticCurveTo(-r * 0.2, r * 0.2, -r, 0);
      ctx.quadraticCurveTo(-r * 0.2, -r * 0.2, 0, -r);
      ctx.fill();
      ctx.restore();
    }

    if (!imgReady) {
      ctx.save();
      ctx.fillStyle = 'rgba(116, 74, 42, 0.72)';
      ctx.font = '600 13px "Noto Serif SC", "PingFang SC", serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('正在按需显影高清明信片……', board.x + board.w * 0.5, board.y + board.h * 0.5);
      ctx.restore();
    }

    ctx.restore();
    rafId = requestAnimationFrame(renderLoop);
  }

  // 初始化布局并恢复上次保存的断点进度
  recomputeLayout();
  applyInitialProgress(initialProgress);

  // 按需加载远程高清明信片原图（带内存缓存 + 本地缩略图兜底），构建异形切片缓存
  const onImageReady = (loadedImg, cacheKey) => {
    if (destroyed) return;
    img = loadedImg;
    if (cacheKey) rememberCachedImage(cacheKey, loadedImg);
    imgReady = true;
    buildPieceSprites();
    renderTray();
    notifyProgress();
  };
  const cachedImg = WORKBENCH_IMAGE_CACHE.get(imageSrc);
  if (cachedImg && cachedImg.complete && cachedImg.naturalWidth > 0) {
    onImageReady(cachedImg, null);
  } else {
    let triedFallback = false;
    const loader = new Image();
    loader.crossOrigin = 'anonymous';
    loader.onload = () => onImageReady(loader, triedFallback ? null : imageSrc);
    loader.onerror = () => {
      if (destroyed) return;
      if (!triedFallback && fallbackSrc && fallbackSrc !== imageSrc) {
        triedFallback = true;
        loader.src = fallbackSrc;
      }
    };
    loader.src = imageSrc;
  }
  rafId = requestAnimationFrame(renderLoop);

  /** 自动飞入归位 N 块（优先边角块，用于免费提示 / 激励视频提示） */
  function placeHintPieces(count = 1) {
    if (solved || !imgReady) return 0;
    const flyingSet = new Set(flying.map(f => f.piece.id));
    const heldSet = new Set(drag ? drag.members.map(m => m.id) : []);
    const candidates = pieces
      .filter(p => p.zone !== 'locked' && !flyingSet.has(p.id) && !heldSet.has(p.id))
      .sort((a, b) => Number(b.border) - Number(a.border));
    const picked = candidates.slice(0, count);
    picked.forEach((p, idx) => {
      const sx = p.zone === 'table' ? p.x : board.x + board.w * 0.5 - pw * 0.5;
      const sy = p.zone === 'table' ? p.y : stageH - 12;
      p.zone = 'table';
      p.groupId = p.id; // 提示块独立飞往画框，不牵动桌面上其它已组好的散块
      p.z = ++zCounter;
      p.x = sx;
      p.y = sy;
      flying.push({
        piece: p,
        sx,
        sy,
        ex: board.x + p.col * pw,
        ey: board.y + p.row * ph,
        startedAt: performance.now() + idx * 140,
        duration: 380,
      });
    });
    renderTray();
    return picked.length;
  }

  return {
    setGhostMode(nextOpacity) {
      ghostOpacity = nextOpacity;
    },
    getGhostOpacity() {
      return ghostOpacity;
    },
    setEdgeOnly(flag) {
      edgeOnly = Boolean(flag);
      renderTray();
    },
    getProgress() {
      return exportProgressSnapshot();
    },
    hint(count = 1) {
      return placeHintPieces(count);
    },
    autoSolve() {
      if (solved || !imgReady) return;
      flying = [];
      drag = null;
      clearPendingTray();
      for (const p of pieces) {
        if (p.zone !== 'locked') {
          p.zone = 'locked';
          p.groupId = p.id;
          p.x = board.x + p.col * pw;
          p.y = board.y + p.row * ph;
        }
      }
      solved = true;
      renderTray();
      notifyProgress();
      emitStateChange();
      onSnap?.(total);
      spawnSnapBurst(board.x + board.w * 0.5, board.y + board.h * 0.5, 28);
      setTimeout(() => {
        if (!destroyed) onComplete?.();
      }, 420);
    },
    destroy() {
      destroyed = true;
      clearPendingTray();
      trayEl?.classList.remove('dragging-out');
      cancelAnimationFrame(rafId);
      canvas.removeEventListener('pointerdown', onCanvasPointerDown);
      trayEl?.removeEventListener('scroll', onTrayScroll);
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerUp);
      spriteCache.clear();
    },
  };
}
