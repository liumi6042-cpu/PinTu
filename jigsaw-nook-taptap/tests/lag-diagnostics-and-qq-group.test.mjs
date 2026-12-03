import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {LagMonitor,PLAYER_QQ_GROUP} from '../mobile/lag-monitor.ts';

const root=fileURLToPath(new URL('../',import.meta.url));
const bundle=await build({
 absWorkingDir:root,
 stdin:{contents:'export {GameApp} from "./mobile/app"; export {Stage} from "./mobile/ui";',resolveDir:root,loader:'ts'},
 bundle:true,write:false,format:'esm',platform:'node',target:'es2020'
});
const {GameApp,Stage}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text+'\n//# sourceURL=lag-diag-qq-test-bundle.mjs').toString('base64'));

test('LagMonitor ignores warmup/background resume and detects render stalls, slow network, and disconnect with cooldown',()=>{
 let now=1_000_000;
 const m=new LagMonitor();
 m.resetRoom(now);
 m.markRoomReady(now);

 // During 2.5s warmup, even slow frames never fire an alert.
 now+=1000;
 assert.equal(m.recordFrame({now,gapMs:500,drawMs:180,painted:true,active:true,context:'300片/拖动'}),false);
 assert.equal(m.snapshot(now).activeAlert,null);

 // Healthy 60fps frames after warmup never alert and report ~60fps.
 now+=2000;
 for(let i=0;i<10;i++){
  now+=16;
  assert.equal(m.recordFrame({now,gapMs:16,drawMs:4,painted:true,active:true}),false);
 }
 const healthy=m.snapshot(now);
 assert.equal(healthy.activeAlert,null);
 assert.ok(healthy.fps>=55&&healthy.fps<=65,'healthy fps: '+healthy.fps);

 // 5 consecutive slow continuous painted frames trigger render lag alert.
 now+=150;m.recordFrame({now,gapMs:150,drawMs:90,painted:true,active:true,interacting:true,context:'500片/拖动'});
 now+=150;m.recordFrame({now,gapMs:150,drawMs:95,painted:true,active:true,interacting:true,context:'500片/拖动'});
 now+=150;m.recordFrame({now,gapMs:150,drawMs:92,painted:true,active:true,interacting:true,context:'500片/拖动'});
 now+=150;m.recordFrame({now,gapMs:150,drawMs:94,painted:true,active:true,interacting:true,context:'500片/拖动'});
 now+=150;
 assert.equal(m.recordFrame({now,gapMs:150,drawMs:96,painted:true,active:true,interacting:true,context:'500片/拖动'}),true);
 const alerted=m.snapshot(now);
 assert.ok(alerted.activeAlert);
 assert.equal(alerted.activeAlert.kind,'render');
 assert.match(alerted.activeAlert.title,/检测到画面卡顿/);
 assert.equal(alerted.events.length,1);

 // Cooldown (5 min) prevents alert spam while still recording events into ring buffer after 5s throttle.
 now+=6000;
 assert.equal(m.recordNetwork({now,action:'drop',ms:4200,status:200,active:true,context:'500片'}),false);
 assert.equal(m.snapshot(now).events.length,2,'network lag event is still recorded during alert cooldown');
 assert.equal(m.snapshot(now).events.at(-1).kind,'network');

 // After 15s, banner expires cleanly via pruneAlert.
 now+=10000;
 assert.equal(m.pruneAlert(now),true);
 assert.equal(m.snapshot(now).activeAlert,null);

 // After cooldown (>5 min), a 5s continuous disconnect triggers reconnect alert.
 now+=300000;
 assert.equal(m.recordConnection({now,connected:false,active:true}),false);
 now+=5100;
 assert.equal(m.recordConnection({now,connected:false,active:true}),true);
 assert.equal(m.snapshot(now).activeAlert?.kind,'reconnect');

 // Returning from background resets warmup so resume spike is ignored.
 m.markHidden(now);
 now+=60000;
 m.markShown(now);
 now+=500;
 assert.equal(m.recordFrame({now,gapMs:600,drawMs:450,painted:true,active:true,interacting:true}),false);

 // Muting for room suppresses further alerts until resetRoom.
 m.muteForRoom();
 now+=310000;
 assert.equal(m.recordFrame({now,gapMs:600,drawMs:450,painted:true,active:true,interacting:true}),false);
 assert.equal(m.snapshot(now).activeAlert,null);
});

