import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {createFittedPuzzle} from '../lib/puzzle-engine.ts';
import {
 DEFAULT_TRAY_FLOAT_SIZE,
 DEFAULT_TRAY_SWIPE,
 flipTrayHand,
 flipTrayLandscapeMode,
 normalizeTrayFloatSize,
 normalizeTrayHand,
 normalizeTrayLandscapeMode,
 normalizeTraySwipe,
 readTrayFloatSizePreference,
 readTrayHandPreference,
 readTrayLandscapeModePreference,
 readTraySwipePreference,
 saveTrayFloatSizePreference,
 saveTrayHandPreference,
 saveTrayLandscapeModePreference,
 saveTraySwipePreference,
 TRAY_FLOAT_SIZE_KEY,
 TRAY_HAND_KEY,
 TRAY_LANDSCAPE_MODE_KEY,
 TRAY_SWIPE_KEY,
} from '../mobile/tray-preferences.ts';
import {
 PuzzleBoard,
 TRAY_FLOAT_FOOT_PX,
 TRAY_FLOAT_MIN_W,
 TRAY_HEAD_LANDSCAPE,
 TRAY_HEAD_PX,
 TRAY_STRIP_PX,
 TRAY_SWIPE_PX,
} from '../mobile/puzzle-board.ts';
import {boardThemeColors} from '../mobile/theme.ts';

const root=fileURLToPath(new URL('../',import.meta.url));
const appBundle=await build({
 absWorkingDir:root,
 stdin:{contents:'export {GameApp} from "./mobile/app"; export {Stage} from "./mobile/ui";',resolveDir:root,loader:'ts'},
 bundle:true,
 write:false,
 format:'esm',
 platform:'node',
 target:'es2020',
});
const {GameApp,Stage}=await import('data:text/javascript;base64,'+Buffer.from(appBundle.outputFiles[0].text+'\n//# sourceURL=tray-ergonomics-app.mjs').toString('base64'));

const h5Bundle=await build({
 absWorkingDir:root,
 stdin:{
  contents:'import React from "react"; import {renderToStaticMarkup} from "react-dom/server"; import {MobileTray} from "./h5/mobile-tray"; export function renderTray(props){return renderToStaticMarkup(React.createElement(MobileTray,props));}',
  resolveDir:root,
  loader:'tsx',
 },
 bundle:true,
 plugins:[{
  name:'resolve-node-packages',
  setup(b){
   b.onResolve({filter:/^(react(\/.*)?|react-dom(\/.*)?|lucide-react)$/},args=>({
    path:import.meta.resolve(args.path),
    external:true,
   }));
  },
 }],
 write:false,
 format:'esm',
 platform:'node',
 target:'es2020',
});
const {renderTray}=await import('data:text/javascript;base64,'+Buffer.from(h5Bundle.outputFiles[0].text+'\n//# sourceURL=tray-ergonomics-h5.mjs').toString('base64'));

function makePlatform({w=390,h=844,dpr=2}={}){
 const commands=[];
 let fillStyle='',strokeStyle='',font='';
 const ctxBase={
  get fillStyle(){return fillStyle;},
  set fillStyle(v){fillStyle=v;},
  get strokeStyle(){return strokeStyle;},
  set strokeStyle(v){strokeStyle=v;},
  get font(){return font;},
  set font(v){font=v;},
  measureText:value=>({width:String(value).length*6,actualBoundingBoxAscent:9,actualBoundingBoxDescent:2}),
  getTransform:()=>({a:dpr,e:0,f:0}),
  isPointInPath:()=>true,
  createLinearGradient:()=>({addColorStop(){}}),
  createRadialGradient:()=>({addColorStop(){}}),
 };
 const ctx=new Proxy(ctxBase,{
  get:(target,key)=>{
   if(key in target)return target[key];
   return (...args)=>{commands.push([key,fillStyle,strokeStyle,...args]);};
  },
 });
 const canvas=()=>({width:1,height:1,getContext:()=>ctx});
 const platform={
  config:{id:'taptap',apiBase:'/api',gameName:'拼图小窝'},
  ctx,
  commands,
  canvas:canvas(),
  createCanvas:canvas,
  createImage:()=>({naturalWidth:1600,naturalHeight:1200,set src(_v){queueMicrotask(()=>this.onload());}}),
  viewport:()=>({width:w,height:h,top:0,bottom:0,dpr}),
  onHide:()=>()=>{},
  onShow:()=>()=>{},
  frame:()=>1,
  cancelFrame(){},
 };
 return platform;
}

const pt=(x,y,id=1)=>({id,x,y});
const tap=(board,x,y,id=1)=>{
 board.input({type:'down',points:[pt(x,y,id)],changed:[pt(x,y,id)]});
 board.input({type:'up',points:[],changed:[pt(x,y,id)]});
};
const centerOf=(v,rect)=>({x:v.r.x+rect.x+rect.w/2,y:v.r.y+rect.y+rect.h/2});
const overlap=(a,b)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;

test('tray-preferences defaults right, normalizes invalid values, flips cleanly, and survives throwing storage',()=>{
 assert.equal(normalizeTrayHand(undefined),'right');
 assert.equal(normalizeTrayHand('other'),'right');
 assert.equal(normalizeTrayHand('left'),'left');
 assert.equal(flipTrayHand('right'),'left');
 assert.equal(flipTrayHand('left'),'right');

 const store=new Map();
 const storage={get:k=>store.get(k)??null,set:(k,v)=>store.set(k,v)};
 assert.equal(readTrayHandPreference(storage),'right');
 assert.equal(saveTrayHandPreference(storage,'left'),'left');
 assert.equal(store.get(TRAY_HAND_KEY),'left');
 assert.equal(readTrayHandPreference(storage),'left');
 assert.equal(saveTrayHandPreference(storage,'bogus'),'right');
 assert.equal(readTrayHandPreference(storage),'right');

 const broken={get(){throw new Error('denied');},set(){throw new Error('quota');}};
 assert.equal(readTrayHandPreference(broken),'right');
 assert.equal(saveTrayHandPreference(broken,'left'),'left');
});

test('right-handed default places × and ⇄ 左手 left while keeping 1/N and 下页 › in the right thumb zone, and v.hand mirrors live',async()=>{
 for(const [label,w,h,expectedTop]of [['portrait',390,844,TRAY_HEAD_PX],['landscape',844,390,TRAY_HEAD_LANDSCAPE]]){
  const p=makePlatform({w,h}),board=new PuzzleBoard(p,createFittedPuzzle('t',10,10,123),()=>{});
  board.setRect({x:0,y:0,w,h:h-80});
  await board.setImage('t.png');
  board.trayOpen=true;
  board.draw(p.ctx);

  const right=board.trayLayout();
  assert.equal(right.top,expectedTop,label+' header height');
  assert.equal(right.close.x<right.hand.x,true,label+' close precedes swap button on right hand');
  assert.equal(right.hand.x+right.hand.w<right.prev.x,true,label+' swap stays left of prev');
  assert.equal(right.prev.x+right.prev.w<right.next.x,true,label+' prev stays left of next');
  assert.ok(right.next.x+right.next.w>=right.r.w-12,label+' next is flush near the right edge');
  assert.equal(right.next.x-right.close.x-right.close.w>120,true,label+' close and next stay well separated');
  for(const [a,b]of [[right.close,right.hand],[right.hand,right.prev],[right.prev,right.next]]){
   assert.equal(overlap(a,b),false,label+' right controls never overlap');
  }
  assert.ok(right.prev.h+right.reach>=44,label+' prev has >= 44pt reachable tap height');
  assert.ok(right.next.h+right.reach>=44,label+' next has >= 44pt reachable tap height');
  assert.ok(right.hand.h+right.reach>=44,label+' hand toggle has >= 44pt reachable tap height');

  const labels=p.commands.filter(c=>c[0]==='fillText').map(c=>c[3]);
  assert.ok(labels.includes('⇄ 左手'),label+' shows ⇄ 左手 when right-handed');
  assert.ok(labels.includes('下页 ›'),label+' shows primary 下页 › label');
  assert.ok(p.commands.some(c=>c[0]==='fill'&&c[1]===boardThemeColors('light').trayPrimary),label+' fills active next button with light primary accent');

  p.commands.length=0;
  board.setTheme('dark');
  board.draw(p.ctx);
  assert.ok(p.commands.some(c=>c[0]==='fill'&&c[1]===boardThemeColors('dark').trayPrimary),label+' fills active next button with dark primary accent');
  board.setTheme('light');

  let callbackHand=null;
  board.onTrayHandChange=next=>{callbackHand=next;};
  const swapPt=centerOf(right,right.hand);
  tap(board,swapPt.x,swapPt.y);
  assert.equal(board.trayHand,'left',label+' tapping ⇄ switches board to left hand');
  assert.equal(callbackHand,'left',label+' callback fires on swap');

  p.commands.length=0;
  board.draw(p.ctx);
  const left=board.trayLayout();
  assert.equal(left.prev.x<left.next.x,true,label+' left hand keeps prev left of next');
  assert.equal(left.next.x+left.next.w<left.hand.x,true,label+' left hand places pager group on the left away from hand/close');
  assert.equal(left.hand.x+left.hand.w<left.close.x,true,label+' left hand puts swap left of close on the right');
  assert.ok(left.prev.x<=12,label+' left hand prev moves to far left edge');
  assert.ok(left.close.x+left.close.w>=left.r.w-12,label+' left hand close moves to far right edge');
  for(const [a,b]of [[left.prev,left.next],[left.next,left.hand],[left.hand,left.close]]){
   assert.equal(overlap(a,b),false,label+' left controls never overlap');
  }
  const leftLabels=p.commands.filter(c=>c[0]==='fillText').map(c=>c[3]);
  assert.ok(leftLabels.includes('⇄ 右手'),label+' shows ⇄ 右手 when left-handed');

  // Tapping above v.hand inside portrait/landscape upward reach also toggles back.
  tap(board,left.r.x+left.hand.x+left.hand.w/2,left.r.y+left.hand.y-4);
  assert.equal(board.trayHand,'right',label+' upward reach hit toggles back to right hand');
  board.destroy();
 }
});

