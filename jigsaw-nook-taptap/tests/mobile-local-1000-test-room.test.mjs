import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {createLocalTestRoomServer,localTestGrid,LOCAL_TEST_PIECES} from '../lib/local-test-room.ts';
import {placedCount} from '../lib/puzzle-engine.ts';
import {PuzzleBoard,ATLAS_MAX_SIDE} from '../mobile/puzzle-board.ts';
import {GALLERY_PHOTOS} from '../lib/puzzle-catalog.ts';
import {legacyApiProblems} from '../scripts/legacy-api-check.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const bundle=await build({
 absWorkingDir:root,
 stdin:{contents:'export {GameApp} from "./mobile/app"; export {Stage} from "./mobile/ui"; export {LOCAL_TEST_PIECES} from "./lib/local-test-room";',resolveDir:root,loader:'ts'},
 bundle:true,write:false,format:'esm',platform:'node',target:'es2020',
});
const {GameApp,Stage}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));

function mockCtx(){
 return new Proxy({isPointInPath:()=>true,measureText:text=>({width:String(text).length*7}),createLinearGradient:()=>({addColorStop(){}}),createRadialGradient:()=>({addColorStop(){}})},{
  get:(target,key)=>key in target?target[key]:()=>{},
  set:(target,key,value)=>{target[key]=value;return true;},
 });
}
function boardPlatform(iw=2560,ih=1707){
 const ctx=mockCtx(),canvas=()=>({width:1,height:1,getContext:()=>ctx});
 return {ctx,canvas:canvas(),createCanvas:canvas,createImage:()=>({naturalWidth:iw,naturalHeight:ih,set src(_v){queueMicrotask(()=>this.onload());}}),onHide:()=>()=>{},onShow:()=>()=>{},frame:()=>1,cancelFrame(){},config:{id:'taptap'}};
}

test('localTestGrid builds ~1000-piece fitted grids across HD, 4K, portrait, small, and unknown dimensions',()=>{
 for(const [w,h,label]of [[2560,1707,'3:2 HD'],[1536,1024,'3:2 1.5K'],[3840,3840,'4K square'],[1024,1536,'portrait'],[800,600,'small below 30px floor'],[undefined,undefined,'unknown']]){
  const grid=localTestGrid(w,h,LOCAL_TEST_PIECES);
  assert.ok(grid.count<=1000&&grid.count>=850,`${label}: got ${grid.cols}x${grid.rows}=${grid.count}`);
  assert.equal(grid.cols*grid.rows,grid.count);
 }
});

test('createLocalTestRoomServer runs a pure in-memory 1000-piece room with drops, batch, shuffle, and clear',async()=>{
 let seq=0;
 const server=createLocalTestRoomServer({now:()=>1_800_000_000_000,randomId:()=>(++seq).toString(16).padStart(32,'0')});
 const photo=GALLERY_PHOTOS[0];
 const ticket=server.createRoom({photo:{id:photo.id,title:photo.title,src:photo.src,thumbSrc:photo.thumbSrc,category:photo.category,width:2560,height:1707},pieces:LOCAL_TEST_PIECES,playerName:'测试员'});
 assert.equal(server.isRoom(ticket.room.id),true);
 assert.equal(ticket.room.localTest,true);
 assert.equal(ticket.room.visibility,'solo');
 assert.ok(ticket.room.puzzle.groups.length>=850&&ticket.room.puzzle.groups.length<=1000);

 // GET returns snapshot cleanly.
 const getReply=await server.fetch(`/api/rooms/${ticket.room.id}?since=0`,{method:'GET'});
 assert.equal(getReply.ok,true);
 const snap=await getReply.json();
 assert.equal(snap.id,ticket.room.id);

 // Batch drop places piece 0 locally without network.
 const reqId='a'.repeat(32);
 const batchReply=await server.fetch(`/api/rooms/${ticket.room.id}?since=0`,{
  method:'POST',
  body:JSON.stringify({type:'batch',ops:[{requestId:reqId,groupId:0,dx:0,dy:0}]}),
 });
 const afterDrop=await batchReply.json();
 assert.deepEqual(afterDrop.soloBatch.applied,[reqId]);
 assert.equal(placedCount(afterDrop.puzzle),1);

 // Shuffle works cleanly on remaining loose pieces.
 const shuffleReply=await server.fetch(`/api/rooms/${ticket.room.id}?since=1`,{
  method:'POST',
  body:JSON.stringify({type:'shuffle'}),
 });
 const afterShuffle=await shuffleReply.json();
 assert.equal(afterShuffle.revision,2);
 assert.equal(placedCount(afterShuffle.puzzle),1);

 // Clear frees memory and rejects further room fetches.
 server.clear();
 assert.equal(server.isRoom(ticket.room.id),false);
 await assert.rejects(()=>server.fetch(`/api/rooms/${ticket.room.id}`,{method:'GET'}));
});

