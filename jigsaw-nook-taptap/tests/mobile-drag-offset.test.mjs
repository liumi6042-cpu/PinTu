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
 OFF_DRAG_OFFSET,
 applyDragOffsetPoint,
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

function boardFixture(cols=4,rows=4,{tapPc=false}={}){
 const ctx=proxy();
 const canvas=()=>({width:1,height:1,getContext:()=>ctx});
 const platform={
  config:{id:'taptap',apiBase:'/api'},
  canvas:canvas(),
  createCanvas:canvas,
  createImage:()=>({naturalWidth:400,naturalHeight:400,set src(_v){queueMicrotask(()=>this.onload());}}),
  tapPcHost:()=>tapPc,
  onHide:()=>()=>{},
  onShow:()=>()=>{},
  frame:()=>1,
  cancelFrame(){},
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
 return {board,state,platform,ctx,moves,drops,cursors};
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
test('drag-offset math: directions, presets, clamping, virtual point mapping, and smooth edge reachability',()=>{
 assert.deepEqual(computeDragOffsetScreen(OFF_DRAG_OFFSET),{x:0,y:0});

 const up=computeDragOffsetScreen({direction:'up',distance:60});
 assert.equal(up.x,0);
 assert.equal(up.y,-60);

 const upLeft=computeDragOffsetScreen({direction:'up-left',distance:60});
 assert.ok(upLeft.x<-38&&upLeft.y<-40,'up-left shifts both left and up');

 const upRight=computeDragOffsetScreen({direction:'up-right',distance:60});
 assert.ok(upRight.x>38&&upRight.y<-40,'up-right shifts both right and up');

 // Clamping below min and above max
 assert.equal(computeDragOffsetScreen({direction:'up',distance:5}).y,-DRAG_OFFSET_MIN);
 assert.equal(computeDragOffsetScreen({direction:'up',distance:999}).y,-DRAG_OFFSET_MAX);

 // Presets & labels
 assert.equal(DRAG_OFFSET_PRESETS.length,3);
 assert.equal(matchingDragOffsetPreset(40),'near');
 assert.equal(matchingDragOffsetPreset(60),'medium');
 assert.equal(matchingDragOffsetPreset(84),'far');
 assert.equal(matchingDragOffsetPreset(52),null);
 assert.equal(dragOffsetTierLabel(36),'近');
 assert.equal(dragOffsetTierLabel(60),'适中');
 assert.equal(dragOffsetTierLabel(90),'远');
 assert.equal(dragOffsetSummary({direction:'off',distance:60}),'关闭');
 assert.equal(dragOffsetSummary({direction:'up-left',distance:84}),'左上方 · 远');

 // Smooth edge reachability tapering near opposite borders
 const bounds={x:0,y:0,w:390,h:700};
 const mid=computeDragOffsetScreen({direction:'up',distance:60},{pointer:{x:200,y:400},bounds});
 const low=computeDragOffsetScreen({direction:'up',distance:60},{pointer:{x:200,y:665},bounds});
 const bottom=computeDragOffsetScreen({direction:'up',distance:60},{pointer:{x:200,y:698},bounds});
 assert.equal(mid.y,-60);
 assert.ok(low.y<0&&low.y>mid.y,'near bottom edge tapers partially');
 assert.equal(bottom.y,0,'at bottom edge tapers smoothly to 0 so bottom row stays reachable');

 const rightEdge=computeDragOffsetScreen({direction:'up-left',distance:60},{pointer:{x:388,y:400},bounds});
 assert.equal(rightEdge.x,0,'up-left horizontal offset tapers to 0 at right edge');
 const leftEdge=computeDragOffsetScreen({direction:'up-right',distance:60},{pointer:{x:2,y:400},bounds});
 assert.equal(leftEdge.x,0,'up-right horizontal offset tapers to 0 at left edge');

 // applyDragOffsetPoint clamps cleanly inside bounds near top/left edges
 const nearTopLeft=applyDragOffsetPoint({id:1,x:10,y:15},{direction:'up-left',distance:60},bounds);
 assert.equal(nearTopLeft.x,2);
 assert.equal(nearTopLeft.y,2);
});

test('drag-offset storage defaults unconfigured, persists round-trip, and survives corrupt JSON',()=>{
 const map=new Map();
 const store={get:k=>map.get(k)??null,set:(k,v)=>map.set(k,v)};

 assert.deepEqual(readDragOffsetPreference(store),{...DEFAULT_DRAG_OFFSET,configured:false});

 const saved=saveDragOffsetPreference(store,{direction:'up-left',distance:76},true);
 assert.deepEqual(saved,{direction:'up-left',distance:76,configured:true});
 assert.deepEqual(readDragOffsetPreference(store),{direction:'up-left',distance:76,configured:true});

 map.set(DRAG_OFFSET_KEY,'{broken');
 assert.deepEqual(readDragOffsetPreference(store),{...DEFAULT_DRAG_OFFSET,configured:false});
});

// ---------------------------------------------------------------------------
// 2. PuzzleBoard full-time virtual cursor (tap, decoration, grab, drag & tray)
// ---------------------------------------------------------------------------
test('PuzzleBoard: tapping shifts decoration & cursor to up-left immediately; grabbing aims via shifted cursor with zero jump',async t=>{
 const {board,state,ctx,cursors}=boardFixture(4,4);
 t.after(()=>board.destroy());
 await board.setImage('t.png');
 board.fit();
 board.dragOffset={direction:'up-left',distance:60};
 const drawnDecorations=[];
 board.selfDecoration={id:'cat-paw',title:'猫爪',artKey:'paw',color:'#f0a0a8'};
 board.drawDecoration=(value,rect)=>drawnDecorations.push({value,rect:{...rect}});

 // 1) Tapping the board immediately puts own decoration & shared cursor in the TOP-LEFT of the tap!
 const tap={id:1,x:240,y:440};
 const expectedOff=computeDragOffsetScreen(board.dragOffset,{pointer:tap,bounds:board.rect});
 board.input({type:'down',points:[tap],changed:[tap],pointerKind:'touch'});
 board.input({type:'up',points:[],changed:[tap],pointerKind:'touch'});
 board.draw(ctx);
 const selfDeco=drawnDecorations.at(-1);
 assert.ok(selfDeco,'self decoration drawn after tap');
 assert.ok(Math.abs(selfDeco.rect.x-(tap.x+expectedOff.x))<1.5,'decoration x shifted LEFT of tap');
 assert.ok(Math.abs(selfDeco.rect.y-(tap.y+expectedOff.y))<1.5,'decoration y shifted UP from tap');
 const tapCursor=board.worldToScreen(cursors.at(-1));
 assert.ok(Math.abs(tapCursor.x-(tap.x+expectedOff.x))<2&&Math.abs(tapCursor.y-(tap.y+expectedOff.y))<2,'shared cursor also shifted up-left on tap');

 // 2) Grabbing a piece by aiming the shifted cursor at it (finger placed bottom-right of piece)
 const group=state.groups.find(g=>!g.locked&&g.pieces.length===1);
 assert.ok(group);
 const piece=board.pieces[group.pieces[0]];
 const pw=board.board.width/state.cols,ph=board.board.height/state.rows;
 // Place group comfortably in the middle of the board
 const centerWorld={x:board.board.x+board.board.width/2,y:board.board.y+board.board.height/2};
 group.dx=centerWorld.x-(board.board.x+(piece.col+.5)*pw);
 group.dy=centerWorld.y-(board.board.y+(piece.row+.5)*ph);
 const pieceScreen=()=>{
  const wx=board.board.x+(piece.col+.5)*pw+group.dx;
  const wy=board.board.y+(piece.row+.5)*ph+group.dy;
  return {x:board.rect.x+board.camera.x+wx*board.camera.z,y:board.rect.y+board.camera.y+wy*board.camera.z};
 };
 const startPiece=pieceScreen();
 const rawOff=computeDragOffsetScreen(board.dragOffset);
 // Put finger at bottom-right of piece so virtual cursor lands right ON the piece!
 const fingerDown={id:2,x:startPiece.x-rawOff.x,y:startPiece.y-rawOff.y};
 board.input({type:'down',points:[fingerDown],changed:[fingerDown],pointerKind:'mouse'});
 await new Promise(r=>setTimeout(r,0));

 // Move finger (even with mouse in mobile simulator mode!) -> piece stays glued to shifted cursor with zero jump!
 const fingerMove={id:2,x:fingerDown.x+30,y:fingerDown.y-20};
 board.input({type:'move',points:[fingerMove],changed:[fingerMove],pointerKind:'mouse'});
 const movedPiece=pieceScreen();
 assert.ok(Math.abs(movedPiece.x-(startPiece.x+30))<2&&Math.abs(movedPiece.y-(startPiece.y-20))<2,'piece grabbed via virtual cursor moves 1:1 with zero jump');
 const dragCursor=board.worldToScreen(cursors.at(-1));
 assert.ok(Math.abs(dragCursor.x-movedPiece.x)<2&&Math.abs(dragCursor.y-movedPiece.y)<2,'cursor stays aligned with dragged piece');
 board.input({type:'up',points:[],changed:[fingerMove],pointerKind:'mouse'});

 // 3) On TapTap PC host, board ignores dragOffset completely even if configured
 const pc=boardFixture(4,4,{tapPc:true});
 t.after(()=>pc.board.destroy());
 await pc.board.setImage('t.png');
 pc.board.fit();
 pc.board.dragOffset={direction:'up-left',distance:60};
 const pcTap={id:3,x:200,y:380};
 pc.board.input({type:'down',points:[pcTap],changed:[pcTap],pointerKind:'mouse'});
 const pcCursor=pc.board.worldToScreen(pc.cursors.at(-1));
 assert.ok(Math.abs(pcCursor.x-pcTap.x)<2&&Math.abs(pcCursor.y-pcTap.y)<2,'TapTap PC never offsets pointer');
});

test('PuzzleBoard: tray pull-out places piece at virtual cursor immediately and still cancels when raw finger drops back on strip',async t=>{
 const {board,state,drops}=boardFixture(4,4);
 t.after(()=>board.destroy());
 await board.setImage('t.png');
 board.fit();
 board.dragOffset={direction:'up',distance:60};
 board.trayOpen=true;
 const v=board.trayLayout();
 const expectedGroup=v.groups[v.start];
 assert.ok(expectedGroup,'tray has a group in cell 0');
 const origin={dx:expectedGroup.dx,dy:expectedGroup.dy};
 const start={id:1,x:v.r.x+8+v.cellW/2,y:v.r.y+v.top+v.cellH/2};

 board.input({type:'down',points:[start],changed:[start],pointerKind:'touch'});
 const out={id:1,x:start.x,y:v.r.y-120};
 board.input({type:'move',points:[out],changed:[out],pointerKind:'touch'});
 await new Promise(r=>setTimeout(r,0));

 const piece=board.pieces[expectedGroup.pieces[0]];
 const ph=board.board.height/state.rows;
 const pieceY=board.rect.y+board.camera.y+(board.board.y+(piece.row+.5)*ph+expectedGroup.dy)*board.camera.z;
 assert.ok(Math.abs(pieceY-(out.y-60))<2,`tray pull-out piece sits at virtual cursor (pieceY=${pieceY}, fingerY=${out.y})`);

 const strip=board.trayFrame;
 const backOnStrip={id:1,x:strip.x+strip.w/2,y:strip.y+strip.h/2};
 board.input({type:'move',points:[backOnStrip],changed:[backOnStrip],pointerKind:'touch'});
 board.input({type:'up',points:[],changed:[backOnStrip],pointerKind:'touch'});
 assert.equal(drops.length,1,'returning raw finger to tray strip commits restored origin');
 assert.deepEqual(drops[0],{gid:expectedGroup.id,dx:origin.dx,dy:origin.dy},'group returns cleanly to original spot');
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

 f.tapButton('确认使用');
 assert.equal(f.app.modal,null);
 assert.equal(f.app.dragOffsetConfigured,true);
 assert.deepEqual(f.app.dragOffsetConfig,{direction:'up',distance:60});
 assert.deepEqual(f.board.dragOffset,{direction:'up',distance:60});
 assert.deepEqual(JSON.parse(f.storage.get(DRAG_OFFSET_KEY)),{direction:'up',distance:60,configured:true});

 f.render();
 assert.equal(f.app.modal,null,'never auto-pops after configured');

 const f2=appFixture({id:'taptap',w:390,h:844,fine:false,storageInit:[['jigsaw:room-guide:v1','done'],[DRAG_OFFSET_KEY,f.storage.get(DRAG_OFFSET_KEY)]]});
 f2.enterMockRoom();
 f2.render();
 assert.equal(f2.app.modal,null,'returning player with saved preference never sees first-time popup again');
});

test('Scheme A: first-time modal "关闭防遮挡" and close (×) both persist configured=true; desktop/TapTap PC never auto-pops',()=>{
 const fOff=appFixture({id:'taptap',w:390,h:844,fine:false});
 fOff.enterMockRoom();
 fOff.render();
 assert.equal(fOff.app.modal,'dragOffset');
 fOff.tapButton('关闭防遮挡');
 assert.equal(fOff.app.modal,null);
 assert.equal(fOff.app.dragOffsetConfig.direction,'off');
 assert.equal(fOff.board.dragOffset.direction,'off');
 assert.equal(JSON.parse(fOff.storage.get(DRAG_OFFSET_KEY)).configured,true);

 const fClose=appFixture({id:'taptap',w:390,h:844,fine:false});
 fClose.enterMockRoom();
 fClose.render();
 assert.equal(fClose.app.modal,'dragOffset');
 fClose.app.closeModal();
 assert.equal(fClose.app.modal,null);
 assert.equal(fClose.app.dragOffsetConfigured,true);
 assert.equal(JSON.parse(fClose.storage.get(DRAG_OFFSET_KEY)).configured,true);

 const fDesk=appFixture({id:'web',w:1280,h:800,fine:true});
 fDesk.enterMockRoom();
 fDesk.render();
 assert.equal(fDesk.app.modal,null);
 assert.equal(fDesk.board.dragOffset.direction,'off');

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
  const f=appFixture({id:'taptap',w:spec.w,h:spec.h,fine:false,storageInit:[['jigsaw:room-guide:v1','done'],[DRAG_OFFSET_KEY,JSON.stringify({direction:'up',distance:60,configured:true})]]});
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
  assert.deepEqual(state.fingerNorm,normAfterMove);

  // 2) Click 3 quick preset buttons (近 / 适中 / 远)
  f.tapButton('近');assert.equal(state.draft.distance,40);
  f.render();
  f.tapButton('远');assert.equal(state.draft.distance,84);
  f.render();
  f.tapButton('适中');assert.equal(state.draft.distance,60);
  f.render();

  // 3) Drag continuous slider (28..104, span 76 -> 25% = 47, 75% = 85)
  const track=state.sliderTrackRect,sy=track.y+track.h/2;
  const qx=track.x+track.w*.25;
  f.app.input({type:'down',points:[{id:2,x:qx,y:sy}],changed:[{id:2,x:qx,y:sy}]});
  assert.equal(state.activeControl?.kind,'slider');
  assert.equal(state.draft.distance,47);
  const hx=track.x+track.w*.75;
  f.app.input({type:'move',points:[{id:2,x:hx,y:sy}],changed:[{id:2,x:hx,y:sy}]});
  assert.equal(state.draft.distance,85);
  f.app.input({type:'up',points:[],changed:[{id:2,x:hx,y:sy}]});
  assert.equal(state.activeControl,null);

  // 4) Reset default & save
  state.draft.direction='up-left';
  f.render();
  assert.ok(f.texts.some(t=>t.includes('85')));
  f.tapButton('恢复默认');
  assert.deepEqual(state.draft,DEFAULT_DRAG_OFFSET);
  assert.equal(f.app.modal,'dragOffset');

  state.draft={direction:'up-right',distance:74};
  f.render();
  f.tapButton('保存设置');
  assert.equal(f.app.modal,null);
  assert.deepEqual(f.app.dragOffsetConfig,{direction:'up-right',distance:74});
  assert.deepEqual(f.board.dragOffset,{direction:'up-right',distance:74});
 });
}

test('both Settings modal and in-room 更多 (tools) modal expose 拖动防遮挡 and open the dedicated panel',()=>{
 const f=appFixture({id:'taptap',w:390,h:844,fine:false,storageInit:[['jigsaw:room-guide:v1','done'],[DRAG_OFFSET_KEY,JSON.stringify({direction:'up-left',distance:40,configured:true})]]});
 f.enterMockRoom();

 f.app.showModal('settings');
 f.render();
 const settingsBtn=f.buttons.find(b=>b.label==='拖动防遮挡 · 左上方 · 近');
 assert.ok(settingsBtn,'Settings modal shows current drag-offset summary');
 settingsBtn.fn();
 assert.equal(f.app.modal,'dragOffset');
 assert.equal(f.app.dragOffsetModal.firstTime,false);

 f.app.showModal('tools');
 f.render();
 const toolsBtn=f.buttons.find(b=>b.label==='拖动防遮挡 · 左上方 · 近');
 assert.ok(toolsBtn,'Room 更多 modal shows current drag-offset summary');
 toolsBtn.fn();
 assert.equal(f.app.modal,'dragOffset');
 assert.equal(f.app.dragOffsetModal.firstTime,false);
});