test('horizontal swipe inside the tray or header pages cleanly without claiming pieces, while upward drag-out still pulls pieces out',async()=>{
 const p=makePlatform({w:390,h:844}),board=new PuzzleBoard(p,createFittedPuzzle('t',10,10,123),()=>{});
 board.setRect({x:0,y:0,w:390,h:760});
 await board.setImage('t.png');
 board.networkReady=true;
 let claims=0,moves=0,drops=0;
 board.network={
  canAcquire:()=>true,
  acquire:async()=>{claims++;return true;},
  move:()=>{moves++;},
  drop:async()=>{drops++;},
  release(){},
 };
 board.trayOpen=true;
 board.draw(p.ctx);
 const v=board.trayLayout();
 assert.ok(v.pages>2,'multi-page tray for swipe test');
 const startPage=board.trayPage;

 // 1. Swipe left across tray cells (> TRAY_SWIPE_PX) flips to next page without claiming.
 const cellX=v.r.x+8+v.cellW*2.5,cellY=v.r.y+v.top+v.cellH*0.5;
 board.input({type:'down',points:[pt(cellX,cellY)],changed:[pt(cellX,cellY)]});
 board.input({type:'move',points:[pt(cellX-TRAY_SWIPE_PX-4,cellY+2)],changed:[pt(cellX-TRAY_SWIPE_PX-4,cellY+2)]});
 board.input({type:'up',points:[],changed:[pt(cellX-TRAY_SWIPE_PX-4,cellY+2)]});
 await new Promise(r=>setTimeout(r,20));
 assert.equal(board.trayPage,startPage+1,'swipe left turns to page 2');
 assert.equal(claims,0,'horizontal swipe never claims or pulls a piece');
 assert.equal(moves,0);

 // 2. Quick horizontal release (>= 20pt even below TRAY_SWIPE_PX) swipes back to page 1.
 board.input({type:'down',points:[pt(cellX-22,cellY)],changed:[pt(cellX-22,cellY)]});
 board.input({type:'move',points:[pt(cellX-10,cellY)],changed:[pt(cellX-10,cellY)]});
 board.input({type:'up',points:[],changed:[pt(cellX,cellY)]});
 await new Promise(r=>setTimeout(r,20));
 assert.equal(board.trayPage,0,'quick right flick returns to page 1');
 assert.equal(claims,0,'quick flick still never claims a piece');

 // 3. Swiping right on page 0 stays at page 0 (no underflow).
 board.input({type:'down',points:[pt(cellX,cellY)],changed:[pt(cellX,cellY)]});
 board.input({type:'move',points:[pt(cellX+45,cellY)],changed:[pt(cellX+45,cellY)]});
 board.input({type:'up',points:[],changed:[pt(cellX+45,cellY)]});
 assert.equal(board.trayPage,0,'boundary swipe right keeps page 0');

 // 4. Swiping left on the opaque floating pager capsule flips forward, while the transparent center header gap passes gestures through to the table.
 const capX=v.r.x+(v.prev.x+v.prev.w+v.next.x)/2,capY=v.r.y+v.pager.y+v.pager.h/2;
 board.input({type:'down',points:[pt(capX,capY)],changed:[pt(capX,capY)]});
 board.input({type:'move',points:[pt(capX-TRAY_SWIPE_PX-6,capY)],changed:[pt(capX-TRAY_SWIPE_PX-6,capY)]});
 board.input({type:'up',points:[],changed:[pt(capX-TRAY_SWIPE_PX-6,capY)]});
 assert.equal(board.trayPage,1,'pager capsule swipe turns page');
 assert.equal(claims,0);

 const gapX=v.r.x+(v.hand.x+v.hand.w+v.swipe.x)/2,gapY=v.r.y+v.top/2,camBeforeGap={...board.camera};
 board.input({type:'down',points:[pt(gapX,gapY)],changed:[pt(gapX,gapY)]});
 board.input({type:'move',points:[pt(gapX-40,gapY)],changed:[pt(gapX-40,gapY)]});
 board.input({type:'up',points:[],changed:[pt(gapX-40,gapY)]});
 assert.equal(board.trayPage,1,'dragging in the transparent center header gap does not hijack tray paging');
 assert.notEqual(board.camera.x,camBeforeGap.x,'transparent center header gap passes pan gestures directly to the board');

 // 5. Mostly upward drag from a cell still pulls the piece out cleanly.
 board.input({type:'down',points:[pt(cellX,cellY)],changed:[pt(cellX,cellY)]});
 board.input({type:'move',points:[pt(cellX+2,cellY-18)],changed:[pt(cellX+2,cellY-18)]});
 await new Promise(r=>setTimeout(r,20));
 assert.equal(claims,1,'upward drag-out still claims and lifts the piece');
 assert.ok(board.trayDrag,'tray shrinks into pull-out strip');
 board.input({type:'up',points:[],changed:[pt(cellX+2,cellY-18)]});
 await new Promise(r=>setTimeout(r,20));
 assert.equal(drops,1,'drag-out finishes cleanly');
 board.destroy();
});

test('GameApp syncs trayHand across room entries, persists toggle to storage, and shows feedback toast',async()=>{
 const storage=new Map([['jigsaw:room-guide:v1','done']]);
 const p=makePlatform({w:390,h:844});
 p.randomId=()=>'rid-1';
 p.storage={get:k=>storage.get(k)??null,set:(k,v)=>storage.set(k,v),remove:k=>storage.delete(k)};
 globalThis.matchMedia=()=>({matches:false});
 const prevWindow=globalThis.window,prevDoc=globalThis.document;
 globalThis.window=Object.assign(new EventTarget(),{innerWidth:390,innerHeight:844,location:{href:'http://localhost/'}});
 globalThis.document={hidden:false,createElement:()=>p.createCanvas()};
 try{
  const stage=new Stage(p,v=>v),notes=[];
  const client={
   config:{capabilities:{soloLocalPlay:true,energy:false}},
   profile:{name:'小拼',level:5,xp:10,xpToNext:100,code:'P1',collection:{},supply:{create:2,energy:1},ownedRooms:[]},
   asset:v=>v,
   fetchLike:async()=>Response.json({}),
  };
  const app=new GameApp(p,client,stage);
  app.note=text=>notes.push(text);
  app.ready=true;
  app.privacyAccepted=true;
  const makeTicket=id=>({
   token:'tok-'+id,
   playerId:'a'.repeat(32),
   cachedOffline:true,
   room:{
    id,
    title:'海风',
    visibility:'solo',
    puzzle:createFittedPuzzle('seaside',4,4,123),
    revision:1,
    serverTime:Date.now(),
    expiresAt:Date.now()+60000,
    startedAt:null,
    completedAt:null,
    members:[{id:'a'.repeat(32),name:'小拼',color:'#5b8b70',lastSeen:Date.now()}],
    leases:{},
    image:'t.png',
   },
  });

  await app.attachTicket(makeTicket('1'.repeat(32)));
  assert.ok(app.board,'first room attaches board');
  assert.equal(app.board.trayHand,'right','fresh storage starts right-handed');

  app.board.setRect({x:0,y:80,w:390,h:680});
  app.board.trayOpen=true;
  app.board.draw(p.ctx);
  let v=app.board.trayLayout();
  let c=centerOf(v,v.hand);
  tap(app.board,c.x,c.y);
  assert.equal(app.board.trayHand,'left','tapping tray swap inside room toggles board to left');
  assert.equal(storage.get(TRAY_HAND_KEY),'left','toggling persists to platform.storage');
  assert.equal(notes.at(-1),'托盘翻页已换到左边（左手顺手）');

  await app.attachTicket(makeTicket('2'.repeat(32)));
  assert.ok(app.board,'second room attaches board');
  assert.equal(app.board.trayHand,'left','next room restores persisted left hand');

  app.board.setRect({x:0,y:80,w:390,h:680});
  app.board.trayOpen=true;
  app.board.draw(p.ctx);
  v=app.board.trayLayout();
  c=centerOf(v,v.hand);
  tap(app.board,c.x,c.y);
  assert.equal(app.board.trayHand,'right');
  assert.equal(storage.get(TRAY_HAND_KEY),'right');
  assert.equal(notes.at(-1),'托盘翻页已换到右边（右手顺手）');
  app.leaveRoom();
 }finally{
  globalThis.window=prevWindow;
  globalThis.document=prevDoc;
 }
});