test('PuzzleBoard handles a 1000-piece puzzle within GPU atlas limits and exposes clarityDetails',async()=>{
 const p=boardPlatform(2560,1707),server=createLocalTestRoomServer({now:()=>1_800_000_000_000,randomId:()=>'1'.repeat(32)});
 const ticket=server.createRoom({photo:{id:'test-hd',title:'高清图',src:'hd.webp',thumbSrc:'hd.webp',category:'风景',width:2560,height:1707}});
 const board=new PuzzleBoard(p,ticket.room.puzzle,()=>{});
 board.setRect({x:0,y:80,w:900,h:600});
 await board.setImage('hd.webp');
 const clarity=board.clarityDetails();
 assert.ok(clarity,'clarityDetails available once image is ready');
 assert.equal(clarity.pieces,ticket.room.puzzle.cols*ticket.room.puzzle.rows);
 assert.ok(clarity.atlasWidth>0&&clarity.atlasWidth<=ATLAS_MAX_SIDE,'atlas width within GPU limit');
 assert.ok(clarity.atlasHeight>0&&clarity.atlasHeight<=ATLAS_MAX_SIDE,'atlas height within GPU limit');
 assert.ok(clarity.piecePixelsX>=50&&clarity.piecePixelsY>=50,'high-res image retains >50px per piece');
 assert.equal(clarity.crispZoomReady,true,'high-res 1000-piece board activates crisp zoom overpaint');
 board.destroy();
});

function appFixture({id='taptap',diagnostics=false,development=false}={}){
 const storage=new Map([['jigsaw:room-guide:v1','done']]);
 const viewport={width:390,height:844,top:20,bottom:0,dpr:2};
 const ctx=mockCtx(),texts=[],buttons=[],notes=[],networkCalls=[],telemetryEvents=[];
 const platform={
  config:{id,apiBase:'/api',development},
  createImage:()=>({naturalWidth:2560,naturalHeight:1707,set src(_v){queueMicrotask(()=>this.onload());}}),
  createCanvas:()=>({width:1,height:1,getContext:()=>ctx}),
  canvas:{style:{},getContext:()=>ctx},
  viewport:()=>viewport,
  storage:{get:k=>storage.get(k)??null,set:(k,v)=>storage.set(k,v),remove:k=>storage.delete(k)},
  randomId:()=>Array.from({length:32},(_,i)=>((i+Date.now())%16).toString(16)).join(''),
  onHide:()=>()=>{},onShow:()=>()=>{},frame:()=>1,cancelFrame(){},
  createTelemetry:()=>({init(){},milestone:(...a)=>telemetryEvents.push(['milestone',...a]),startAttempt:(...a)=>telemetryEvents.push(['start',...a]),endAttempt:(...a)=>telemetryEvents.push(['end',...a]),close(){}}),
 };
 const stage=new Stage(platform,v=>v);
 const origText=stage.text.bind(stage);stage.text=(text,...args)=>{texts.push(String(text));return origText(text,...args);};
 const origButton=stage.button.bind(stage);stage.button=(r,label,fn,opts)=>{buttons.push({label:String(label),fn,disabled:!!opts?.disabled});return origButton(r,label,fn,opts);};
 const client={
  config:{capabilities:{energy:true,createTickets:true}},
  profile:{name:'管理员',code:'123456789',level:1,energy:0,energyCap:70,supply:{create:0,energy:0},ownedRooms:[{id:'r1',completed:false},{id:'r2',completed:false},{id:'r3',completed:false},{id:'r4',completed:false},{id:'r5',completed:false}],collection:{ownedImageIds:[]},taptap:{bound:true,diagnostics}},
  asset:v=>v,
  fetchLike:async(url)=>{networkCalls.push(String(url));throw new Error('network should not be called');},
  json:async(url)=>{networkCalls.push(String(url));throw new Error('network should not be called');},
  post:async(url)=>{networkCalls.push(String(url));throw new Error('network should not be called');},
  createRoom:async()=>{networkCalls.push('createRoom');throw new Error('server createRoom should not be called');},
  roomRealtime:()=>{networkCalls.push('realtime');return null;},
 };
 globalThis.matchMedia=()=>({matches:false});
 const game=new GameApp(platform,client,stage);
 game.ready=true;game.privacyAccepted=true;game.note=msg=>notes.push(msg);
 const origPicBtn=game.drawPictureButton.bind(game);
 game.drawPictureButton=(r,label,fn,...rest)=>{buttons.push({label:String(label),fn,disabled:!!rest[4]});return origPicBtn(r,label,fn,...rest);};
 return {game,stage,storage,texts,buttons,notes,networkCalls,telemetryEvents};
}