function uiFixture(platformId='taptap'){
 const texts=[],buttons=[],hits=[],copied=[],notes=[],alerts=[],storage=new Map();
 const ctx=new Proxy({measureText:v=>({width:String(v).length*6})},{get:(t,k)=>t[k]??(()=>{}),set:(t,k,v)=>(t[k]=v,true)});
 const platform={
  config:{id:platformId,apiBase:'https://jigsawnook.online/h5-mobile-v3',gameName:'拼图小窝',development:false},
  canvas:{width:780,height:1688,style:{},getContext:()=>ctx},
  createImage:()=>({naturalWidth:1,naturalHeight:1}),
  viewport:()=>({width:390,height:844,top:20,bottom:12,dpr:2}),
  storage:{get:k=>storage.get(k)??null,set:(k,v)=>storage.set(k,v),remove:k=>storage.delete(k)},
  randomId:()=>'a'.repeat(32),
  copyText:async text=>{copied.push(text);return true;},
  alert:msg=>alerts.push(msg),
  onHide:()=>()=>{},onShow:()=>()=>{},
 };
 const stage=new Stage(platform,v=>v);
 stage.text=v=>{texts.push(String(v));};
 stage.hit=(r,fn)=>{hits.push({r,fn});};
 stage.button=(r,label,fn)=>{buttons.push({r,label:String(label),fn});};
 stage.frame=()=>{};stage.icon=()=>{};stage.panel=()=>{};stage.meter=()=>{};stage.ornaments=()=>{};stage.clip=(_r,fn)=>fn();
 const client={
  cookieIdentity:false,
  config:{capabilities:{energy:true,ads:true,customNames:false}},
  profile:{code:'987654321',name:'拼友',level:5,xp:10,xpToNext:100,energy:40,energyCap:50,supply:{energy:1,create:2},collection:{coins:10,fragments:5},ownedRooms:[]},
  asset:v=>v,
 };
 const app=new GameApp(platform,client,stage);
 Object.assign(app,{
  ready:true,route:'lobby',bodyTop:90,bodyBottom:780,rooms:[],
  room:{
   connected:true,localPlay:false,pendingSoloOps:0,
   state:{cols:12,rows:9},
   snapshot:{id:'1234567890abcdef1234567890abcdef',revision:12,visibility:'public',members:[{id:'p1',name:'我'}],leases:{},puzzle:{cols:12,rows:9}},
  },
  board:{
   remoteCursorCount:0,gestureCacheEnabled:true,edgeOnly:false,showPreview:false,trayOpen:false,input(){return false;},
   performanceDetails:()=>({gesture:'拖动碎片',pieces:108,cache:true,builds:3,allocations:3,bufferBytes:3*1024*1024,pointers:1}),
  },
  roomArea:{x:0,y:80,w:390,h:700},
  imageReady:true,
 });
 app.note=msg=>{notes.push(msg);};
 return {app,texts,buttons,hits,copied,notes,alerts,storage};
}