test('H5 MobileTray renders inline 换左手/换右手 button beside ×, data-tray-hand, and accented 下页 button',()=>{
 const state=createFittedPuzzle('h5-test',6,5,123);
 const prevStorage=globalThis.localStorage;
 const store=new Map();
 globalThis.localStorage={
  getItem:k=>store.get(k)??null,
  setItem:(k,v)=>store.set(k,v),
  removeItem:k=>store.delete(k),
 };
 try{
  const rightHtml=renderTray({state,getTable:()=>null,onClose:()=>{}});
  assert.match(rightHtml,/data-tray-hand="right"/);
  assert.match(rightHtml,/class="mobile-tray-hand"/);
  assert.match(rightHtml,/换左手/);
  assert.match(rightHtml,/class="mobile-tray-next"[^>]*><span>下页<\/span>/);
  const closePos=rightHtml.indexOf('mobile-tray-close'),handPos=rightHtml.indexOf('mobile-tray-hand');
  assert.ok(closePos>0&&handPos>closePos,'inline hand toggle renders right next to close ×');

  store.set(TRAY_HAND_KEY,'left');
  const leftHtml=renderTray({state,getTable:()=>null,onClose:()=>{}});
  assert.match(leftHtml,/data-tray-hand="left"/);
  assert.match(leftHtml,/换右手/);

  assert.match(rightHtml,/data-tray-mode="dock"/);
  assert.match(rightHtml,/class="mobile-tray-mode"[^>]*><span>悬浮框<\/span>/);
  assert.equal(/class="mobile-tray-float-bar"/.test(rightHtml),false,'docked tray hides float slider bar');

  store.set(TRAY_LANDSCAPE_MODE_KEY,'float');
  store.set(TRAY_FLOAT_SIZE_KEY,'0.75');
  const floatHtml=renderTray({state,getTable:()=>null,onClose:()=>{}});
  assert.match(floatHtml,/data-tray-mode="float"/);
  assert.match(floatHtml,/class="mobile-tray-mode"[^>]*><span>固底<\/span>/);
  assert.match(floatHtml,/class="mobile-tray-size"[^>]*value="75"/);
  assert.match(floatHtml,/--tray-float-width:424px/);
 }finally{
  globalThis.localStorage=prevStorage;
 }
});

test('landscape mode and float-size preferences default safely, clamp [0, 1], persist, and survive broken storage',()=>{
 assert.equal(normalizeTrayLandscapeMode(undefined),'dock');
 assert.equal(normalizeTrayLandscapeMode('float'),'float');
 assert.equal(normalizeTrayLandscapeMode('other'),'dock');
 assert.equal(flipTrayLandscapeMode('dock'),'float');
 assert.equal(flipTrayLandscapeMode('float'),'dock');

 assert.equal(normalizeTrayFloatSize(undefined),DEFAULT_TRAY_FLOAT_SIZE);
 assert.equal(normalizeTrayFloatSize('not-num'),DEFAULT_TRAY_FLOAT_SIZE);
 assert.equal(normalizeTrayFloatSize(-2),0);
 assert.equal(normalizeTrayFloatSize(3.5),1);
 assert.equal(normalizeTrayFloatSize('0.624'),0.62);

 const store=new Map();
 const storage={get:k=>store.get(k)??null,set:(k,v)=>store.set(k,v)};
 assert.equal(readTrayLandscapeModePreference(storage),'dock');
 assert.equal(readTrayFloatSizePreference(storage),DEFAULT_TRAY_FLOAT_SIZE);
 assert.equal(saveTrayLandscapeModePreference(storage,'float'),'float');
 assert.equal(saveTrayFloatSizePreference(storage,0.8),0.8);
 assert.equal(readTrayLandscapeModePreference(storage),'float');
 assert.equal(readTrayFloatSizePreference(storage),0.8);

 const broken={get(){throw new Error('denied');},set(){throw new Error('quota');}};
 assert.equal(readTrayLandscapeModePreference(broken),'dock');
 assert.equal(readTrayFloatSizePreference(broken),DEFAULT_TRAY_FLOAT_SIZE);
 assert.equal(saveTrayLandscapeModePreference(broken,'float'),'float');
 assert.equal(saveTrayFloatSizePreference(broken,0.9),0.9);
});

test('landscape dock ↔ float toggle, header dragging, size slider, and pull-out work seamlessly and clamp inside bounds',async()=>{
 const p=makePlatform({w:844,h:390}),board=new PuzzleBoard(p,createFittedPuzzle('t',10,10,123),()=>{});
 board.setRect({x:0,y:0,w:844,h:390});
 board.previewTopInset=58;
 await board.setImage('t.png');
 board.networkReady=true;
 let dropped=0,lastDrop=null;
 board.network={canAcquire:()=>true,acquire:async()=>true,move(){},drop:async(id,dx,dy)=>{dropped++;lastDrop={id,dx,dy};},release(){}};
 board.trayOpen=true;
 board.draw(p.ctx);

 const docked=board.trayLayout();
 assert.equal(board.trayFloating,false,'landscape starts docked at bottom by default');
 assert.ok(docked.mode,'docked landscape exposes mode switch pill');
 assert.equal(docked.slider,null,'docked mode shows no float size slider');
 assert.ok(docked.r.w>800,'docked tray spans width');

 const modes=[],sizes=[];
 board.onTrayLandscapeModeChange=m=>modes.push(m);
 board.onTrayFloatSizeChange=s=>sizes.push(s);

 // Switch to free-floating adjustable box.
 const modePt=centerOf(docked,docked.mode);
 tap(board,modePt.x,modePt.y);
 assert.equal(board.trayLandscapeMode,'float');
 assert.equal(board.trayFloating,true);
 assert.deepEqual(modes,['float']);

 p.commands.length=0;
 board.draw(p.ctx);
 let fl=board.trayLayout();
 assert.equal(fl.floating,true);
 assert.equal(fl.foot,TRAY_FLOAT_FOOT_PX);
 assert.ok(fl.slider&&fl.grip&&fl.mode,'floating tray exposes slider, drag grip, and dock mode switch');
 assert.ok(fl.r.w<docked.r.w*0.6,'floating box is compact and unobtrusive');
 assert.ok(fl.r.x+fl.r.w>=844-16&&fl.r.y+fl.r.h>=390-16,'floating box opens cleanly in bottom-right');
 assert.ok(p.commands.some(c=>c[0]==='fillText'&&c[3]==='⊟ 固底'),'shows ⊟ 固底 pill on floating box');
 assert.ok(p.commands.some(c=>c[0]==='fillText'&&c[3]==='大小'),'shows size slider label');

 // Drag top grip to move box into top-left corner, staying clamped below header.
 const gripPt=centerOf(fl,fl.grip);
 board.input({type:'down',points:[pt(gripPt.x,gripPt.y)],changed:[pt(gripPt.x,gripPt.y)]});
 board.input({type:'move',points:[pt(gripPt.x-1000,gripPt.y-1000)],changed:[pt(gripPt.x-1000,gripPt.y-1000)]});
 board.input({type:'up',points:[],changed:[pt(gripPt.x-1000,gripPt.y-1000)]});
 fl=board.trayLayout();
 assert.equal(fl.r.x,8,'drag clamps to left table margin');
 assert.equal(fl.r.y,58,'drag clamps safely below top header bar');

 // Slide the bottom size slider up to max, then down to min.
 const tr=fl.slider,slX=fl.r.x+tr.x+tr.w*board.trayFloatSize,slY=fl.r.y+tr.y+tr.h/2;
 board.input({type:'down',points:[pt(slX,slY)],changed:[pt(slX,slY)]});
 board.input({type:'move',points:[pt(slX+300,slY)],changed:[pt(slX+300,slY)]});
 board.input({type:'up',points:[],changed:[pt(slX+300,slY)]});
 assert.equal(board.trayFloatSize,1,'sliding right reaches max size');
 assert.equal(sizes.at(-1),1,'slider release emits size callback');
 const big=board.trayLayout();
 assert.ok(big.r.w>fl.r.w&&big.columns>fl.columns,'larger slider expands box width and piece columns');

 board.input({type:'down',points:[pt(big.r.x+big.slider.x+big.slider.w,big.r.y+big.slider.y+big.slider.h/2)],changed:[pt(big.r.x+big.slider.x+big.slider.w,big.r.y+big.slider.y+big.slider.h/2)]});
 board.input({type:'move',points:[pt(big.r.x-200,big.r.y+big.slider.y+big.slider.h/2)],changed:[pt(big.r.x-200,big.r.y+big.slider.y+big.slider.h/2)]});
 board.input({type:'up',points:[],changed:[pt(big.r.x-200,big.r.y+big.slider.y+big.slider.h/2)]});
 assert.equal(board.trayFloatSize,0,'sliding left reaches min size');
 const tiny=board.trayLayout();
 assert.equal(tiny.r.w,TRAY_FLOAT_MIN_W,'min slider width matches compact minimum');

 // Pulling a piece out from the floating box keeps its full-size translucent return zone;
 // dropping outside/below the floating box places on table, while releasing inside returns to origin.
 const firstGroup=tiny.groups[tiny.start],firstOrigin={dx:firstGroup.dx,dy:firstGroup.dy};
 const cellX=tiny.r.x+8+tiny.cellW/2,cellY=tiny.r.y+tiny.top+tiny.cellH/2;
 board.input({type:'down',points:[pt(cellX,cellY)],changed:[pt(cellX,cellY)]});
 board.input({type:'move',points:[pt(cellX,cellY-28)],changed:[pt(cellX,cellY-28)]});
 await new Promise(r=>setTimeout(r,20));
 assert.ok(board.trayDrag,'floating pull-out enters tray drag-out mode');
 assert.deepEqual(board.trayLayout().r,tiny.r,'floating pull-out keeps full box size as return zone');
 board.input({type:'move',points:[pt(500,300)],changed:[pt(500,300)]});
 board.input({type:'up',points:[],changed:[pt(500,300)]});
 await new Promise(r=>setTimeout(r,20));
 assert.equal(dropped,1);
 assert.ok(Math.hypot(lastDrop.dx-firstOrigin.dx,lastDrop.dy-firstOrigin.dy)>5,'dropping below top-left floating box places on board instead of returning');

 // Pulling another piece out and releasing inside the floating return zone returns it cleanly to origin.
 const secondGroup=board.trayLayout().groups[board.trayLayout().start],secondOrigin={dx:secondGroup.dx,dy:secondGroup.dy};
 board.input({type:'down',points:[pt(cellX,cellY)],changed:[pt(cellX,cellY)]});
 board.input({type:'move',points:[pt(cellX,cellY-28)],changed:[pt(cellX,cellY-28)]});
 await new Promise(r=>setTimeout(r,20));
 board.input({type:'move',points:[pt(500,300)],changed:[pt(500,300)]});
 const insideBox=pt(tiny.r.x+tiny.r.w/2,tiny.r.y+tiny.r.h/2);
 board.input({type:'move',points:[insideBox],changed:[insideBox]});
 board.input({type:'up',points:[],changed:[insideBox]});
 await new Promise(r=>setTimeout(r,20));
 assert.equal(dropped,2);
 assert.deepEqual({dx:lastDrop.dx,dy:lastDrop.dy},secondOrigin,'releasing inside floating box returns piece to origin');

 // Toggle back to bottom dock cleanly via ⊟ 固底.
 const back=board.trayLayout();
 const dockPt=centerOf(back,back.mode);
 tap(board,dockPt.x,dockPt.y);
 assert.equal(board.trayLandscapeMode,'dock');
 assert.equal(board.trayFloating,false);
 assert.deepEqual(modes,['float','dock']);
 board.destroy();
});

