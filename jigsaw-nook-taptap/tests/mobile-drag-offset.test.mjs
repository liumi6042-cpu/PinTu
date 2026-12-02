import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {createFittedPuzzle} from '../lib/puzzle-engine.ts';
import {
 DEFAULT_DRAG_OFFSET,
 DRAG_OFFSET_KEY,
 DRAG_OFFSET_MAX,
 DRAG_OFFSET_MIN,
 DRAG_OFFSET_PRESETS,
 DRAG_OFFSET_RAMP_MS,
 OFF_DRAG_OFFSET,
 computeDragOffsetScreen,
 dragOffsetSummary,
 dragOffsetTierLabel,
 matchingDragOffsetPreset,
 readDragOffsetPreference,
 saveDragOffsetPreference,
} from '../mobile/drag-offset.ts';

const root=fileURLToPath(new URL('../',import.meta.url));
const bundle=await build({
 absWorkingDir:root,
 stdin:{contents:'export {GameApp} from "./mobile/app"; export {Stage} from "./mobile/ui"; export {PuzzleBoard} from "./mobile/puzzle-board";',resolveDir:root,loader:'ts'},
 bundle:true,
 write:false,
 format:'esm',
 platform:'node',
 target:'es2020',
});
const {GameApp,Stage,PuzzleBoard}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text+'\n//# sourceURL=mobile-drag-offset-test-bundle.mjs').toString('base64'));

const realNow=Date.now;
let clock=1_800_000_000_000;
test.beforeEach(()=>{clock=1_800_000_000_000;Date.now=()=>clock;});
test.afterEach(()=>{Date.now=realNow;});

const proxy=()=>new Proxy({
 measureText:value=>({width:String(value).length*6,actualBoundingBoxAscent:9,actualBoundingBoxDescent:2}),
 isPointInPath:()=>true,
 createLinearGradient:()=>({addColorStop(){}}),
 createRadialGradient:()=>({addColorStop(){}}),
},{
 get:(target,key)=>target[key]??(()=>{}),
 set:(target,key,value)=>(target[key]=value,true),
});

function boardFixture(cols=4,rows=4){
 const ctx=proxy(),frames=[];let nextFrame=1;
 const canvas=()=>({width:1,height:1,getContext:()=>ctx});
 const platform={
  config:{id:'taptap',apiBase:'/api'},
  canvas:canvas(),
  createCanvas:canvas,
  createImage:()=>({naturalWidth:400,naturalHeight:400,set src(_v){queueMicrotask(()=>this.onload());}}),
  onHide:()=>()=>{},
  onShow:()=>()=>{},
  frame:fn=>{const id=nextFrame++;frames.push({id,fn});return id;},
  cancelFrame:id=>{const i=frames.findIndex(item=>item.id===id);if(i>=0)frames.splice(i,1);},
 };
 const state=createFittedPuzzle('seaside',cols,rows,123);
 const board=new PuzzleBoard(platform,state,()=>{});
 board.setRect({x:0,y:0,w:390,h:760});
 board.networkReady=true;
 const moves=[],drops=[];
 board.network={
  canAcquire:()=>true,
  acquire:async()=>true,
  move:(gid,dx,dy)=>moves.push({gid,dx,dy}),
  drop:async(gid,dx,dy)=>drops.push({gid,dx,dy}),
  release(){},
 };
 const cursors=[];
 board.onCursor=pt=>cursors.push(pt?{...pt}:null);
 const stepFrame=()=>{const batch=frames.splice(0,frames.length);for(const item of batch)item.fn();};
 return {board,state,platform,moves,drops,cursors,stepFrame};
}

