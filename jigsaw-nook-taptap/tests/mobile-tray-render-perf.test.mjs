import test from 'node:test';
import assert from 'node:assert/strict';
import {
 PuzzleBoard,
 TRAY_TILE_BAKE_MS,
} from '../mobile/puzzle-board.ts';
import {createFittedPuzzle} from '../lib/puzzle-engine.ts';

function makeEnv({w=791,h=360,dpr=2,iw=2231,ih=2231,onCanvasCreate}={}){
 const draws=[],frames=new Map();
 let nextFrameId=1,hideFns=new Set(),showFns=new Set();
 const makeCtx=(owner)=>{
  const stack=[];
  const state={
   globalAlpha:1,globalCompositeOperation:'source-over',shadowBlur:0,shadowColor:'rgba(0, 0, 0, 0)',
   filter:'none',imageSmoothingEnabled:true,imageSmoothingQuality:'low',
   fillStyle:'',strokeStyle:'',lineWidth:1,lineJoin:'miter',lineCap:'butt',miterLimit:10,lineDashOffset:0,
   textBaseline:'alphabetic',textAlign:'start',font:'12px sans-serif',
  };
  const ctx=new Proxy({
   ...state,
   canvas:owner,
   save(){stack.push(Object.fromEntries(Object.keys(state).map(k=>[k,ctx[k]])));},
   restore(){const prev=stack.pop();if(prev)Object.assign(ctx,prev);},
   getTransform:()=>({a:dpr,b:0,c:0,d:dpr,e:0,f:0}),
   setTransform(){},
   getLineDash:()=>[],
   setLineDash(){},
   isPointInPath:()=>true,
   measureText:t=>({width:String(t).length*6,actualBoundingBoxAscent:9,actualBoundingBoxDescent:2}),
   createLinearGradient:()=>({addColorStop(){}}),
   createRadialGradient:()=>({addColorStop(){}}),
   drawImage(source,...args){draws.push({owner,source,args,quality:ctx.imageSmoothingQuality,smoothing:ctx.imageSmoothingEnabled});},
  },{get:(target,key)=>key in target?target[key]:()=>{},set:(target,key,value)=>(target[key]=value,true)});
  return ctx;
 };
 const createCanvas=()=>{
  const canvas={width:1,height:1,getContext(){return ctx;}};
  const ctx=makeCtx(canvas);
  onCanvasCreate?.(canvas);
  return canvas;
 };
 const main=createCanvas();
 main.width=Math.round(w*dpr);main.height=Math.round(h*dpr);
 const platform={
  config:{id:'taptap'},
  canvas:main,
  viewport:()=>({width:w,height:h,dpr,top:0,bottom:0}),
  createCanvas,
  createImage:()=>({naturalWidth:iw,naturalHeight:ih,set src(_v){queueMicrotask(()=>this.onload());}}),
  onHide:fn=>(hideFns.add(fn),()=>hideFns.delete(fn)),
  onShow:fn=>(showFns.add(fn),()=>showFns.delete(fn)),
  hide:()=>hideFns.forEach(fn=>fn()),
  show:()=>showFns.forEach(fn=>fn()),
  frame:fn=>{const id=nextFrameId++;frames.set(id,fn);return id;},
  cancelFrame:id=>{frames.delete(id);},
 };
 const stepFrames=()=>{
  const pending=[...frames.entries()];
  frames.clear();
  for(const [,fn] of pending)fn(Date.now());
  return pending.length;
 };
 return {platform,main,ctx:main.getContext('2d'),draws,frames,stepFrames};
}