test('open tray auto-hides unplaced loose table pieces while keeping placed pieces and revealing only the tapped located piece',async()=>{
 const p=makePlatform({w:844,h:390}),state=createFittedPuzzle('t',4,3,123);
 state.groups[0].locked=true;
 const board=new PuzzleBoard(p,state,()=>{});
 board.setRect({x:0,y:0,w:844,h:390});
 board.previewTopInset=58;
 await board.setImage('t.png');
 board.fit();
 board.networkReady=true;
 board.network={canAcquire:()=>true,acquire:async()=>true,move(){},drop:async()=>{},release(){}};

 const tableAtlasDraws=()=>p.commands.filter(c=>c[0]==='drawImage'&&c[3]===board.atlas).length;
 const placedDraws=()=>p.commands.filter(c=>c[0]==='drawImage'&&c[3]===board.placedSurface?.canvas).length;
 const tableSpotOf=group=>{
  const id=group.pieces[0],piece=board.pieces[id],pw=board.board.width/state.cols,ph=board.board.height/state.rows;
  return board.worldToScreen({x:board.board.x+(piece.col+.5)*pw+group.dx,y:board.board.y+(piece.row+.5)*ph+group.dy});
 };

 // Closed tray: all loose pieces render on table and can be hit directly.
 p.commands.length=0;
 board.draw(p.ctx);
 assert.equal(tableAtlasDraws(),11,'closed tray renders all 11 loose pieces');
 assert.ok(placedDraws()>=1,'locked piece layer renders');
 const targetLoose=state.groups[2];
 assert.equal(board.groupAt(tableSpotOf(targetLoose))?.id,targetLoose.id,'closed tray hits loose piece on table');

 // Open tray: loose table pieces hide automatically while locked pieces stay on the board.
 board.trayOpen=true;
 p.commands.length=0;
 board.draw(p.ctx);
 assert.equal(tableAtlasDraws(),0,'open tray hides all unplaced loose pieces on table');
 assert.ok(placedDraws()>=1,'locked placed pieces remain visible when tray is open');
 assert.equal(board.groupAt(tableSpotOf(targetLoose)),null,'hidden loose piece cannot be picked up from desk');

 // Tap a piece in the tray (点选定位): ONLY that one piece temporarily appears with focus highlight.
 const v=board.trayLayout(),firstTrayGroup=v.groups[0];
 const cellCenter={x:v.r.x+8+v.cellW*0.5,y:v.r.y+v.top+v.cellH*0.5};
 tap(board,cellCenter.x,cellCenter.y);
 assert.equal(board.focusedPiece,firstTrayGroup.pieces[0]);
 p.commands.length=0;
 board.draw(p.ctx);
 assert.equal(tableAtlasDraws(),firstTrayGroup.pieces.length,'only the 1 tapped located group appears on table');
 assert.ok(p.commands.some(c=>c[0]==='stroke'&&c[2]===boardThemeColors('light').focus),'located piece draws focus highlight');
 assert.equal(board.groupAt(tableSpotOf(firstTrayGroup))?.id,firstTrayGroup.id,'located piece on table is interactive');

 // Switching locate to another tray piece reveals only the newly located one.
 const secondTrayGroup=v.groups[1];
 tap(board,v.r.x+8+v.cellW*1.5,v.r.y+v.top+v.cellH*0.5);
 assert.equal(board.focusedPiece,secondTrayGroup.pieces[0]);
 p.commands.length=0;
 board.draw(p.ctx);
 assert.equal(tableAtlasDraws(),secondTrayGroup.pieces.length,'switching focus reveals only the new piece');
 assert.equal(board.groupAt(tableSpotOf(firstTrayGroup)),null,'previous unplaced piece hides again');
 assert.equal(board.groupAt(tableSpotOf(secondTrayGroup))?.id,secondTrayGroup.id,'newly located piece is interactive');

 // Closing the tray restores all remaining loose pieces and clears locate highlight.
 board.trayOpen=false;
 board.fit();
 p.commands.length=0;
 board.draw(p.ctx);
 assert.equal(board.focusedPiece,null);
 assert.equal(tableAtlasDraws(),11,'closing tray restores all unplaced table pieces');
 board.destroy();
});