function appFixture({id='taptap',w=390,h=844,fine=false,tapPc=false,storageInit=[['jigsaw:room-guide:v1','done']]}={}){
 const storage=new Map(storageInit);
 const viewport={width:w,height:h,top:20,bottom:0,dpr:1};
 const ctx=proxy();
 const notes=[];
 const platform={
  config:{id,apiBase:'/api',gameName:'拼图小窝'},
  createImage:()=>({naturalWidth:400,naturalHeight:400,set src(_v){queueMicrotask(()=>this.onload());}}),
  createCanvas:()=>({width:1,height:1,getContext:()=>ctx}),
  canvas:{style:{},getContext:()=>ctx},
  viewport:()=>viewport,
  tapPcHost:()=>tapPc,
  frame:()=>1,
  cancelFrame(){},
  onHide:()=>()=>{},
  onShow:()=>()=>{},
  randomId:()=>'rid-'+Math.random().toString(16).slice(2),
  storage:{get:key=>storage.get(key)??null,set:(key,value)=>storage.set(key,value),remove:key=>storage.delete(key)},
 };
 globalThis.matchMedia=()=>({matches:fine});
 const stage=new Stage(platform,v=>v);
 const buttons=[],texts=[];
 const origButton=stage.button.bind(stage);
 stage.button=(r,label,fn,opts)=>{buttons.push({r:{...r},label,fn,opts:opts??{}});return origButton(r,label,fn,opts);};
 const origText=stage.text.bind(stage);
 stage.text=(val,...rest)=>{texts.push(String(val));return origText(val,...rest);};
 const client={
  config:{capabilities:{}},
  profile:{name:'小拼',level:5,xp:10,xpToNext:100,code:'P1',collection:{coins:50,fragments:10},supply:{create:2,energy:1},ownedRooms:[]},
  asset:v=>v,
 };
 const app=new GameApp(platform,client,stage);
 app.note=text=>notes.push(text);
 app.ready=true;
 app.privacyAccepted=true;
 const board={
  camera:{x:0,y:0,z:1},
  dragOffset:{...OFF_DRAG_OFFSET},
  setRect(r){this.rect={...r};},
  fit(){},
  openMobileView(){},
  draw(){},
  input(){return true;},
 };
 const enterMockRoom=({completed=false}={})=>{
  app.route='room';
  app.imageReady=true;
  app.roomViewPending=false;
  app.board=board;
  app.room={connected:true,completedAt:completed?1:null,snapshot:{id:'r1',title:'海边',visibility:'public',completedAt:completed?1:null,members:[],leases:{},puzzle:{cols:4,rows:4}}};
  for(const m of ['drawRoomTopBar','drawRoomPanel','drawRoomGift','drawZoomControl','drawToolColumn','drawDesktopTools','drawLandscapeRoomControls','drawBoardQuickTools','drawRoomTools'])app[m]=()=>{};
 };
 const render=()=>{
  buttons.length=0;texts.length=0;
  stage.begin();
  app.draw();
  stage.endFrame();
 };
 const tapButton=label=>{
  const btn=buttons.find(b=>b.label===label&&!b.opts?.disabled);
  assert.ok(btn,`expected enabled button "${label}", saw: ${buttons.map(b=>b.label).filter(Boolean).join(', ')}`);
  btn.fn();
 };
 return {app,stage,platform,storage,board,buttons,texts,notes,enterMockRoom,render,tapButton};
}

// ---------------------------------------------------------------------------
// 1. Pure math & preference storage tests
// ---------------------------------------------------------------------------
test('drag-offset math: directions, presets, clamping, group taper, and smooth edge reachability',()=>{
 assert.deepEqual(computeDragOffsetScreen(OFF_DRAG_OFFSET),{x:0,y:0});

 const up=computeDragOffsetScreen({direction:'up',distance:54});
 assert.equal(up.x,0);
 assert.equal(up.y,-54);

 const upLeft=computeDragOffsetScreen({direction:'up-left',distance:54});
 assert.ok(upLeft.x<-30&&upLeft.y<-35,'up-left lifts both left and up');

 const upRight=computeDragOffsetScreen({direction:'up-right',distance:54});
 assert.ok(upRight.x>30&&upRight.y<-35,'up-right lifts both right and up');

 // Clamping below min and above max
 assert.equal(computeDragOffsetScreen({direction:'up',distance:5}).y,-DRAG_OFFSET_MIN);
 assert.equal(computeDragOffsetScreen({direction:'up',distance:999}).y,-DRAG_OFFSET_MAX);

 // Presets & labels
 assert.equal(DRAG_OFFSET_PRESETS.length,3);
 assert.equal(matchingDragOffsetPreset(36),'near');
 assert.equal(matchingDragOffsetPreset(54),'medium');
 assert.equal(matchingDragOffsetPreset(72),'far');
 assert.equal(matchingDragOffsetPreset(46),null);
 assert.equal(dragOffsetTierLabel(30),'近');
 assert.equal(dragOffsetTierLabel(54),'适中');
 assert.equal(dragOffsetTierLabel(80),'远');
 assert.equal(dragOffsetSummary({direction:'off',distance:54}),'关闭');
 assert.equal(dragOffsetSummary({direction:'up-left',distance:72}),'左上方 · 远');

 // Group size taper: 1-3 full, 4-6 60%, 7+ off
 assert.equal(computeDragOffsetScreen({direction:'up',distance:50},{pieceCount:3}).y,-50);
 assert.ok(Math.abs(computeDragOffsetScreen({direction:'up',distance:50},{pieceCount:5}).y-(-30))<1e-6);
 assert.deepEqual(computeDragOffsetScreen({direction:'up',distance:50},{pieceCount:7}),{x:0,y:0});

 // Monotonic edge tapering near bottom edge for upward lift
 const bounds={x:0,y:0,w:390,h:700};
 const mid=computeDragOffsetScreen({direction:'up',distance:54},{pointer:{x:200,y:400},bounds});
 const low=computeDragOffsetScreen({direction:'up',distance:54},{pointer:{x:200,y:660},bounds});
 const bottom=computeDragOffsetScreen({direction:'up',distance:54},{pointer:{x:200,y:695},bounds});
 assert.equal(mid.y,-54);
 assert.ok(low.y<0&&low.y>mid.y,'near bottom edge tapers partially');
 assert.equal(bottom.y,0,'at bottom edge tapers smoothly to 0 so bottom row stays reachable');

 // Monotonic edge tapering near right edge for up-left, and left edge for up-right
 const rightEdge=computeDragOffsetScreen({direction:'up-left',distance:54},{pointer:{x:385,y:400},bounds});
 assert.equal(rightEdge.x,0,'up-left horizontal offset tapers to 0 at right edge');
 const leftEdge=computeDragOffsetScreen({direction:'up-right',distance:54},{pointer:{x:5,y:400},bounds});
 assert.equal(leftEdge.x,0,'up-right horizontal offset tapers to 0 at left edge');
});