test('open tray with hidden loose pieces keeps idleSurface active in 484-piece 7-player landscape and avoids rebuilds on teammate claims/releases',async t=>{
 const env=makeEnv({w:791,h:360,dpr:2,iw:2231,ih:2231});
 const state=createFittedPuzzle('room-484',22,22,77);
 // Simulate ~70% complete 484-piece room (340 placed, 144 loose).
 for(let i=0;i<340;i++){state.groups[i].locked=true;state.groups[i].dx=0;state.groups[i].dy=0;}
 const board=new PuzzleBoard(env.platform,state,()=>{});
 t.after(()=>board.destroy());
 board.phoneLandscapeRoom=true;
 board.setRect({x:0,y:0,w:791,h:360});
 await board.setImage('hd-484.webp');
 board.networkReady=true;
 board.network={canAcquire:()=>true,acquire:async()=>true,move(){},drop:async()=>{},release(){}};
 board.trayOpen=true;

 // 6 active teammates with moving cursors and 2 leased groups.
 const looseGroups=state.groups.filter(g=>!g.locked);
 const cursors=Array.from({length:6},(_,i)=>({
  playerId:`p${i+1}`,name:`队友${i+1}`,color:'#48a',level:10+i,
  x:board.board.x+100+i*60,y:board.board.y+120+i*25,updatedAt:Date.now(),
 }));
 board.setCursors(cursors);
 const owners={
  [looseGroups[0].id]:{playerId:'p1',name:'队友1',color:'#48a',level:10},
  [looseGroups[1].id]:{playerId:'p2',name:'队友2',color:'#59b',level:11},
 };
 board.syncRemote(structuredClone(state),owners,new Set(),false);

 // Frame 1 builds idleSurface once even though trayHidesLoose hides unowned loose table pieces (<12 visible loose).
 board.draw(env.ctx);
 assert.ok(board.idleSurface,'idleSurface stays active when open tray hides loose table pieces');
 const buildsAfterInit=board.performanceDetails().builds;
 assert.equal(buildsAfterInit,1,'initial idleSurface builds once');
 const placedCanvas=board.placedSurface.canvas;
 assert.equal(placedCanvas.width,2231,'placedLayer keeps full native 2231x2231 HD resolution');

 // 20 cursor animation frames reuse idleSurface with 0 rebuilds and 0 direct 2K placedLayer redraws on main canvas.
 env.draws.length=0;
 for(let frame=0;frame<20;frame++){
  board.setCursors(cursors.map((c,i)=>({...c,x:c.x+frame*2+i,y:c.y+frame})));
  board.draw(env.ctx);
 }
 assert.equal(board.performanceDetails().builds,buildsAfterInit,'20 cursor animation frames trigger 0 idleSurface rebuilds');
 assert.equal(env.draws.filter(d=>d.owner===env.main&&d.source===placedCanvas).length,0,'main canvas never re-blits raw 2231x2231 placedLayer while idleSurface is active');

 // Teammates 3 & 4 grab new hidden loose pieces, move them, and drop them (non-locking): ZERO idleSurface rebuilds!
 const owners2={
  ...owners,
  [looseGroups[2].id]:{playerId:'p3',name:'队友3',color:'#6ac',level:12},
  [looseGroups[3].id]:{playerId:'p4',name:'队友4',color:'#7bd',level:13},
 };
 const moved=structuredClone(state);
 moved.groups.find(g=>g.id===looseGroups[2].id).dx+=45;
 moved.groups.find(g=>g.id===looseGroups[3].id).dy-=30;
 board.syncRemote(moved,owners2,new Set(),false);
 board.draw(env.ctx);
 assert.equal(board.performanceDetails().builds,buildsAfterInit,'teammate claiming hidden loose pieces causes 0 idleSurface rebuilds');

 board.syncRemote(moved,owners,new Set(),false);
 board.draw(env.ctx);
 assert.equal(board.performanceDetails().builds,buildsAfterInit,'teammate releasing hidden loose pieces causes 0 idleSurface rebuilds');

 // Local player pulls a piece out of the tray and drops it back in the return zone: ZERO idleSurface/dragSurface rebuilds!
 const v=board.trayLayout();
 const cellPt={id:1,x:v.r.x+8+v.cellW*2.5,y:v.r.y+v.top+v.cellH*0.5};
 board.input({type:'down',points:[cellPt],changed:[cellPt]});
 board.input({type:'move',points:[{...cellPt,y:cellPt.y-30}],changed:[{...cellPt,y:cellPt.y-30}]});
 board.draw(env.ctx);
 assert.equal(board.performanceDetails().builds,buildsAfterInit,'pulling a piece out of tray reuses warmSurface with 0 rebuilds');
 board.input({type:'up',points:[],changed:[cellPt]});
 board.draw(env.ctx);
 assert.equal(board.performanceDetails().builds,buildsAfterInit,'returning tray piece reuses warmSurface with 0 rebuilds');

 // When a teammate actually locks/snaps a piece onto the board, idleSurface cleanly rebuilds once to include it.
 const snapped=structuredClone(moved);
 const snapGroup=snapped.groups.find(g=>g.id===looseGroups[5].id);
 snapGroup.locked=true;snapGroup.dx=0;snapGroup.dy=0;
 board.syncRemote(snapped,owners,new Set(),false);
 board.draw(env.ctx);
 assert.equal(board.performanceDetails().builds,buildsAfterInit+1,'locking a piece cleanly rebuilds idleSurface once');
});