test('pulled-out pieces stay visible on the board after release and only vanish back into the tray when dragged into the fixed return zone',async()=>{
 for(const mode of ['dock','float']){
  const p=makePlatform({w:844,h:390}),state=createFittedPuzzle('t',4,3,123);
  state.groups[0].locked=true;
  const board=new PuzzleBoard(p,state,()=>{});
  board.setRect({x:0,y:0,w:844,h:390});
  board.previewTopInset=58;
  board.trayLandscapeMode=mode;
  await board.setImage('t.png');
  board.fit();
  board.networkReady=true;
  const events=[];
  board.network={canAcquire:()=>true,acquire:async id=>(events.push(['claim',id]),true),move(){},drop:async(id,dx,dy)=>events.push(['drop',id,dx,dy]),release:id=>events.push(['release',id])};

  const tableAtlasDraws=()=>p.commands.filter(c=>c[0]==='drawImage'&&c[3]===board.atlas).length;
  const texts=()=>p.commands.filter(c=>c[0]==='fillText').map(c=>c[3]);
  const screenOf=group=>{
   const id=group.pieces[0],piece=board.pieces[id],pw=board.board.width/state.cols,ph=board.board.height/state.rows;
   return board.worldToScreen({x:board.board.x+(piece.col+.5)*pw+group.dx,y:board.board.y+(piece.row+.5)*ph+group.dy});
  };
  const pt=(x,y,id=1)=>({id,x,y});

  board.trayOpen=true;
  p.commands.length=0;board.draw(p.ctx);
  assert.equal(tableAtlasDraws(),0,mode+': opening tray hides all loose pieces initially');

  // 1. Pull piece A out of the tray and release on the table (outside the return zone).
  let v=board.trayLayout();
  const groupA=v.groups[0],startA=pt(v.r.x+8+v.cellW*0.5,v.r.y+v.top+v.cellH*0.5);
  const dropSpotA=pt(260,150);
  board.input({type:'down',points:[startA],changed:[startA]});
  board.input({type:'move',points:[dropSpotA],changed:[dropSpotA]});
  board.input({type:'up',points:[],changed:[dropSpotA]});
  await new Promise(r=>setTimeout(r,10));

  p.commands.length=0;board.draw(p.ctx);
  assert.equal(tableAtlasDraws(),1,mode+': piece A stays visible on the table after releasing outside the return zone');
  assert.equal(board.groupAt(screenOf(groupA))?.id,groupA.id,mode+': piece A remains grabbable on the table');
  assert.equal(board.trayLayout().groups.some(g=>g.id===groupA.id),false,mode+': piece A leaves the tray grid while on the table');

  // 2. Pull a second piece B out onto the table: BOTH stay visible on the table.
  v=board.trayLayout();
  const groupB=v.groups[0],startB=pt(v.r.x+8+v.cellW*0.5,v.r.y+v.top+v.cellH*0.5);
  const dropSpotB=pt(380,150);
  board.input({type:'down',points:[startB],changed:[startB]});
  board.input({type:'move',points:[dropSpotB],changed:[dropSpotB]});
  board.input({type:'up',points:[],changed:[dropSpotB]});
  await new Promise(r=>setTimeout(r,10));

  p.commands.length=0;board.draw(p.ctx);
  assert.equal(tableAtlasDraws(),2,mode+': both pulled pieces stay visible on the table');

  // 3. Pick piece A up directly from the table and move it elsewhere on the table: tray displays return box, releasing outside keeps it on the table.
  const pickA=screenOf(groupA),nudgeA=pt(200,140);
  board.input({type:'down',points:[pt(pickA.x,pickA.y)],changed:[pt(pickA.x,pickA.y)]});
  board.input({type:'move',points:[nudgeA],changed:[nudgeA]});
  p.commands.length=0;board.draw(p.ctx);
  assert.ok(texts().includes('↓ 拖回此处 · 放回托盘'),mode+': dragging a tabletop piece shows the return drop zone');
  board.input({type:'up',points:[],changed:[nudgeA]});
  await new Promise(r=>setTimeout(r,10));
  p.commands.length=0;board.draw(p.ctx);
  assert.equal(tableAtlasDraws(),2,mode+': moving piece A on the table and releasing outside still keeps it visible');

  // 4. Pick piece A up from the table, drag it INTO the fixed return zone, and release: NOW it vanishes from the table and returns to the tray!
  const pickA2=screenOf(groupA),trayRect=board.trayLayout().r,returnSpot=pt(trayRect.x+trayRect.w/2,trayRect.y+trayRect.h/2);
  board.input({type:'down',points:[pt(pickA2.x,pickA2.y)],changed:[pt(pickA2.x,pickA2.y)]});
  board.input({type:'move',points:[returnSpot],changed:[returnSpot]});
  p.commands.length=0;board.draw(p.ctx);
  assert.ok(texts().includes('↓ 松手放回托盘'),mode+': return box highlights when tabletop piece is dragged inside');
  board.input({type:'up',points:[],changed:[returnSpot]});
  await new Promise(r=>setTimeout(r,10));

  p.commands.length=0;board.draw(p.ctx);
  assert.equal(tableAtlasDraws(),1,mode+': releasing inside the fixed return box hides piece A from the table while piece B stays');
  assert.equal(board.groupAt(screenOf(groupA)),null,mode+': stowed piece A is no longer hittable on the table');
  assert.equal(board.trayLayout().groups.some(g=>g.id===groupA.id),true,mode+': stowed piece A reappears in the tray');
  assert.equal(board.groupAt(screenOf(groupB))?.id,groupB.id,mode+': piece B still stays interactive on the table');

  // 5. Merging piece B with another pulled piece C keeps the merged group on the table until dragged into the return zone.
  const groupC=board.trayLayout().groups.find(g=>g.id!==groupA.id&&g.id!==groupB.id);
  assert.ok(groupC);
  const idxC=board.trayLayout().groups.indexOf(groupC),vC=board.trayLayout();
  const startC=pt(vC.r.x+(vC.floating?7:8)+(idxC%vC.columns+0.5)*vC.cellW,vC.r.y+vC.top+(Math.floor(idxC/vC.columns)+0.5)*vC.cellH);
  board.input({type:'down',points:[startC],changed:[startC]});
  board.input({type:'move',points:[pt(320,145)],changed:[pt(320,145)]});
  board.input({type:'up',points:[],changed:[pt(320,145)]});
  await new Promise(r=>setTimeout(r,10));
  const mergedState=structuredClone(board.state);
  const mTarget=mergedState.groups.find(g=>g.id===groupB.id);
  const mOther=mergedState.groups.find(g=>g.id===groupC.id);
  mTarget.pieces.push(...mOther.pieces);
  mergedState.groups=mergedState.groups.filter(g=>g.id!==groupC.id);
  board.syncRemote(mergedState,{},new Set(),false);
  p.commands.length=0;board.draw(p.ctx);
  assert.equal(tableAtlasDraws(),2,mode+': merged 2-piece group stays visible on the table');
  assert.equal(board.trayLayout().groups.some(g=>g.id===groupB.id),false,mode+': merged tabletop group is not duplicated in tray');

  // Dragging the merged group into the fixed return box stows both pieces back into the tray.
  const mergedGroup=board.state.groups.find(g=>g.id===groupB.id);
  const pickMerged=screenOf(mergedGroup),retBox=board.trayLayout().r,retPt=pt(retBox.x+retBox.w/2,retBox.y+retBox.h/2);
  board.input({type:'down',points:[pt(pickMerged.x,pickMerged.y)],changed:[pt(pickMerged.x,pickMerged.y)]});
  board.input({type:'move',points:[retPt],changed:[retPt]});
  board.input({type:'up',points:[],changed:[retPt]});
  await new Promise(r=>setTimeout(r,10));
  p.commands.length=0;board.draw(p.ctx);
  assert.equal(tableAtlasDraws(),0,mode+': merged group disappears from table only after dragging into return zone');
  assert.equal(board.trayLayout().groups.some(g=>g.id===groupB.id),true,mode+': merged group reappears in tray');
  board.destroy();
 }
});

test('GameApp persists trayLandscapeMode and trayFloatSize across rooms and shows mode toast',async()=>{
 const storage=new Map([['jigsaw:room-guide:v1','done']]);
 const p=makePlatform({w:844,h:390});
 p.randomId=()=>'rid-2';
 p.storage={get:k=>storage.get(k)??null,set:(k,v)=>storage.set(k,v),remove:k=>storage.delete(k)};
 globalThis.matchMedia=()=>({matches:false});
 const prevWindow=globalThis.window,prevDoc=globalThis.document;
 globalThis.window=Object.assign(new EventTarget(),{innerWidth:844,innerHeight:390,location:{href:'http://localhost/'}});
 globalThis.document={hidden:false,createElement:()=>p.createCanvas()};
 try{
  const stage=new Stage(p,v=>v),notes=[];
  const client={
   config:{capabilities:{soloLocalPlay:true,energy:false}},
   profile:{name:'小拼',level:5,xp:10,xpToNext:100,code:'P1',collection:{},supply:{create:2,energy:1},ownedRooms:[]},
   asset:v=>v,
   fetchLike:async()=>Response.json({}),
  };
  const app=new GameApp(p,client,stage);
  app.note=text=>notes.push(text);
  app.ready=true;
  app.privacyAccepted=true;
  const makeTicket=id=>({
   token:'tok-'+id,
   playerId:'a'.repeat(32),
   cachedOffline:true,
   room:{
    id,
    title:'山岚',
    visibility:'solo',
    puzzle:createFittedPuzzle('landscape',4,4,123),
    revision:1,
    serverTime:Date.now(),
    expiresAt:Date.now()+60000,
    startedAt:null,
    completedAt:null,
    members:[{id:'a'.repeat(32),name:'小拼',color:'#5b8b70',lastSeen:Date.now()}],
    leases:{},
    image:'t.png',
   },
  });

  await app.attachTicket(makeTicket('3'.repeat(32)));
  app.board.setRect({x:0,y:0,w:844,h:390});
  app.board.previewTopInset=58;
  assert.equal(app.board.trayLandscapeMode,'dock','landscape room starts docked by default');
  app.board.trayOpen=true;
  app.board.draw(p.ctx);

  let v=app.board.trayLayout();
  let modePt=centerOf(v,v.mode);
  tap(app.board,modePt.x,modePt.y);
  assert.equal(app.board.trayLandscapeMode,'float');
  assert.equal(storage.get(TRAY_LANDSCAPE_MODE_KEY),'float');
  assert.equal(notes.at(-1),'已切为自由悬浮小框，可拖动位置与调整大小');

  // Adjust slider & lift to persist custom size.
  v=app.board.trayLayout();
  const slPt={x:v.r.x+v.slider.x+v.slider.w*0.82,y:v.r.y+v.slider.y+v.slider.h/2};
  app.board.input({type:'down',points:[pt(slPt.x,slPt.y)],changed:[pt(slPt.x,slPt.y)]});
  app.board.input({type:'up',points:[],changed:[pt(slPt.x,slPt.y)]});
  assert.ok(Number(storage.get(TRAY_FLOAT_SIZE_KEY))>0.65,'persists adjusted float size');
  const savedSize=app.board.trayFloatSize;

  // Next room restores both float mode and saved size automatically.
  await app.attachTicket(makeTicket('4'.repeat(32)));
  assert.equal(app.board.trayLandscapeMode,'float');
  assert.equal(app.board.trayFloatSize,savedSize);

  app.board.setRect({x:0,y:0,w:844,h:390});
  app.board.trayOpen=true;
  app.board.draw(p.ctx);
  v=app.board.trayLayout();
  const handPt=centerOf(v,v.hand);
  tap(app.board,handPt.x,handPt.y);
  assert.equal(app.board.trayHand,'left','can toggle left/right hand directly inside floating mode');
  const leftFloat=app.board.trayLayout();
  assert.ok(leftFloat.prev.x<leftFloat.next.x&&leftFloat.next.x+leftFloat.next.w<leftFloat.hand.x&&leftFloat.hand.x+leftFloat.hand.w<leftFloat.close.x,'mirrored floating controls stay ordered without overlap');
  for(const pair of [[leftFloat.prev,leftFloat.next],[leftFloat.next,leftFloat.grip],[leftFloat.grip,leftFloat.hand],[leftFloat.hand,leftFloat.close]]){
   assert.equal(overlap(pair[0],pair[1]),false,'mirrored floating controls never overlap');
  }
  modePt=centerOf(leftFloat,leftFloat.mode);
  tap(app.board,modePt.x,modePt.y);
  assert.equal(app.board.trayLandscapeMode,'dock');
  assert.equal(storage.get(TRAY_LANDSCAPE_MODE_KEY),'dock');
  assert.equal(notes.at(-1),'已固定在屏幕下方');
  app.leaveRoom();
 }finally{
  globalThis.window=prevWindow;
  globalThis.document=prevDoc;
 }
});