test('drag-offset storage defaults unconfigured, persists round-trip, and survives corrupt JSON',()=>{
 const map=new Map();
 const store={get:k=>map.get(k)??null,set:(k,v)=>map.set(k,v)};

 assert.deepEqual(readDragOffsetPreference(store),{...DEFAULT_DRAG_OFFSET,configured:false});

 const saved=saveDragOffsetPreference(store,{direction:'up-left',distance:68},true);
 assert.deepEqual(saved,{direction:'up-left',distance:68,configured:true});
 assert.deepEqual(readDragOffsetPreference(store),{direction:'up-left',distance:68,configured:true});

 map.set(DRAG_OFFSET_KEY,'{broken');
 assert.deepEqual(readDragOffsetPreference(store),{...DEFAULT_DRAG_OFFSET,configured:false});
});

// ---------------------------------------------------------------------------
// 2. PuzzleBoard touch drag smooth offset, mouse isolation & tray pull-out
// ---------------------------------------------------------------------------
test('PuzzleBoard: touch drag smoothly ramps offset, mouse drag has zero offset, and teammate cursor tracks lifted piece',async t=>{
 const {board,state,cursors,stepFrame}=boardFixture(4,4);
 t.after(()=>board.destroy());
 await board.setImage('t.png');
 board.fit();
 board.dragOffset={direction:'up',distance:54};

 const group=state.groups.find(g=>!g.locked&&g.pieces.length===1);
 assert.ok(group);
 const piece=board.pieces[group.pieces[0]];
 const pw=board.board.width/state.cols,ph=board.board.height/state.rows;
 const pieceScreen=()=>{
  const wx=board.board.x+(piece.col+.5)*pw+group.dx;
  const wy=board.board.y+(piece.row+.5)*ph+group.dy;
  return {x:board.rect.x+board.camera.x+wx*board.camera.z,y:board.rect.y+board.camera.y+wy*board.camera.z};
 };

 // --- Touch drag ---
 const start=pieceScreen();
 board.input({type:'down',points:[{id:1,x:start.x,y:start.y}],changed:[{id:1,x:start.x,y:start.y}],pointerKind:'touch'});
 await new Promise(r=>setTimeout(r,0));
 // Cross drag slop toward center of board so lifted piece & cursor stay well inside WORLD bounds
 const dragTo={id:1,x:board.rect.w/2,y:board.rect.h/2};
 board.input({type:'move',points:[dragTo],changed:[dragTo],pointerKind:'touch'});
 const atStart=pieceScreen();
 assert.ok(Math.abs(atStart.y-dragTo.y)<4,'no sudden jump at exact instant drag starts');

 // Advance halfway through ramp and step one animation frame
 clock+=Math.floor(DRAG_OFFSET_RAMP_MS/2);
 stepFrame();
 const midPos=pieceScreen();
 assert.ok(midPos.y<atStart.y-10&&midPos.y>dragTo.y-54,'piece smoothly lifts halfway during ramp');

 // Advance past full ramp
 clock+=DRAG_OFFSET_RAMP_MS+20;
 stepFrame();
 const fullPos=pieceScreen();
 assert.ok(Math.abs(fullPos.y-(dragTo.y-54))<2,'piece reaches full 54px upward offset after ramp');
 assert.ok(Math.abs(fullPos.x-dragTo.x)<2,'pure upward offset preserves x');

 // Shared cursor matches shifted piece position (not raw finger)
 const lastCursor=cursors.at(-1);
 assert.ok(lastCursor,'cursor published during drag');
 const cursorScreen=board.worldToScreen(lastCursor);
 assert.ok(Math.abs(cursorScreen.y-fullPos.y)<2,`teammate cursor aligns with lifted piece (cursorY=${cursorScreen.y}, pieceY=${fullPos.y}, fingerY=${dragTo.y})`);

 // Release touch
 board.input({type:'up',points:[],changed:[dragTo],pointerKind:'touch'});
 const dropCursor=cursors.at(-1);
 assert.ok(dropCursor);
 const dropScreen=board.worldToScreen(dropCursor);
 assert.ok(Math.abs(dropScreen.y-fullPos.y)<2,`drop cursor stays on resting lifted piece (dropY=${dropScreen.y}, pieceY=${fullPos.y})`);

 // --- Mouse drag on the same board with dragOffset enabled -> ZERO offset ---
 const mStart=pieceScreen();
 board.input({type:'down',points:[{id:2,x:mStart.x,y:mStart.y}],changed:[{id:2,x:mStart.x,y:mStart.y}],pointerKind:'mouse'});
 await new Promise(r=>setTimeout(r,0));
 const mTo={id:2,x:mStart.x+25,y:mStart.y+10};
 board.input({type:'move',points:[mTo],changed:[mTo],pointerKind:'mouse'});
 clock+=DRAG_OFFSET_RAMP_MS+50;
 stepFrame();
 const mPos=pieceScreen();
 assert.ok(Math.abs(mPos.x-mTo.x)<2&&Math.abs(mPos.y-mTo.y)<2,'mouse drag ignores touch offset completely');
 board.input({type:'up',points:[],changed:[mTo],pointerKind:'mouse'});
 board.destroy();
});