test('TapTap shows QQ group 397229653 in Lobby, Settings, Room tools, Help, and Lag Feedback modal with 1-tap copy',async()=>{
 const f=uiFixture('taptap');

 // 1. Lobby portrait displays QQ group banner with copy action.
 f.app.drawLobby();
 assert.ok(f.texts.some(t=>t.includes(PLAYER_QQ_GROUP)),'lobby displays QQ group '+PLAYER_QQ_GROUP);
 const lobbyCopy=f.buttons.find(b=>b.label==='复制群号');
 assert.ok(lobbyCopy,'lobby has 复制群号 button');
 lobbyCopy.fn();
 await new Promise(r=>setTimeout(r,0));
 assert.equal(f.copied.at(-1),PLAYER_QQ_GROUP);
 assert.ok(f.notes.at(-1).includes(PLAYER_QQ_GROUP));

 // 2. Settings exposes QQ group copy, open-to-all diagnostic toggle, and log feedback entry.
 f.texts.length=0;f.buttons.length=0;
 f.app.modal='settings';
 f.app.drawModal();
 assert.ok(f.buttons.some(b=>b.label.includes(PLAYER_QQ_GROUP)),'settings has QQ group copy button');
 assert.ok(f.buttons.some(b=>b.label==='房间网络诊断浮窗'),'settings exposes diagnostic pill toggle to all players');
 assert.ok(f.buttons.some(b=>b.label==='查看 / 复制卡顿诊断日志'),'settings exposes lag feedback modal');

 // 3. Room tools (更多) exposes lag diagnostics and QQ group copy.
 f.texts.length=0;f.buttons.length=0;
 f.app.modal='tools';
 f.app.drawModal();
 assert.ok(f.buttons.some(b=>b.label.includes('卡顿与网络诊断')));
 assert.ok(f.buttons.some(b=>b.label.includes(PLAYER_QQ_GROUP)));

 // 4. Help page (玩法帮助) mentions QQ group and provides copy button.
 f.texts.length=0;f.buttons.length=0;
 f.app.modal=null;f.app.route='help';
 f.app.drawPolicy();
 assert.ok(f.buttons.some(b=>b.label.includes(PLAYER_QQ_GROUP)),'help page has QQ group copy button');

 // 5. Local lag trigger shows in-room banner -> 1-tap copy log & lagFeedback modal both include lagEvents + QQ group.
 f.app.route='room';
 const realNow=Date.now;
 let now=2_000_000;
 Date.now=()=>now;
 try{
  f.app.lag.resetRoom(now);
  f.app.lag.markRoomReady(now);
  now+=3000;
  f.app.recordFrameSample(480,420,true);
  f.texts.length=0;f.hits.length=0;
  f.app.drawLagAlertBanner();
  assert.ok(f.texts.some(t=>t.includes('检测到画面卡顿')),'room draws lag alert banner');
  assert.ok(f.texts.some(t=>t.includes(PLAYER_QQ_GROUP)),'lag banner reminds player of QQ group');
  assert.ok(f.texts.some(t=>t==='复制日志'),'lag banner has 1-tap copy button');

  // Tap banner body -> opens lagFeedback modal.
  f.hits[0].fn();
  assert.equal(f.app.modal,'lagFeedback');
  f.texts.length=0;f.buttons.length=0;
  f.app.drawModal();
  const copyLogBtn=f.buttons.find(b=>b.label==='一键复制诊断日志');
  assert.ok(copyLogBtn);
  copyLogBtn.fn();
  await new Promise(r=>setTimeout(r,0));
  assert.match(f.copied.at(-1),/lagEvents=.*检测到画面卡顿/);
  assert.match(f.copied.at(-1),/playerCode=987654321/);
  assert.match(f.copied.at(-1),/397229653/);
  assert.ok(f.notes.at(-1).includes(PLAYER_QQ_GROUP));
 }finally{Date.now=realNow;}
});

test('WeChat hides external QQ group copy everywhere while keeping local lag diagnostics working',()=>{
 const f=uiFixture('wechat');
 f.app.drawLobby();
 assert.equal(f.texts.some(t=>t.includes(PLAYER_QQ_GROUP)||t.includes('QQ')),false,'wechat lobby hides QQ group');
 f.texts.length=0;f.buttons.length=0;
 f.app.modal='settings';
 f.app.drawModal();
 assert.equal(f.buttons.some(b=>b.label.includes('QQ')||b.label.includes(PLAYER_QQ_GROUP)),false,'wechat settings hides QQ group');
 assert.ok(f.buttons.some(b=>b.label==='房间网络诊断浮窗'),'wechat still keeps diagnostics toggle');
 f.texts.length=0;f.buttons.length=0;
 f.app.modal='lagFeedback';
 f.app.drawModal();
 assert.equal(f.buttons.some(b=>b.label.includes('QQ')||b.label.includes(PLAYER_QQ_GROUP)),false,'wechat lag modal hides QQ group');
 assert.equal(f.app.roomDiagnosticSnapshot().copyText.includes(PLAYER_QQ_GROUP),false,'wechat copied report omits QQ group');
});