test('PuzzleTable setTrayOpen hides loose pieces except located focusedPiece and restores on close',async()=>{
 const {PuzzleTable}=await import('../lib/puzzle-table.ts');
 const prevDoc=globalThis.document,prevWin=globalThis.window,prevRo=globalThis.ResizeObserver,prevPath=globalThis.Path2D,prevDpr=globalThis.devicePixelRatio,prevRaf=globalThis.requestAnimationFrame,prevCaf=globalThis.cancelAnimationFrame;
 const drawCtx=()=>{
  let strokeStyle='';
  const ops=[];
  const base={
   get strokeStyle(){return strokeStyle;},
   set strokeStyle(v){strokeStyle=v;},
   isPointInPath:()=>true,
   measureText:()=>({width:24}),
   createRadialGradient:()=>({addColorStop(){}}),
   createLinearGradient:()=>({addColorStop(){}}),
  };
  return {ops,ctx:new Proxy(base,{get:(t,k)=>k in t?t[k]:(...a)=>ops.push([k,...a]),set:(t,k,v)=>(t[k]=v,true)})};
 };
 const main=drawCtx();
 const mkCanvas=()=>{const d=drawCtx();return{width:844,height:390,style:{},dataset:{},parentElement:null,focus(){},addEventListener(){},removeEventListener(){},getBoundingClientRect:()=>({left:0,top:0,width:844,height:390}),getContext:()=>d.ctx};};
 const rootCanvas={...mkCanvas(),getContext:()=>main.ctx};
 let rafCb=null;
 const flushRaf=()=>{while(rafCb){const fn=rafCb;rafCb=null;fn();}};
 globalThis.ResizeObserver=class{observe(){}disconnect(){}};
 globalThis.Path2D=class{constructor(d){this.d=d;}};
 globalThis.window={setInterval,clearInterval};
 globalThis.devicePixelRatio=1;
 globalThis.requestAnimationFrame=fn=>{rafCb=fn;return 1;};
 globalThis.cancelAnimationFrame=()=>{rafCb=null;};
 globalThis.document={hidden:false,createElement:()=>mkCanvas(),addEventListener(){},removeEventListener(){}};
 let table=null;
 try{
  const state=createFittedPuzzle('web-hide',4,3,123);
  state.groups[0].locked=true;
  const img={naturalWidth:600,naturalHeight:400};
  table=new PuzzleTable(rootCanvas,state,img,()=>{},()=>{},{mobileFeedback:true});
  table.width=844;table.height=390;table.fit();
  const imgDraws=()=>main.ops.filter(o=>o[0]==='drawImage').length;
  const pointOf=group=>{
   const id=group.pieces[0],piece=table.pieces[id],pw=table.board.width/state.cols,ph=table.board.height/state.rows;
   return{x:table.board.x+(piece.col+.5)*pw+group.dx,y:table.board.y+(piece.row+.5)*ph+group.dy};
  };

  main.ops.length=0;table.draw(false);flushRaf();
  const allDraws=imgDraws();
  assert.ok(allDraws>=state.cols*state.rows,'closed tray draws all pieces');
  assert.equal(table.groupAt(pointOf(state.groups[2]).x,pointOf(state.groups[2]).y)?.id,state.groups[2].id);

  table.setTrayOpen(true);
  main.ops.length=0;table.draw(false);flushRaf();
  const hiddenDraws=imgDraws();
  assert.ok(hiddenDraws<allDraws,'open tray hides unplaced loose pieces on Web table');
  assert.equal(table.groupAt(pointOf(state.groups[2]).x,pointOf(state.groups[2]).y),undefined);

  const looseId=state.groups[2].pieces[0];
  assert.equal(table.focusMobilePiece(looseId,48),true);
  main.ops.length=0;table.draw(false);flushRaf();
  assert.equal(imgDraws(),hiddenDraws+state.groups[2].pieces.length,'focusMobilePiece reveals only the located piece');
  assert.equal(table.groupAt(pointOf(state.groups[2]).x,pointOf(state.groups[2]).y)?.id,state.groups[2].id);

  table.setTrayOpen(false);
  main.ops.length=0;table.draw(false);flushRaf();
  assert.equal(imgDraws(),allDraws,'closing tray restores all loose pieces');
 }finally{
  table?.destroy();
  globalThis.document=prevDoc;
  globalThis.window=prevWin;
  globalThis.ResizeObserver=prevRo;
  globalThis.Path2D=prevPath;
  globalThis.devicePixelRatio=prevDpr;
  globalThis.requestAnimationFrame=prevRaf;
  globalThis.cancelAnimationFrame=prevCaf;
 }
});