test('PuzzleBoard: tray pull-out applies touch offset immediately and still cancels when finger drops back on strip',async t=>{
 const {board,state,drops}=boardFixture(4,4);
 t.after(()=>board.destroy());
 await board.setImage('t.png');
 board.fit();
 board.dragOffset={direction:'up',distance:54};
 board.trayOpen=true;
 const v=board.trayLayout();
 const expectedGroup=v.groups[v.start];
 assert.ok(expectedGroup,'tray has a group in cell 0');
 const origin={dx:expectedGroup.dx,dy:expectedGroup.dy};
 const start={id:1,x:v.r.x+8+v.cellW/2,y:v.r.y+v.top+v.cellH/2};

 board.input({type:'down',points:[start],changed:[start],pointerKind:'touch'});
 // Pull cleanly up out of tray
 const out={id:1,x:start.x,y:v.r.y-120};
 board.input({type:'move',points:[out],changed:[out],pointerKind:'touch'});
 await new Promise(r=>setTimeout(r,0));

 // Verify held group is already lifted above raw finger (immediate ramp=1 for tray pull-out)
 const piece=board.pieces[expectedGroup.pieces[0]];
 const ph=board.board.height/state.rows;
 const pieceY=board.rect.y+board.camera.y+(board.board.y+(piece.row+.5)*ph+expectedGroup.dy)*board.camera.z;
 assert.ok(pieceY<out.y-40,`tray pull-out piece floats above finger immediately (pieceY=${pieceY}, fingerY=${out.y})`);

 // Move finger back onto collapsed tray strip and release -> restores original position without drop assist!
 const strip=board.trayFrame;
 const backOnStrip={id:1,x:strip.x+strip.w/2,y:strip.y+strip.h/2};
 board.input({type:'move',points:[backOnStrip],changed:[backOnStrip],pointerKind:'touch'});
 board.input({type:'up',points:[],changed:[backOnStrip],pointerKind:'touch'});
 assert.equal(drops.length,1,'returning finger to tray strip commits restored origin');
 assert.deepEqual(drops[0],{gid:expectedGroup.id,dx:origin.dx,dy:origin.dy},'group returns cleanly to original spot');
 board.destroy();
});