test('traySurface caches docked and floating tray across cursor/dragBox frames and invalidates on state changes',async t=>{
 const env=makeEnv({w:791,h:360,dpr:2,iw:2231,ih:2231});
 const state=createFittedPuzzle('tray-cache',22,22,88);
 const board=new PuzzleBoard(env.platform,state,()=>{});
 t.after(()=>board.destroy());
 board.phoneLandscapeRoom=true;
 board.setRect({x:0,y:0,w:791,h:360});
 await board.setImage('hd-484.webp');
 board.trayOpen=true;

 // Frame 1 builds traySurface once.
 board.draw(env.ctx);
 assert.ok(board.traySurface,'traySurface activates on real 2D canvas context');
 assert.equal(board.traySurfaceBuilds,1);
 const trayCanvas=board.traySurface.canvas;
 const tileSet=new Set(board.trayTiles.values());
 assert.ok(tileSet.size>=20,'all visible landscape page tiles are HD cached');

 // 15 consecutive redraws hit traySurface with 0 rebuilds and only 1 blit per frame on main canvas.
 env.draws.length=0;
 for(let i=0;i<15;i++)board.draw(env.ctx);
 assert.equal(board.traySurfaceBuilds,1,'unchanged tray reuses traySurface across 15 redraws');
 const mainBlits=env.draws.filter(d=>d.owner===env.main&&d.source===trayCanvas);
 const mainTileDraws=env.draws.filter(d=>d.owner===env.main&&tileSet.has(d.source));
 assert.equal(mainBlits.length,15,'each frame blits cached traySurface once');
 assert.equal(mainTileDraws.length,0,'individual tray tiles are not redrawn directly onto main canvas on cache hits');

 // Switching to floating mode rebuilds once; dragging floating grip across screen reuses traySurface with 0 rebuilds!
 board.trayLandscapeMode='float';
 board.draw(env.ctx);
 const floatBuilds=board.traySurfaceBuilds;
 assert.equal(floatBuilds,2,'switching dock -> float rebuilds traySurface once');
 const fl=board.trayLayout();
 const grip={id:1,x:fl.r.x+fl.grip.x+fl.grip.w/2,y:fl.r.y+fl.grip.y+fl.grip.h/2};
 board.input({type:'down',points:[grip],changed:[grip]});
 for(let step=1;step<=6;step++){
  const next={id:1,x:grip.x-step*15,y:grip.y-step*10};
  board.input({type:'move',points:[next],changed:[next]});
  board.draw(env.ctx);
 }
 board.input({type:'up',points:[],changed:[{id:1,x:grip.x-90,y:grip.y-60}]});
 assert.equal(board.traySurfaceBuilds,floatBuilds,'dragging floating tray box moves cached surface without rebuilding');

 // Teammate acquiring a piece on the current page invalidates traySurface so dimming updates immediately.
 const firstVisible=board.trayLayout().groups[board.trayLayout().start];
 board.syncRemote(structuredClone(state),{[firstVisible.id]:{playerId:'p1',name:'队友',color:'#48a'}},new Set(),false);
 board.draw(env.ctx);
 assert.equal(board.traySurfaceBuilds,floatBuilds+1,'owner change on visible tray page invalidates traySurface');

 // Turning page invalidates traySurface.
 board.trayPage=1;
 board.draw(env.ctx);
 assert.equal(board.traySurfaceBuilds,floatBuilds+2,'page change invalidates traySurface');

 // Theme switch invalidates traySurface.
 board.setTheme('dark');
 board.draw(env.ctx);
 assert.equal(board.traySurfaceBuilds,floatBuilds+3,'theme change invalidates traySurface');

 // Closing tray releases traySurface memory.
 board.trayOpen=false;
 assert.equal(board.traySurface,null,'closing tray releases traySurface');
 assert.equal(trayCanvas.width,1,'released traySurface shrinks backing canvas to 1x1');
});