test('piece tray renders on the topmost room layer above gift, diagnostics, lock, chat, top bar and 原图, and beats them on touch when overlapped',async()=>{
 const storage=new Map([
  ['jigsaw:room-guide:v1','done'],
  ['jigsaw:drag-offset:v1',JSON.stringify({configured:true,enabled:false})],
 ]);
 const p=makePlatform({w:844,h:390,dpr:1});
 p.randomId=()=>'rid-top';
 p.storage={get:k=>storage.get(k)??null,set:(k,v)=>storage.set(k,v),remove:k=>storage.delete(k)};
 globalThis.matchMedia=()=>({matches:false});
 const prevWindow=globalThis.window,prevDoc=globalThis.document;
 globalThis.window=Object.assign(new EventTarget(),{innerWidth:844,innerHeight:390,location:{href:'http://localhost/'}});
 globalThis.document={hidden:false,createElement:()=>p.createCanvas()};
 let app=null;
 try{
  const stage=new Stage(p,v=>v);
  const client={
   config:{capabilities:{soloLocalPlay:true,energy:false}},
   profile:{name:'小拼',level:5,xp:10,xpToNext:100,code:'P1',collection:{},giftProgress:3,giftCount:1,supply:{create:2,energy:1},ownedRooms:[]},
   asset:v=>v,
   fetchLike:async()=>Response.json({}),
  };
  app=new GameApp(p,client,stage);
  app.ready=true;
  app.privacyAccepted=true;
  app.adminDiagEnabled=true;
  app.lockButtonEnabled=true;
  app.minimapEnabled=false;
  app.landscapeToolsOpen=true;
  const puzzle=createFittedPuzzle('top-layer',10,8,123);
  await app.attachTicket({
   token:'tok-top',
   playerId:'a'.repeat(32),
   cachedOffline:true,
   room:{
    id:'5'.repeat(32),
    title:'自定义拼图',
    visibility:'solo',
    puzzle,
    revision:1,
    serverTime:Date.now(),
    expiresAt:Date.now()+60000,
    startedAt:null,
    completedAt:null,
    members:[{id:'a'.repeat(32),name:'小拼',color:'#5b8b70',lastSeen:Date.now()}],
    leases:{},
    image:'t.png',
   },
  });
  app.imageReady=true;
  app.roomViewPending=false;
  app.chatBubble={message:{id:1,name:'小满',text:'一起拼吧',playerId:'p',code:'c'},until:Date.now()+5000};
  app.trayLandscapeMode='float';
  app.trayFloatSize=0.45;
  const board=app.board;
  board.showPreview=true;
  board.trayOpen=true;

  // Record exact paint order of every in-room HUD element vs the tray overlay.
  const order=[];
  const origOverlay=board.drawTrayOverlay.bind(board);
  board.drawTrayOverlay=ctx=>{order.push('trayOverlay');return origOverlay(ctx);};
  for(const [name,key] of [
   ['topBar','drawRoomTopBar'],
   ['toolColumn','drawToolColumn'],
   ['gift','drawRoomGift'],
   ['lock','drawBoardQuickTools'],
   ['chatBubble','drawChatBubble'],
   ['diagnostics','drawAdminDiagnostics'],
  ]){
   const orig=app[key].bind(app);
   app[key]=(...args)=>{order.push(name);return orig(...args);};
  }

  // First draw lays out the room & tray; then drag floating box to top-left (8, headerTop+58) directly over 礼包 and 诊断.
  stage.begin();app.draw();
  let fl=board.trayLayout();
  const gripPt=centerOf(fl,fl.grip);
  app.input({type:'down',points:[pt(gripPt.x,gripPt.y)],changed:[pt(gripPt.x,gripPt.y)]});
  app.input({type:'move',points:[pt(gripPt.x-1000,gripPt.y-1000)],changed:[pt(gripPt.x-1000,gripPt.y-1000)]});
  app.input({type:'up',points:[],changed:[pt(gripPt.x-1000,gripPt.y-1000)]});

  order.length=0;
  stage.begin();app.draw();
  fl=board.trayLayout();
  assert.equal(fl.r.x,8,'floating tray rests in top-left corner over gift and diagnostics');
  assert.equal(fl.r.y,app.roomHeaderTop()+58);
  assert.equal(order.at(-1),'trayOverlay','tray overlay paints last above every room HUD control');
  for(const hud of ['topBar','toolColumn','gift','lock','chatBubble','diagnostics']){
   assert.ok(order.indexOf(hud)>=0&&order.indexOf(hud)<order.indexOf('trayOverlay'),`trayOverlay paints above ${hud}`);
  }

  // 1. Tapping floating tray's × (which sits directly on top of 礼包) closes the tray instead of opening tasks!
  const closePt=centerOf(fl,fl.close);
  assert.equal(stage.hasHit(closePt.x,closePt.y),true,'setup: underlying gift hit box sits directly behind floating tray ×');
  app.input({type:'down',points:[pt(closePt.x,closePt.y)],changed:[pt(closePt.x,closePt.y)]});
  app.input({type:'up',points:[],changed:[pt(closePt.x,closePt.y)]});
  assert.equal(board.trayOpen,false,'tapping × over gift closes the tray');
  assert.equal(app.route,'room','underlying gift does not hijack the tap or navigate away');
  assert.equal(app.modal,null,'underlying gift does not open the floating tasks modal');

  // 2. Re-open floating tray over 诊断: tapping a left piece or ⊟ 固定 (directly over the 诊断 pill) hits the tray, not 诊断!
  board.trayOpen=true;
  app.trayFloatSize=0;
  stage.begin();app.draw();
  fl=board.trayLayout();
  const diagCellPt={x:fl.r.x+7+fl.cellW*0.5,y:fl.r.y+fl.top+fl.padTop+fl.cellH*1.5};
  assert.equal(stage.hasHit(diagCellPt.x,diagCellPt.y),true,'setup: underlying diagnostics pill sits directly behind floating tray left piece');
  app.input({type:'down',points:[pt(diagCellPt.x,diagCellPt.y)],changed:[pt(diagCellPt.x,diagCellPt.y)]});
  app.input({type:'up',points:[],changed:[pt(diagCellPt.x,diagCellPt.y)]});
  assert.equal(app.adminDiagExpanded,false,'tapping floating tray piece over diagnostics never expands diagnostics');
  assert.notEqual(board.focusedPiece,null,'tapping floating tray piece over diagnostics locates that tray piece');

  const modePt=centerOf(fl,fl.mode);
  assert.equal(stage.hasHit(modePt.x,modePt.y),true,'setup: underlying diagnostics pill sits directly behind floating tray ⊟ 固定');
  app.input({type:'down',points:[pt(modePt.x,modePt.y)],changed:[pt(modePt.x,modePt.y)]});
  app.input({type:'up',points:[],changed:[pt(modePt.x,modePt.y)]});
  assert.equal(board.trayLandscapeMode,'dock','tapping ⊟ 固定 over diagnostics switches tray to dock');
  assert.equal(app.adminDiagExpanded,false,'underlying diagnostics pill does not steal the tap');

  // 3. Docked tray ALSO paints above 原图 thumbnail and beats it on touch when 原图 is dragged underneath the docked tray.
  stage.begin();app.draw();
  const docked=board.trayLayout();
  const cardMid={x:docked.r.x+docked.r.w/2,y:docked.r.y+docked.top+docked.card.h/2};
  board.previewThumb={x:cardMid.x-30,y:cardMid.y-20,w:60,h:40};
  board.input({type:'down',points:[pt(cardMid.x,cardMid.y)],changed:[pt(cardMid.x,cardMid.y)]});
  board.input({type:'up',points:[],changed:[pt(cardMid.x,cardMid.y)]});
  assert.equal(board.previewZoomed,false,'docked tray beats an underlying 原图 thumbnail on touch');

  // 4. When the tray no longer covers 礼包, tapping 礼包 still works normally (opens tasks modal in landscape).
  stage.begin();app.draw();
  const giftTap={x:24,y:app.roomHeaderTop()+58+20};
  assert.equal(board.trayCapturesPoint(giftTap,false),false,'gift is uncovered once tray is docked at bottom');
  app.input({type:'down',points:[pt(giftTap.x,giftTap.y)],changed:[pt(giftTap.x,giftTap.y)]});
  app.input({type:'up',points:[],changed:[pt(giftTap.x,giftTap.y)]});
  assert.equal(app.modal==='tasks'||app.route==='tasks',true,'uncovered gift icon opens tasks normally');

  // 5. While a modal (e.g. settings) is open, the modal still beats the tray on touch.
  app.route='room';
  app.trayLandscapeMode='float';
  app.showModal('settings');
  stage.begin();app.draw();
  assert.equal(app.trayClaimsPoint(closePt.x,closePt.y),false,'open modal blocks tray clicks cleanly');
 }finally{
  app?.leaveRoom();
  globalThis.window=prevWindow;
  globalThis.document=prevDoc;
 }
});

test('tray-swipe preference defaults enabled, normalizes flags, persists 1/0, and survives broken storage',()=>{
 assert.equal(DEFAULT_TRAY_SWIPE,true);
 assert.equal(normalizeTraySwipe(undefined),true);
 assert.equal(normalizeTraySwipe('unknown'),true);
 assert.equal(normalizeTraySwipe(true),true);
 assert.equal(normalizeTraySwipe('1'),true);
 assert.equal(normalizeTraySwipe('true'),true);
 assert.equal(normalizeTraySwipe('on'),true);
 assert.equal(normalizeTraySwipe(false),false);
 assert.equal(normalizeTraySwipe('0'),false);
 assert.equal(normalizeTraySwipe('false'),false);
 assert.equal(normalizeTraySwipe('off'),false);

 const store=new Map();
 const storage={get:k=>store.get(k)??null,set:(k,v)=>store.set(k,v)};
 assert.equal(readTraySwipePreference(storage),true);
 assert.equal(saveTraySwipePreference(storage,false),false);
 assert.equal(store.get(TRAY_SWIPE_KEY),'0');
 assert.equal(readTraySwipePreference(storage),false);
 assert.equal(saveTraySwipePreference(storage,true),true);
 assert.equal(store.get(TRAY_SWIPE_KEY),'1');
 assert.equal(readTraySwipePreference(storage),true);

 const broken={get(){throw new Error('denied');},set(){throw new Error('quota');}};
 assert.equal(readTraySwipePreference(broken),true);
 assert.equal(saveTraySwipePreference(broken,false),false);
});