// ---------------------------------------------------------------------------
// 3. GameApp Scheme A auto-popup, Settings/More entries & interactive modal
// ---------------------------------------------------------------------------
test('Scheme A: first mobile room entry auto-opens dragOffset modal once; confirming persists and never re-pops',()=>{
 const f=appFixture({id:'taptap',w:390,h:844,fine:false});
 f.enterMockRoom();
 f.render();

 assert.equal(f.app.modal,'dragOffset','auto-opens dragOffset modal on first mobile room frame');
 assert.equal(f.app.dragOffsetModal.firstTime,true);
 assert.ok(f.texts.includes('拖动防遮挡'));

 // Confirm default
 f.tapButton('确认使用');
 assert.equal(f.app.modal,null);
 assert.equal(f.app.dragOffsetConfigured,true);
 assert.deepEqual(f.app.dragOffsetConfig,{direction:'up',distance:54});
 assert.deepEqual(f.board.dragOffset,{direction:'up',distance:54});
 assert.deepEqual(JSON.parse(f.storage.get(DRAG_OFFSET_KEY)),{direction:'up',distance:54,configured:true});

 // Subsequent frames never auto-pop again
 f.render();
 assert.equal(f.app.modal,null,'never auto-pops after configured');

 // New app instance reading same storage also does not auto-pop
 const f2=appFixture({id:'taptap',w:390,h:844,fine:false,storageInit:[['jigsaw:room-guide:v1','done'],[DRAG_OFFSET_KEY,f.storage.get(DRAG_OFFSET_KEY)]]});
 f2.enterMockRoom();
 f2.render();
 assert.equal(f2.app.modal,null,'returning player with saved preference never sees first-time popup again');
});

test('Scheme A: first-time modal "关闭防遮挡" and close (×) both persist configured=true; desktop/TapTap PC never auto-pops',()=>{
 // Explicit disable button
 const fOff=appFixture({id:'taptap',w:390,h:844,fine:false});
 fOff.enterMockRoom();
 fOff.render();
 assert.equal(fOff.app.modal,'dragOffset');
 fOff.tapButton('关闭防遮挡');
 assert.equal(fOff.app.modal,null);
 assert.equal(fOff.app.dragOffsetConfig.direction,'off');
 assert.equal(fOff.board.dragOffset.direction,'off');
 assert.equal(JSON.parse(fOff.storage.get(DRAG_OFFSET_KEY)).configured,true);

 // Dismiss via closeModal() on first-time prompt also marks configured
 const fClose=appFixture({id:'taptap',w:390,h:844,fine:false});
 fClose.enterMockRoom();
 fClose.render();
 assert.equal(fClose.app.modal,'dragOffset');
 fClose.app.closeModal();
 assert.equal(fClose.app.modal,null);
 assert.equal(fClose.app.dragOffsetConfigured,true);
 assert.equal(JSON.parse(fClose.storage.get(DRAG_OFFSET_KEY)).configured,true);

 // Desktop web never auto-pops and passes OFF_DRAG_OFFSET to board
 const fDesk=appFixture({id:'web',w:1280,h:800,fine:true});
 fDesk.enterMockRoom();
 fDesk.render();
 assert.equal(fDesk.app.modal,null);
 assert.equal(fDesk.board.dragOffset.direction,'off');

 // TapTap PC host never auto-pops
 const fTapPc=appFixture({id:'taptap',w:844,h:390,fine:false,tapPc:true});
 fTapPc.enterMockRoom();
 fTapPc.render();
 assert.equal(fTapPc.app.modal,null);
 assert.equal(fTapPc.board.dragOffset.direction,'off');
});

