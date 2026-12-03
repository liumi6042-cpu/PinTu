import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {createFittedPuzzle} from '../lib/puzzle-engine.ts';
import {
 flipTrayHand,
 normalizeTrayHand,
 readTrayHandPreference,
 saveTrayHandPreference,
 TRAY_HAND_KEY,
} from '../mobile/tray-preferences.ts';
import {
 PuzzleBoard,
 TRAY_HEAD_LANDSCAPE,
 TRAY_HEAD_PX,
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

 // 4. Swiping left on the tray header blank space also pages forward.
 const hdrX=v.r.x+(v.hand.x+v.hand.w+v.prev.x)/2,hdrY=v.r.y+v.top/2;
 board.input({type:'down',points:[pt(hdrX,hdrY)],changed:[pt(hdrX,hdrY)]});
 board.input({type:'move',points:[pt(hdrX-TRAY_SWIPE_PX-6,hdrY)],changed:[pt(hdrX-TRAY_SWIPE_PX-6,hdrY)]});
 board.input({type:'up',points:[],changed:[pt(hdrX-TRAY_SWIPE_PX-6,hdrY)]});
 assert.equal(board.trayPage,1,'header blank swipe turns page');
 assert.equal(claims,0);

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
 }finally{
  globalThis.localStorage=prevStorage;
 }
});