test('tray horizontal swipe toggle pill sits beside pager across portrait, docked landscape, and floating box (both hands) and cleanly disables swipe paging while keeping drag-out & button paging',async()=>{
 const cases=[
  {label:'portrait-360',w:360,h:780,mode:'dock',size:0.45,onText:'横划开',offText:'横划关'},
  {label:'portrait-390',w:390,h:844,mode:'dock',size:0.45,onText:'横划开',offText:'横划关'},
  {label:'landscape-dock',w:844,h:390,mode:'dock',size:0.45,onText:'横划翻页开',offText:'横划翻页关'},
  {label:'float-min',w:844,h:390,mode:'float',size:0,onText:'划开',offText:'划关'},
  {label:'float-mid',w:844,h:390,mode:'float',size:0.45,onText:'横划开',offText:'横划关'},
  {label:'float-max',w:844,h:390,mode:'float',size:1,onText:'横划开',offText:'横划关'},
 ];
 for(const c of cases){
  const p=makePlatform({w:c.w,h:c.h}),board=new PuzzleBoard(p,createFittedPuzzle('t',10,10,123),()=>{});
  board.setRect({x:0,y:0,w:c.w,h:c.h});
  if(c.mode==='float'){board.previewTopInset=58;board.trayLandscapeMode='float';board.trayFloatSize=c.size;}
  await board.setImage('t.png');
  board.trayOpen=true;
  for(const hand of ['right','left']){
   board.trayHand=hand;
   board.traySwipeEnabled=true;
   p.commands.length=0;board.draw(p.ctx);
   const v=board.trayLayout();
   assert.ok(v.swipe,`${c.label}/${hand}: exposes swipe rect`);
   if(hand==='right'){
    assert.ok(v.swipe.x+v.swipe.w<v.prev.x&&v.prev.x-(v.swipe.x+v.swipe.w)<=6,`${c.label}/right: swipe sits right beside prev`);
   }else{
    assert.ok(v.next.x+v.next.w<v.swipe.x&&v.swipe.x-(v.next.x+v.next.w)<=6,`${c.label}/left: swipe mirrors right beside next`);
   }
   const controls=[v.close,v.hand,v.mode,v.grip,v.swipe,v.prev,v.next].filter(Boolean);
   for(let i=0;i<controls.length;i++)for(let j=i+1;j<controls.length;j++){
    assert.equal(overlap(controls[i],controls[j]),false,`${c.label}/${hand}: controls ${i} and ${j} never overlap`);
   }
   if(c.mode==='float')assert.ok(v.grip&&v.grip.w>=18,`${c.label}/${hand}: floating header keeps usable drag grip`);
   else assert.ok(v.swipe.h+v.reach>=44,`${c.label}/${hand}: docked swipe toggle has >= 44pt reachable tap height`);
   const onTexts=p.commands.filter(cmd=>cmd[0]==='fillText').map(cmd=>cmd[3]);
   assert.ok(onTexts.includes(c.onText),`${c.label}/${hand}: shows ${c.onText} when enabled`);
   assert.ok(p.commands.some(cmd=>cmd[0]==='fill'&&cmd[1]===boardThemeColors('light').traySwipeOn),`${c.label}/${hand}: uses light ON fill`);

   // Dark theme renders dedicated dark ON palette.
   p.commands.length=0;board.setTheme('dark');board.draw(p.ctx);
   assert.ok(p.commands.some(cmd=>cmd[0]==='fill'&&cmd[1]===boardThemeColors('dark').traySwipeOn),`${c.label}/${hand}: uses dark ON fill`);
   board.setTheme('light');

   // Tapping the swipe toggle switches to OFF immediately and updates label + muted fill.
   const events=[];board.onTraySwipeChange=enabled=>events.push(enabled);
   const tapPt=centerOf(v,v.swipe);
   tap(board,tapPt.x,tapPt.y);
   assert.equal(board.traySwipeEnabled,false,`${c.label}/${hand}: tap toggles swipe off`);
   assert.deepEqual(events,[false]);
   p.commands.length=0;board.draw(p.ctx);
   const offTexts=p.commands.filter(cmd=>cmd[0]==='fillText').map(cmd=>cmd[3]);
   assert.ok(offTexts.includes(c.offText),`${c.label}/${hand}: shows ${c.offText} when disabled`);
   assert.ok(p.commands.some(cmd=>cmd[0]==='fill'&&cmd[1]===boardThemeColors('light').traySwipeOff),`${c.label}/${hand}: uses light OFF fill`);

   // Upward reach tap above docked pill toggles back ON.
   if(c.mode==='dock'){
    tap(board,v.r.x+v.swipe.x+v.swipe.w/2,v.r.y+v.swipe.y-6);
    assert.equal(board.traySwipeEnabled,true,`${c.label}/${hand}: upward reach tap toggles swipe back on`);
   }
  }
  board.destroy();
 }

 // Functional interaction test: OFF stops horizontal swipe paging on cells & pager capsule, turns horizontal cell drag into immediate piece pull-out, while ‹ / 下页 buttons keep working.
 const p=makePlatform({w:390,h:844}),board=new PuzzleBoard(p,createFittedPuzzle('t',10,10,123),()=>{});
 board.setRect({x:0,y:0,w:390,h:760});
 await board.setImage('t.png');
 board.networkReady=true;
 let claims=0,drops=0;
 board.network={canAcquire:()=>true,acquire:async()=>{claims++;return true;},move(){},drop:async()=>{drops++;},release(){}};
 board.trayOpen=true;
 board.draw(p.ctx);
 const v=board.trayLayout();
 assert.ok(v.pages>2);

 // Turn horizontal swipe OFF via the button.
 const sw=centerOf(v,v.swipe);
 tap(board,sw.x,sw.y);
 assert.equal(board.traySwipeEnabled,false);

 // 1. Horizontal swipe on pager capsule does NOT turn page when OFF.
 const capX=v.r.x+(v.prev.x+v.prev.w+v.next.x)/2,capY=v.r.y+v.pager.y+v.pager.h/2;
 board.input({type:'down',points:[pt(capX,capY)],changed:[pt(capX,capY)]});
 board.input({type:'move',points:[pt(capX-TRAY_SWIPE_PX-12,capY)],changed:[pt(capX-TRAY_SWIPE_PX-12,capY)]});
 board.input({type:'up',points:[],changed:[pt(capX-TRAY_SWIPE_PX-12,capY)]});
 assert.equal(board.trayPage,0,'pager capsule horizontal drag does not flip page when swipe is off');

 // 2. Horizontal drag on a tray piece cell pulls the piece out instead of flipping the page.
 const cellX=v.r.x+8+v.cellW*2.5,cellY=v.r.y+v.top+v.padTop+v.cellH*0.5;
 board.input({type:'down',points:[pt(cellX,cellY)],changed:[pt(cellX,cellY)]});
 board.input({type:'move',points:[pt(cellX-TRAY_SWIPE_PX-10,cellY)],changed:[pt(cellX-TRAY_SWIPE_PX-10,cellY)]});
 await new Promise(r=>setTimeout(r,20));
 assert.equal(board.trayPage,0,'horizontal drag on piece cell never flips page when swipe is off');
 assert.ok(board.trayDrag,'horizontal drag on piece cell immediately pulls piece out when swipe is off');
 assert.equal(claims,1,'piece is acquired cleanly');
 board.input({type:'up',points:[],changed:[pt(cellX-TRAY_SWIPE_PX-10,cellY)]});
 await new Promise(r=>setTimeout(r,20));
 assert.equal(drops,1);

 // 3. Tapping 下页 › and ‹ still turn pages cleanly while swipe is off.
 const nextPt=centerOf(v,v.next),prevPt=centerOf(v,v.prev);
 tap(board,nextPt.x,nextPt.y);
 assert.equal(board.trayPage,1,'下页 button still turns forward when swipe is off');
 tap(board,prevPt.x,prevPt.y);
 assert.equal(board.trayPage,0,'‹ button still turns back when swipe is off');

 // 4. Re-enabling the toggle restores horizontal swipe paging without claiming a piece.
 tap(board,sw.x,sw.y);
 assert.equal(board.traySwipeEnabled,true);
 board.input({type:'down',points:[pt(cellX,cellY)],changed:[pt(cellX,cellY)]});
 board.input({type:'move',points:[pt(cellX-TRAY_SWIPE_PX-10,cellY)],changed:[pt(cellX-TRAY_SWIPE_PX-10,cellY)]});
 board.input({type:'up',points:[],changed:[pt(cellX-TRAY_SWIPE_PX-10,cellY)]});
 await new Promise(r=>setTimeout(r,20));
 assert.equal(board.trayPage,1,'re-enabling toggle restores horizontal swipe paging');
 assert.equal(claims,1,'swipe after re-enabling does not claim a piece');
 board.destroy();
});

test('GameApp persists traySwipeEnabled across rooms, syncs toggle to storage, and shows feedback toast',async()=>{
 const storage=new Map([
  ['jigsaw:room-guide:v1','done'],
  ['jigsaw:drag-offset:v1',JSON.stringify({configured:true,enabled:false})],
 ]);
 const p=makePlatform({w:390,h:844});
 p.randomId=()=>'rid-swipe';
 p.storage={get:k=>storage.get(k)??null,set:(k,v)=>storage.set(k,v),remove:k=>storage.delete(k)};
 globalThis.matchMedia=()=>({matches:false});
 const prevWindow=globalThis.window,prevDoc=globalThis.document;
 globalThis.window=Object.assign(new EventTarget(),{innerWidth:390,innerHeight:844,location:{href:'http://localhost/'}});
 globalThis.document={hidden:false,createElement:()=>p.createCanvas()};
 let app=null;
 try{
  const stage=new Stage(p,v=>v),notes=[];
  const client={
   config:{capabilities:{soloLocalPlay:true,energy:false}},
   profile:{name:'小拼',level:5,xp:10,xpToNext:100,code:'P1',collection:{},supply:{create:2,energy:1},ownedRooms:[]},
   asset:v=>v,
   fetchLike:async()=>Response.json({}),
  };
  app=new GameApp(p,client,stage);
  app.note=text=>notes.push(text);
  app.ready=true;
  app.privacyAccepted=true;
  const makeTicket=id=>({
   token:'tok-'+id,
   playerId:'a'.repeat(32),
   cachedOffline:true,
   room:{
    id,
    title:'微风书屋',
    visibility:'solo',
    puzzle:createFittedPuzzle('swipe-persist',6,5,123),
    revision:1,
    serverTime:Date.now(),
    expiresAt:Date.now()+60000,
    startedAt:null,
    completedAt:null,
    members:[{id:'a'.repeat(32),name:'小拼',color:'#5b8b70',lastSeen:Date.now()}],
    leases:{},
    image:'t.png',
   },
  });

  await app.attachTicket(makeTicket('6'.repeat(32)));
  assert.equal(app.board.traySwipeEnabled,true,'fresh storage starts with swipe paging enabled');
  app.imageReady=true;app.roomViewPending=false;
  app.board.trayOpen=true;
  stage.begin();app.draw();

  let v=app.board.trayLayout();
  let sw=centerOf(v,v.swipe);
  app.input({type:'down',points:[pt(sw.x,sw.y)],changed:[pt(sw.x,sw.y)]});
  app.input({type:'up',points:[],changed:[pt(sw.x,sw.y)]});
  assert.equal(app.board.traySwipeEnabled,false,'tapping swipe toggle inside room disables swipe paging');
  assert.equal(storage.get(TRAY_SWIPE_KEY),'0','disabling persists 0 to platform.storage');
  assert.equal(notes.at(-1),'已关闭托盘横划翻页，拖碎片防误翻');

  await app.attachTicket(makeTicket('7'.repeat(32)));
  assert.equal(app.board.traySwipeEnabled,false,'next room restores disabled swipe preference automatically');
  app.imageReady=true;app.roomViewPending=false;
  app.board.trayOpen=true;
  stage.begin();app.draw();

  v=app.board.trayLayout();
  sw=centerOf(v,v.swipe);
  app.input({type:'down',points:[pt(sw.x,sw.y)],changed:[pt(sw.x,sw.y)]});
  app.input({type:'up',points:[],changed:[pt(sw.x,sw.y)]});
  assert.equal(app.board.traySwipeEnabled,true,'tapping again re-enables swipe paging');
  assert.equal(storage.get(TRAY_SWIPE_KEY),'1','re-enabling persists 1 to platform.storage');
  assert.equal(notes.at(-1),'已开启托盘横划翻页');
 }finally{
  app?.leaveRoom();
  globalThis.window=prevWindow;
  globalThis.document=prevDoc;
 }
});