for(const spec of [
 {name:'portrait 390x844',w:390,h:844},
 {name:'landscape 844x390',w:844,h:390},
]){
 test(`interactive dragOffset modal (${spec.name}): live test pad, direction, 3 presets, slider, reset & save`,()=>{
  const f=appFixture({id:'taptap',w:spec.w,h:spec.h,fine:false,storageInit:[['jigsaw:room-guide:v1','done'],[DRAG_OFFSET_KEY,JSON.stringify({direction:'up',distance:54,configured:true})]]});
  f.enterMockRoom();
  f.app.openDragOffsetModal(false);
  f.render();

  const state=f.app.dragOffsetModal;
  assert.ok(state.padRect.w>=120&&state.padRect.h>=100,'live preview pad has usable size');
  assert.ok(state.sliderTrackRect.w>=100,'continuous slider has usable track');

  // 1) Drag in live preview pad
  const px=state.padRect.x+state.padRect.w*.6,py=state.padRect.y+state.padRect.h*.65;
  assert.equal(f.app.input({type:'down',points:[{id:1,x:px,y:py}],changed:[{id:1,x:px,y:py}]}),true);
  assert.equal(state.activeControl?.kind,'pad');
  assert.equal(state.tried,true);
  f.app.input({type:'move',points:[{id:1,x:px-20,y:py-25}],changed:[{id:1,x:px-20,y:py-25}]});
  const normAfterMove={...state.fingerNorm};
  f.app.input({type:'up',points:[],changed:[{id:1,x:px-20,y:py-25}]});
  assert.equal(state.activeControl,null);
  assert.deepEqual(state.fingerNorm,normAfterMove,'finger spot stays visible after lift so slider adjustment animates in place');

  // 2) Click 3 quick preset buttons (近 / 适中 / 远)
  f.tapButton('近');assert.equal(state.draft.distance,36);
  f.render();
  f.tapButton('远');assert.equal(state.draft.distance,72);
  f.render();
  f.tapButton('适中');assert.equal(state.draft.distance,54);
  f.render();

  // 3) Drag continuous slider to intermediate custom value & edges
  const track=state.sliderTrackRect,sy=track.y+track.h/2;
  const qx=track.x+track.w*.25; // 28 + 0.25 * 56 = 42
  f.app.input({type:'down',points:[{id:2,x:qx,y:sy}],changed:[{id:2,x:qx,y:sy}]});
  assert.equal(state.activeControl?.kind,'slider');
  assert.equal(state.draft.distance,42);
  const hx=track.x+track.w*.75; // 28 + 0.75 * 56 = 70
  f.app.input({type:'move',points:[{id:2,x:hx,y:sy}],changed:[{id:2,x:hx,y:sy}]});
  assert.equal(state.draft.distance,70);
  f.app.input({type:'up',points:[],changed:[{id:2,x:hx,y:sy}]});
  assert.equal(state.activeControl,null);

  // 4) Switch direction to 左上方 via stage hit, then 恢复默认, then change again and 保存设置
  state.draft.direction='up-left';
  f.render();
  assert.ok(f.texts.some(t=>t.includes('70')));
  f.tapButton('恢复默认');
  assert.deepEqual(state.draft,DEFAULT_DRAG_OFFSET);
  assert.equal(f.app.modal,'dragOffset','reset default stays in modal for preview');

  state.draft={direction:'up-right',distance:66};
  f.render();
  f.tapButton('保存设置');
  assert.equal(f.app.modal,null);
  assert.deepEqual(f.app.dragOffsetConfig,{direction:'up-right',distance:66});
  assert.deepEqual(f.board.dragOffset,{direction:'up-right',distance:66});
 });
}

test('both Settings modal and in-room 更多 (tools) modal expose 拖动防遮挡 and open the dedicated panel',()=>{
 const f=appFixture({id:'taptap',w:390,h:844,fine:false,storageInit:[['jigsaw:room-guide:v1','done'],[DRAG_OFFSET_KEY,JSON.stringify({direction:'up-left',distance:36,configured:true})]]});
 f.enterMockRoom();

 // Settings modal entry
 f.app.showModal('settings');
 f.render();
 const settingsBtn=f.buttons.find(b=>b.label==='拖动防遮挡 · 左上方 · 近');
 assert.ok(settingsBtn,'Settings modal shows current drag-offset summary');
 settingsBtn.fn();
 assert.equal(f.app.modal,'dragOffset');
 assert.equal(f.app.dragOffsetModal.firstTime,false);

 // In-room 更多 (tools) modal entry
 f.app.showModal('tools');
 f.render();
 const toolsBtn=f.buttons.find(b=>b.label==='拖动防遮挡 · 左上方 · 近');
 assert.ok(toolsBtn,'Room 更多 modal shows current drag-offset summary');
 toolsBtn.fn();
 assert.equal(f.app.modal,'dragOffset');
 assert.equal(f.app.dragOffsetModal.firstTime,false);
});