test('phoneLandscape docks room diagnostics vertically on the left edge below gift and expands to the right',()=>{
 const f=uiFixture('taptap');
 const surfaces=[];
 f.app.platform.viewport=()=>({width:844,height:390,top:0,bottom:0,dpr:2});
 f.app.stage.w=844;f.app.stage.h=390;
 f.app.roomArea={x:0,y:0,w:772,h:390};
 f.app.adminDiagEnabled=true;
 f.app.adminDiagExpanded=false;
 f.app.drawLandscapeSurface=(r,...rest)=>{surfaces.push({...r});};

 // Collapsed: vertical slim card on the left margin (x=12, y>=116 below top bar + gift), taller than wide.
 f.texts.length=0;f.hits.length=0;surfaces.length=0;
 f.app.drawAdminDiagnostics();
 assert.equal(surfaces.length,1);
 const pill=surfaces[0];
 assert.equal(pill.x,12,'docked on left margin');
 assert.ok(pill.y>=116,'placed below landscape header & gift box: '+pill.y);
 assert.ok(pill.w<=82&&pill.h>pill.w,'slim vertical dock instead of wide top bar: '+JSON.stringify(pill));
 assert.ok(f.texts.some(t=>t==='诊断 ▸'));

 // Clicking the left dock expands the details card to its right without covering the left dock.
 f.hits[0].fn();
 assert.equal(f.app.adminDiagExpanded,true);
 f.texts.length=0;f.hits.length=0;surfaces.length=0;
 f.app.drawAdminDiagnostics();
 const card=surfaces[1];
 assert.ok(card.x>=pill.x+pill.w,'expanded card opens to the right of left vertical dock');
 assert.ok(f.texts.some(t=>t==='诊断 ◂'));
 assert.ok(f.texts.some(t=>t==='复制诊断'));
 assert.ok(f.texts.some(t=>t==='复制QQ群'));
 assert.ok(f.texts.some(t=>t==='收起'));

 // Clicking 收起 collapses back to the vertical dock.
 f.hits.at(-1).fn();
 assert.equal(f.app.adminDiagExpanded,false);
});

test('room diagnostics and LagMonitor include serverMs breakdown and WS action write mode when available',()=>{
 const f=uiFixture('taptap');
 f.app.realtime={
  connected:true,
  diagnostics:()=>({connected:true,connections:1,reconnects:0,roomMessages:10,pendingActions:0,actionsReady:true,actionsDiagnosticOnly:false}),
 };
 f.app.roomTimings=new Map([
  ['claim',{action:'claim',ms:3046,serverMs:18.4,status:200,at:Date.now()}],
  ['drop',{action:'drop',ms:120,status:200,at:Date.now()}],
 ]);
 const snap=f.app.roomDiagnosticSnapshot();
 assert.match(snap.copyText,/claim 3046ms\(服18ms\/200\)/);
 assert.match(snap.copyText,/drop 120ms\(200\)/);
 assert.match(snap.copyText,/WS写/);

 const m=new LagMonitor();
 m.resetRoom(1_000_000);m.markRoomReady(1_000_000);
 assert.equal(m.recordNetwork({now:1_004_000,action:'drop',ms:4200,serverMs:24.2,status:200,active:true,context:'484片'}),true);
 assert.match(m.snapshot(1_004_000).events.at(-1).detail,/drop=4200ms\(status 200\/服24ms\)/);
});