test('incremental HD trayTile baking respects per-frame time budget on slow devices, completes to 100% HD, and defers during slider drag',async t=>{
 let fakePerfNow=1000;
 let simulateSlowTileBake=false;
 const env=makeEnv({
  w:791,h:360,dpr:2,iw:2231,ih:2231,
  onCanvasCreate:()=>{if(simulateSlowTileBake)fakePerfNow+=5;},
 });
 const state=createFittedPuzzle('slow-android',22,22,99);
 const board=new PuzzleBoard(env.platform,state,()=>{});
 t.after(()=>board.destroy());
 board.trayClock=()=>fakePerfNow;
 board.phoneLandscapeRoom=true;
 board.setRect({x:0,y:0,w:791,h:360});
 await board.setImage('hd-484.webp');

 // Simulate a slow Android WebView (5ms per HD tile canvas) opening a 26-cell landscape page.
 simulateSlowTileBake=true;
 board.trayOpen=true;
 board.draw(env.ctx);
 const v=board.trayLayout();
 assert.ok(v.pageSize>=20,'landscape 484-piece tray shows 20+ cells per page');
 assert.ok(board.trayTiles.size>=1&&board.trayTiles.size<v.pageSize,`frame 1 stops within ${TRAY_TILE_BAKE_MS}ms budget (baked ${board.trayTiles.size}/${v.pageSize})`);
 assert.equal(board.trayTilesPending,true,'marks remaining tiles pending for progressive upgrade');
 assert.equal(board.traySurface.pending,true,'does not freeze partial atlas placeholders into permanent traySurface');
 assert.ok(env.frames.size>=1,'schedules next animation frame automatically to finish HD baking');

 // Stepping scheduled frames automatically bakes all remaining tiles to 100% HD and stops RAF cleanly.
 let rounds=0;
 while(board.trayTilesPending&&rounds<30){
  rounds++;
  env.stepFrames();
  board.draw(env.ctx);
 }
 assert.equal(board.trayTilesPending,false,'all visible page tiles finish upgrading to full HD');
 assert.equal(board.traySurface.pending,false,'completed HD traySurface locks into cache');
 const shownIds=v.groups.slice(v.start,v.start+v.pageSize).map(g=>g.pieces[0]);
 const cachedIds=new Set([...board.trayTiles.keys()].map(k=>Number(k.split(':')[0])));
 for(const id of shownIds)assert.ok(cachedIds.has(id),`visible piece ${id} upgraded to native HD tile`);

 // Switching to floating tray and sliding size slider skips intermediate HD tile creation, then bakes HD on release.
 simulateSlowTileBake=false;
 board.trayLandscapeMode='float';
 board.draw(env.ctx);
 const fl=board.trayLayout();
 const tr=fl.slider,slStart={id:2,x:fl.r.x+tr.x+tr.w*board.trayFloatSize,y:fl.r.y+tr.y+tr.h/2};
 board.input({type:'down',points:[slStart],changed:[slStart]});
 const tilesBeforeSlide=board.trayTiles.size;
 for(let step=1;step<=8;step++){
  const p={id:2,x:slStart.x+step*12,y:slStart.y};
  board.input({type:'move',points:[p],changed:[p]});
  board.draw(env.ctx);
 }
 assert.equal(board.trayTiles.size,tilesBeforeSlide,'dragging float size slider allocates 0 intermediate HD trayTile canvases');
 board.input({type:'up',points:[],changed:[{id:2,x:slStart.x+96,y:slStart.y}]});
 board.draw(env.ctx);
 assert.ok(board.trayTiles.size>tilesBeforeSlide,'releasing float size slider immediately bakes full HD tiles at final size');
});

test('corner previewThumb caches downsampled 2K picture at high quality and reuses it across frames',async t=>{
 const env=makeEnv({w:791,h:360,dpr:2,iw:2231,ih:2231});
 const state=createFittedPuzzle('thumb-cache',22,22,55);
 const board=new PuzzleBoard(env.platform,state,()=>{});
 t.after(()=>board.destroy());
 board.setRect({x:0,y:0,w:791,h:360});
 await board.setImage('hd-484.webp');
 board.showPreview=true;

 env.draws.length=0;
 board.draw(env.ctx);
 assert.ok(board.previewThumbCache,'previewThumbCache created for 2231x2231 picture');
 const thumbCanvas=board.previewThumbCache.canvas;
 const buildDraws=env.draws.filter(d=>d.owner===thumbCanvas&&d.source===board.picture);
 assert.equal(buildDraws.length,1,'downsamples 2231x2231 picture once into thumbnail cache');
 assert.equal(buildDraws[0].quality,'high','thumbnail cache uses high-quality resampling');

 // 10 subsequent frames draw only from the small cached canvas, never touching 2231x2231 board.picture.
 env.draws.length=0;
 for(let i=0;i<10;i++)board.draw(env.ctx);
 assert.equal(env.draws.filter(d=>d.source===board.picture).length,0,'subsequent frames never resample 2231x2231 picture for thumbnail');
 assert.equal(env.draws.filter(d=>d.owner===env.main&&d.source===thumbCanvas).length,10,'each frame blits tiny cached thumbnail');

 // Turning off preview releases the cache cleanly.
 board.showPreview=false;
 assert.equal(board.previewThumbCache,null);
 assert.equal(thumbCanvas.width,1);
});