test('normal TapTap and WeChat players never see the 1000-piece test entry in Settings or Gallery',t=>{
 for(const spec of [{id:'taptap',diagnostics:false},{id:'wechat',diagnostics:false}]){
  const f=appFixture(spec);t.after(()=>f.game.destroy());
  assert.equal(f.game.localBenchmarkAvailable,false,spec.id);
  f.game.modal='settings';f.game.drawModal();
  assert.equal(f.buttons.some(b=>b.label.includes('1000')),false,spec.id+': settings hides 1000-piece button');
  f.buttons.length=0;f.game.modal=null;f.game.route='gallery';f.game.selected=GALLERY_PHOTOS[0].id;
  f.game.drawGallery();
  assert.equal(f.buttons.some(b=>b.label.includes('1000')),false,spec.id+': gallery hides 1000-piece button');
 }
});

test('admin diagnostic account can open 1000-piece local test room for any gallery photo with zero network/tickets/telemetry and live clarity HUD',async t=>{
 const f=appFixture({id:'taptap',diagnostics:true});t.after(()=>f.game.destroy());
 assert.equal(f.game.localBenchmarkAvailable,true);

 // 1. Settings shows the shortcut and jumps straight into Gallery showing all photos.
 f.game.modal='settings';f.game.drawModal();
 const settingsBtn=f.buttons.find(b=>b.label.includes('1000片'));
 assert.ok(settingsBtn,'settings shows admin-only 1000-piece entry');
 settingsBtn.fn();
 assert.equal(f.game.route,'gallery');
 assert.equal(f.game.source,'all');
 assert.ok(f.game.selected,'preselects a gallery photo');

 // 2. Gallery create panel exposes the 1000-piece button even with 0 tickets and full ownedRooms.
 f.buttons.length=0;f.game.drawGallery();
 const launchBtn=f.buttons.find(b=>b.label.includes('1000 片'));
 assert.ok(launchBtn&&!launchBtn.disabled,'gallery shows enabled 1000-piece test button regardless of tickets or room cap');

 // Flush background gallery/collection fetches triggered by navigate('gallery') before measuring launch.
 await new Promise(r=>setImmediate(r));
 // 3. Launching enters localTestRoom without any server call, ticket/energy use, or telemetry.
 f.networkCalls.length=0;
 await f.game.launchLocal1000Test(GALLERY_PHOTOS[0]);
 assert.equal(f.game.route,'room');
 assert.equal(f.game.localTestRoom,true);
 assert.equal(f.game.offlineRoom,false);
 assert.equal(f.game.imageReady,true);
 assert.deepEqual(f.networkCalls,[],'zero network calls during local 1000-piece test');
 assert.deepEqual(f.telemetryEvents.filter(([kind])=>kind!=='end'),[],'zero telemetry attempt/milestone pollution');
 assert.ok(f.game.room.state.cols*f.game.room.state.rows>=850&&f.game.room.state.cols*f.game.room.state.rows<=1000);

 // 4. Diagnostics HUD auto-shows clarity + FPS metrics without mutating saved adminDiagEnabled.
 assert.equal(f.game.adminDiagEnabled,false);
 const diag=f.game.roomDiagnosticSnapshot();
 assert.ok(diag.pill.includes('1000片测'),'pill labels 1000-piece test mode');
 assert.ok(diag.lines.some(line=>line.includes('清晰度：')&&line.includes('每块')),'diagnostic card includes clarity breakdown');

 // 5. Underlay and hint work for free inside the test room, while chat is blocked locally.
 f.game.roomTool('underlay');
 assert.equal(f.game.board.underlay,true,'free underlay works locally');
 f.game.roomTool('hint');
 assert.equal(f.game.board.hintsShowing,true,'free hint works locally');
 f.game.showModal('chat');
 assert.equal(f.game.modal,null,'chat modal stays closed in single-player test room');

 // 6. Exiting returns cleanly to Gallery and frees the in-memory 1000-piece room.
 const roomId=f.game.room.ticket.room.id;
 f.networkCalls.length=0;
 f.game.exitRoom();
 assert.equal(f.game.route,'gallery');
 assert.equal(f.game.localTestRoom,false);
 assert.equal(f.game.localTestServer.isRoom(roomId),false,'leaving clears 1000-piece room from memory');
 assert.equal(f.networkCalls.some(url=>url.includes('/api/rooms')||url==='createRoom'||url==='realtime'),false,'no room network calls on exit');
});

test('local-test-room bundle contains no unsupported legacy WebView built-ins',async()=>{
 const check=await build({
  absWorkingDir:root,
  entryPoints:['lib/local-test-room.ts'],
  bundle:true,write:false,format:'esm',target:'es2020',
 });
 assert.deepEqual(legacyApiProblems(check.outputFiles[0].text),[]);
});