test('LagMonitor avoids false positives from idle RAF gaps, 1s diagnostic repaints, modal resume, synthetic drop timings, and background requests',()=>{
 let now=3_000_000;
 const m=new LagMonitor();
 m.resetRoom(now);
 m.markRoomReady(now);
 now+=3000;

 // 1. Idle unpainted RAF ticks (e.g. WebView power-saving throttle) never alert or inflate peakFrameMs.
 for(let i=0;i<6;i++){
  now+=500;
  assert.equal(m.recordFrame({now,gapMs:500,drawMs:0,painted:false,active:true,interacting:false}),false);
 }
 assert.equal(m.snapshot(now).activeAlert,null);
 assert.equal(m.snapshot(now).slowFrames5s,0);
 assert.equal(m.snapshot(now).peakFrameMs,0,'unpainted idle throttle does not inflate peakFrameMs');

 // 2. Isolated 1s diagnostic overlay repaints while stationary never trigger render lag even after a large gap.
 for(let i=0;i<4;i++){
  now+=1000;
  assert.equal(m.recordFrame({now,gapMs:500,drawMs:4,painted:true,active:true,interacting:false}),false);
 }
 assert.equal(m.snapshot(now).activeAlert,null);
 assert.equal(m.snapshot(now).slowFrames5s,0);

 // 3. Pausing for a modal (!active) and returning applies resume warmup and ignores the first transition frame.
 now+=100;
 assert.equal(m.recordFrame({now,gapMs:600,drawMs:300,painted:true,active:false,interacting:true}),false);
 now+=1000;
 assert.equal(m.recordFrame({now,gapMs:950,drawMs:450,painted:true,active:true,interacting:true}),false,'first frame back from modal triggers warmup');
 now+=500;
 assert.equal(m.recordFrame({now,gapMs:950,drawMs:450,painted:true,active:true,interacting:true}),false,'still inside 1.5s modal resume warmup');
 assert.equal(m.snapshot(now).activeAlert,null);

 // 4. Synthetic drop sub-timings (drop-start / drop-queue / drop-total) never double-count a single slow drop.
 now+=2000;
 assert.equal(m.recordNetwork({now,action:'drop-start',ms:0,status:200,active:true}),false);
 assert.equal(m.recordNetwork({now,action:'drop-queue',ms:1800,status:200,active:true}),false);
 assert.equal(m.recordNetwork({now,action:'drop',ms:2600,status:200,active:true}),false,'a single 2.6s drop does not alert');
 assert.equal(m.recordNetwork({now,action:'drop-total',ms:4400,status:200,active:true}),false,'drop-total must not count as a second/extreme request');
 assert.equal(m.snapshot(now).activeAlert,null);
 assert.equal(m.snapshot(now).slowNet15s,1,'only the actual drop request counts');

 // 5. Background heartbeat / poll / batch requests do not trigger alerts on moderate latency or a single slow response.
 now+=1000;
 assert.equal(m.recordNetwork({now,action:'heartbeat',ms:2800,status:200,active:true}),false);
 assert.equal(m.recordNetwork({now,action:'poll',ms:2800,status:200,active:true}),false);
 assert.equal(m.recordNetwork({now,action:'heartbeat',ms:4500,status:200,active:true}),false,'single slow background heartbeat does not alert alone');
 assert.equal(m.snapshot(now).activeAlert,null);

 // 6. Returning from background ignores hidden requests, requests spanning background suspension,
 //    and transient reconnect spikes during the 6s post-resume network grace window,
 //    while genuine post-grace slow requests still alert normally.
 m.markHidden(now);
 now+=2000;
 assert.equal(m.recordNetwork({now,action:'drop',ms:4500,status:200,serverMs:18,active:true,context:'289片'}),false,'hidden request is ignored');
 now+=2000;
 m.markShown(now);
 // 2.5s after resume: drop=4046ms started BEFORE resume (spans background) -> must not alert or inflate peakRttMs.
 now+=2500;
 assert.equal(m.recordNetwork({now,action:'drop',ms:4046,status:200,serverMs:21,active:true,context:'289片'}),false,'background-spanning drop must not trigger false alert');
 assert.equal(m.snapshot(now).activeAlert,null);
 assert.equal(m.snapshot(now).peakRttMs,0,'background-spanning drop does not inflate peakRttMs');
 // 5s after resume (still inside 6s post-resume network grace): transient reconnect spike must not alert.
 now+=2500;
 assert.equal(m.recordNetwork({now,action:'drop',ms:4100,status:200,serverMs:19,active:true,context:'289片'}),false,'spike within 6s network resume grace must not alert');
 assert.equal(m.snapshot(now).activeAlert,null);
 // 8s after resume, a long request that STILL started before resume (ms=9000 -> started 1s before resume) is also ignored.
 now+=3000;
 assert.equal(m.recordNetwork({now,action:'drop',ms:9000,status:200,serverMs:20,active:true,context:'289片'}),false,'late-arriving pre-resume request is still ignored');
 assert.equal(m.snapshot(now).activeAlert,null);
 // 12s after resume, a genuine 4.2s drop started cleanly after resume DOES trigger a real network lag alert.
 now+=4000;
 assert.equal(m.recordNetwork({now,action:'drop',ms:4200,status:200,serverMs:22,active:true,context:'289片'}),true,'genuine post-resume network lag still alerts');
 assert.equal(m.snapshot(now).activeAlert?.kind,'network');
});