test('tray-closed crowded low-zoom guard prevents 150-piece crisp overpaint storms while keeping close-ups and <=48 pieces 100% HD, and endgame HD keeps idleSurface active',async t=>{
 const env=makeEnv({w:791,h:360,dpr:2,iw:2231,ih:2231});
 const state=createFittedPuzzle('crowd-484',22,22,33);
 // Place 250 loose pieces across the center of the board so >100 fall squarely inside a low-zoom viewport.
 for(let i=0;i<state.groups.length;i++){
  if(i>=100&&i<350){state.groups[i].dx=0;state.groups[i].dy=0;}
  else{state.groups[i].dx=-9000;state.groups[i].dy=-9000;}
 }
 const board=new PuzzleBoard(env.platform,state,()=>{});
 t.after(()=>board.destroy());
 board.setRect({x:0,y:0,w:791,h:360});
 await board.setImage('hd-484.webp');
 const cx=board.board.x+board.board.width/2,cy=board.board.y+board.board.height/2;

 // 1. Low zoom just above 1.1x atlas (cam.z=1.25 => backing 2.5 vs atlas 2.09 => 1.19x < 1.5x) with >48 visible loose pieces: skips mass crisp overpaint.
 board.camera={x:791/2-cx*1.25,y:360/2-cy*1.25,z:1.25};
 env.draws.length=0;
 board.draw(env.ctx);
 assert.equal(env.draws.filter(d=>d.owner===env.main&&d.source===board.picture).length,0,'crowded low-zoom viewport skips 150-piece synchronous crisp overpaint storm');
 assert.ok(env.draws.filter(d=>d.owner===env.main&&d.source===board.atlas).length>48,'still renders all crowded pieces cleanly from atlas');

 // 2. Genuine close-up zoom (cam.z=1.8 => backing 3.6 >= 1.5x atlas): EVERY visible loose piece gets full native HD crisp overpaint!
 board.camera={x:791/2-cx*1.8,y:360/2-cy*1.8,z:1.8};
 env.draws.length=0;
 board.draw(env.ctx);
 const closeUpCrisp=env.draws.filter(d=>d.owner===env.main&&d.source===board.picture);
 assert.ok(closeUpCrisp.length>0,'close-up zoom keeps 100% full native HD crisp overpaint');
 assert.ok(closeUpCrisp.every(d=>d.quality==='high'),'close-up crisp overpaint uses high quality');

 // 3. Moderate zoom (cam.z=1.25) with <=48 visible loose pieces: still gets full native HD crisp overpaint!
 for(let i=100;i<350;i++){if(i<220||i>=240){state.groups[i].dx=-9000;state.groups[i].dy=-9000;}}
 board.camera={x:791/2-cx*1.25,y:360/2-cy*1.25,z:1.25};
 env.draws.length=0;
 board.draw(env.ctx);
 assert.ok(env.draws.filter(d=>d.owner===env.main&&d.source===board.picture).length>=10,'<=48 visible loose pieces keep full HD crisp overpaint even at 1.19x zoom');

 // 4. Tray-closed endgame (<12 loose groups left) on a 2K+ room with placed pieces still activates idleSurface during teammate cursor motion.
 for(let i=0;i<state.groups.length-5;i++){state.groups[i].locked=true;state.groups[i].dx=0;state.groups[i].dy=0;}
 board.setCursors([{playerId:'p2',name:'队友',color:'#48a',level:8,x:cx,y:cy,updatedAt:Date.now()}]);
 board.draw(env.ctx);
 assert.ok(board.idleSurface,'2K+ endgame with placed artwork keeps idleSurface active during teammate animations');
});