test('lagFeedback modal keeps the top diagnostic pill enabled and reconnect banner avoids covering it in portrait',()=>{
 const f=uiFixture('taptap');
 f.app.route='room';
 f.app.adminDiagEnabled=true;
 const realNow=Date.now;
 let now=4_000_000;
 Date.now=()=>now;
 try{
  f.app.lag.resetRoom(now);
  f.app.lag.markRoomReady(now);
  now+=3000;
  f.app.recordFrameSample(480,420,true);

  // Tapping lag alert banner dismisses the banner, opens lagFeedback, and keeps top diagnostic pill enabled.
  f.hits.length=0;f.texts.length=0;
  f.app.drawLagAlertBanner();
  assert.ok(f.hits.length>=1);
  f.hits[0].fn();
  assert.equal(f.app.modal,'lagFeedback');
  assert.equal(f.app.lag.snapshot(now).activeAlert,null,'banner dismissed when opening lagFeedback');
  assert.equal(f.app.adminDiagEnabled,true,'top diagnostic pill stays enabled');

  // Inside lagFeedback when top pill is already on, there is no clickable button that silently turns it off.
  f.texts.length=0;f.buttons.length=0;
  f.app.drawModal();
  assert.equal(f.buttons.some(b=>b.label.includes('诊断浮窗')),false,'no accidental disable toggle inside lagFeedback');
  assert.equal(f.app.adminDiagEnabled,true);

  // While a modal is open, 1s diagnostic tick must not invalidate/shift modal layout; once closed it resumes.
  f.app.tickVisibleTime();
  let invalidated=0;
  f.app.invalidate=()=>{invalidated++;};
  f.app.tickVisibleTime();
  assert.equal(invalidated,0,'1s diagnostic tick paused while lagFeedback modal is open');
  f.app.modal=null;
  f.app.tickVisibleTime();
  assert.equal(invalidated,1,'1s diagnostic tick resumes when modal closes');
  f.app.modal='lagFeedback';

  // When top pill is off, lagFeedback still offers an opt-in button to turn it on.
  f.app.adminDiagEnabled=false;
  f.buttons.length=0;
  f.app.drawModal();
  const enableBtn=f.buttons.find(b=>b.label==='开启房间顶部网络诊断浮窗');
  assert.ok(enableBtn,'opt-in button shown when pill is off');
  enableBtn.fn();
  assert.equal(f.app.adminDiagEnabled,true,'opt-in button enables the top diagnostic pill');

  // In portrait localPlay mode with top diagnostic pill on, reconnect banner renders below the pill (y >= roomArea.y + 36).
  const panels=[];
  f.app.stage.panel=r=>{panels.push({...r});};
  f.app.modal=null;
  f.app.room.localPlay=true;
  f.app.drawReconnectBanner(f.app.room);
  assert.equal(panels.length,1);
  assert.ok(panels[0].y>=f.app.roomArea.y+36,'localPlay reconnect banner stays below the top diagnostic pill: '+panels[0].y);
 }finally{Date.now=realNow;}
});
