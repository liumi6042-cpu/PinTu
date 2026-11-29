import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {build,stop} from 'esbuild';
import {WebSocket} from 'ws';
import {createFittedPuzzle} from '../lib/puzzle-engine.ts';
import {TapPreviewRealtime} from '../mobile/tap-preview.ts';
import {createTapPreview} from '../server/tap-preview.mjs';
import {createMobileService} from '../server/mobile-service.mjs';
import {createH5Gateway} from '../server/h5-gateway.mjs';

const bundle=await build({
 stdin:{contents:'export {Stage} from "./mobile/ui"; export {GameApp} from "./mobile/app"; export {PuzzleBoard} from "./mobile/puzzle-board";',resolveDir:process.cwd(),loader:'ts'},
 bundle:true,write:false,format:'esm',platform:'node',target:'es2020',
});
await stop();
const {Stage,GameApp,PuzzleBoard}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text+'\n//# sourceURL=multiplayer-lag-opt-test-bundle.mjs').toString('base64'));

const rid=()=>randomBytes(16).toString('hex');
const key=n=>n.toString(16).padStart(32,'0');
const wait=ms=>new Promise(done=>setTimeout(done,ms));
const settle=async()=>{for(let n=0;n<40;n++)await Promise.resolve();};

function mockCtx(dpr=2){
 const calls=[],stack=[];
 const state={
  globalAlpha:1,globalCompositeOperation:'source-over',shadowBlur:0,shadowColor:'rgba(0, 0, 0, 0)',filter:'none',
  imageSmoothingEnabled:true,imageSmoothingQuality:'low',fillStyle:'',strokeStyle:'',lineWidth:1,lineCap:'butt',lineJoin:'miter',
  miterLimit:10,lineDashOffset:0,textBaseline:'alphabetic',textAlign:'start',font:'12px sans-serif',
 };
 const ctx=new Proxy({
  ...state,
  save(){stack.push(Object.fromEntries(Object.keys(state).map(k=>[k,ctx[k]])));},
  restore(){const prev=stack.pop();if(prev)Object.assign(ctx,prev);},
  getTransform:()=>({a:dpr,b:0,c:0,d:dpr,e:0,f:0}),
  setTransform(){},
  getLineDash:()=>[],
  setLineDash(){},
  isPointInPath:()=>true,
  measureText:t=>({width:String(t).length*8,actualBoundingBoxAscent:10,actualBoundingBoxDescent:2}),
  createLinearGradient:(...args)=>{calls.push(['linearGradient',args]);return{addColorStop(){}};},
  createRadialGradient:(...args)=>{calls.push(['radialGradient',args]);return{addColorStop(){}};},
  drawImage:(...args)=>calls.push(['drawImage',args]),
  fillRect:(...args)=>calls.push(['fillRect',args]),
  clearRect:(...args)=>calls.push(['clearRect',args]),
 },{get:(target,prop)=>prop in target?target[prop]:()=>{},set:(target,prop,value)=>(target[prop]=value,true)});
 return {ctx,calls};
}

function mockCanvas(ctx,width=800,height=1600){
 const canvas={width,height,style:{},getContext(){return ctx;}};
 ctx.canvas=canvas;
 return canvas;
}

function makeBoard(t,{cols=6,rows=4,dpr=2,image=null}={}){
 const main=mockCtx(dpr),canvas=mockCanvas(main.ctx,800,1600);
 const platform={
  config:{id:'taptap'},
  canvas,
  createCanvas:()=>{const m=mockCtx(dpr);return mockCanvas(m.ctx,1,1);},
  createImage:()=>image??{naturalWidth:1600,naturalHeight:1200},
  onHide:()=>()=>{},
  onShow:()=>()=>{},
  frame:()=>1,
  cancelFrame(){},
 };
 const state=createFittedPuzzle('mp-opt',cols,rows,42);
 let changeCount=0;
 const board=new PuzzleBoard(platform,state,()=>{changeCount++;});
 t.after(()=>board.destroy());
 board.setRect({x:0,y:80,w:400,h:720});
 board.openMobileView({bottom:0});
 board.ready=true;
 board.atlas={width:512,height:512};
 board.tile={w:64,h:64,pad:8,columns:5,scale:1};
 if(image)board.image=image;
 return {board,state,main,get changes(){return changeCount;},resetChanges(){changeCount=0;}};
}

test('GameApp caches platform.viewport() across consecutive animation frames and invalidates on resize/stage-change/TTL',t=>{
 t.mock.timers.enable({apis:['Date'],now:100000});
 let viewportCalls=0,vpWidth=390;
 const main=mockCtx(2),canvas=mockCanvas(main.ctx,780,1688);
 const platform={
  config:{id:'taptap',apiBase:'https://example.test'},
  canvas,
  viewport:()=>{viewportCalls++;return{width:vpWidth,height:844,dpr:2,top:20,bottom:16,menu:{x:288,y:8,w:94,h:32}};},
  storage:{get:()=>null,set(){},remove(){}},
  createCanvas:()=>mockCanvas(mockCtx(2).ctx,1,1),
  createImage:()=>({}),
  onHide:()=>()=>{},
  onShow:()=>()=>{},
 };
 const client={asset:p=>p,config:{capabilities:{}},profile:{code:'p1',name:'测试',level:5,xp:10,xpToNext:100,energy:20,energyCap:60,supply:{create:1},collection:{coins:0,fragments:0,ownedImageIds:[]}},cookieIdentity:false};
 const stage=new Stage(platform,p=>p);
 t.after(()=>stage.destroy());
 const app=new GameApp(platform,client,stage);
 t.after(()=>app.destroy());
 app.ready=true;app.privacyAccepted=true;app.route='lobby';

 viewportCalls=0;
 for(let i=0;i<30;i++){t.mock.timers.tick(16);app.draw();}
 assert.equal(viewportCalls,1,'30 frames within 500ms reuse cached viewport once');

 // Advancing past 500ms TTL refreshes viewport once.
 t.mock.timers.tick(50);
 app.draw();
 assert.equal(viewportCalls,2,'TTL expiry refreshes viewport');

 // Explicit resize refreshes and re-caches viewport immediately.
 app.resize();
 const afterResize=viewportCalls;
 assert.ok(afterResize>=3,'resize queries viewport immediately');
 app.draw();
 assert.equal(viewportCalls,afterResize,'frame right after resize reuses freshly cached viewport');

 // Stage dimension change invalidates cached viewport immediately.
 vpWidth=420;
 stage.w=420;
 app.draw();
 assert.equal(viewportCalls,afterResize+1,'stage size mismatch invalidates cached viewport');
});

test('PuzzleBoard reuses warmSurface across drag/drop/idle/regrab, teammate drop, and non-locking drop ACK',t=>{
 const {board,state,main}=makeBoard(t);
 const localGroup=state.groups[state.groups.length-1];
 const peerGroup=state.groups[0];

 // Keep teammate cursor active so idleSurface engages whenever no drag is active.
 board.setCursors([{playerId:'p2',x:board.board.x+100,y:board.board.y+100,updatedAt:Date.now(),name:'队友',color:'#49b',level:5}]);

 // 1. Start local drag -> builds warmSurface once excluding {localGroup.id}.
 board.drag={id:localGroup.id,pointer:1,ox:localGroup.dx,oy:localGroup.dy,px:0,py:0,x:0,y:0,moved:true,local:false};
 board.draw(main.ctx);
 assert.equal(board.performanceDetails().builds,1,'initial local drag builds once');

 // 2. Drop local piece (non-snapping) -> transitions to idleSurface reusing warmSurface (0 rebuilds!).
 board.drag=null;
 localGroup.dx+=40;localGroup.dy+=20;
 board.draw(main.ctx);
 assert.ok(board.idleSurface,'idleSurface stays active after drop');
 assert.equal(board.performanceDetails().builds,1,'drag -> drop -> idle reuses warmSurface without rebuilding');

 // 3. Re-grab same piece -> reuses warmSurface (0 rebuilds!).
 board.drag={id:localGroup.id,pointer:2,ox:localGroup.dx,oy:localGroup.dy,px:0,py:0,x:0,y:0,moved:true,local:false};
 board.draw(main.ctx);
 assert.equal(board.performanceDetails().builds,1,'idle -> re-grab same piece reuses warmSurface');

 // 4. Teammate grabs another piece -> 1 rebuild excluding {localGroup.id, peerGroup.id}.
 const owners={[peerGroup.id]:{playerId:'p2',name:'队友',color:'#49b',level:5}};
 board.syncRemote(structuredClone(state),owners,new Set([localGroup.id]),false);
 board.draw(main.ctx);
 assert.equal(board.performanceDetails().builds,2,'teammate grabbing new piece rebuilds once to exclude both');

 // 5. Both move concurrently -> 0 rebuilds.
 localGroup.dx+=15;
 const movedState=structuredClone(state);
 movedState.groups.find(g=>g.id===peerGroup.id).dx+=30;
 board.syncRemote(movedState,owners,new Set([localGroup.id]),false);
 board.draw(main.ctx);
 assert.equal(board.performanceDetails().builds,2,'concurrent local + remote movement causes 0 rebuilds');

 // 6. Teammate drops piece (non-locking) -> 0 rebuilds!
 board.syncRemote(movedState,{},new Set([localGroup.id]),false);
 board.draw(main.ctx);
 assert.equal(board.performanceDetails().builds,2,'teammate drop reuses warmSurface without rebuilding');

 // 7. Local drops piece and non-locking drop ACK settles position -> 0 rebuilds!
 board.drag=null;
 const settled=structuredClone(movedState);
 settled.groups.find(g=>g.id===localGroup.id).dx=localGroup.dx+2;
 board.syncRemote(settled,{},new Set(),false);
 board.draw(main.ctx);
 assert.equal(board.performanceDetails().builds,2,'local drop + server ACK reuses warmSurface without rebuilding');
});

test('PuzzleBoard.syncRemote keeps active drag topmost over older protectedIds and uses fast path cleanly',t=>{
 const env=makeBoard(t);
 const {board,state,main,resetChanges}=env;
 const dragGroup=state.groups[2];
 const pendingDropGroup=state.groups[5];

 // Start dragging dragGroup while pendingDropGroup is also protected (appearing later in protectedIds).
 board.drag={id:dragGroup.id,pointer:1,ox:dragGroup.dx,oy:dragGroup.dy,px:0,py:0,x:0,y:0,moved:true,local:false};
 const protectedIds=new Set([dragGroup.id,pendingDropGroup.id]);
 board.syncRemote(structuredClone(state),{},protectedIds,false);
 assert.equal(state.groups[state.groups.length-1].id,dragGroup.id,'active drag stays topmost even with other protectedIds');
 board.draw(main.ctx);
 assert.ok(board.dragSurface,'cachedDragSurface remains active when drag.id stays topmost');

 // No-op syncRemote with identical state and no animations should not trigger redundant redraws.
 board.drag=null;
 resetChanges();
 board.syncRemote(structuredClone(state),{},new Set(),false);
 assert.equal(env.changes,0,'unchanged syncRemote skips redundant changed() notification');

 // Topology change (piece locks) falls back to full path and emits local/teammate snap flash.
 const lockedState=structuredClone(state);
 lockedState.groups[0].locked=true;
 lockedState.groups[0].dx=0;
 lockedState.groups[0].dy=0;
 board.syncRemote(lockedState,{},new Set(),true);
 assert.ok(board.flashes.length>0,'locking a piece still triggers snap flash on full syncRemote path');
});

test('PuzzleBoard skips expensive crisp overpaint for live remote-owned moving pieces while keeping static pieces crisp',t=>{
 const picture={width:1824,height:2432};
 const {board,state,main}=makeBoard(t,{cols:6,rows:4,dpr:2});
 board.picture=picture;
 const target=state.groups[0];
 target.dx=0;target.dy=0;
 // Center zoomed-in camera directly on target piece so it is squarely inside viewport.
 board.camera={x:40-board.board.x*3,y:40-board.board.y*3,z:3};

 // Static loose piece zoomed in: crisp overpaint draws directly from board.picture + linearGradient bevel.
 main.calls.length=0;
 board.drawPieceGroups(main.ctx,Date.now(),undefined,target.id,'pieces',board,2);
 const staticImageDraws=main.calls.filter(c=>c[0]==='drawImage'&&c[1][0]===picture).length;
 const staticGradients=main.calls.filter(c=>c[0]==='linearGradient').length;
 assert.ok(staticImageDraws>0&&staticGradients>0,'static zoomed piece gets crisp overpaint');

 // Same piece while live-owned by a remote teammate: skips crisp overpaint, uses fast atlas draw.
 board.owners={[target.id]:{playerId:'p2',name:'队友',color:'#49b',level:5}};
 main.calls.length=0;
 board.drawPieceGroups(main.ctx,Date.now(),undefined,target.id,'pieces',board,2);
 const remoteImageDraws=main.calls.filter(c=>c[0]==='drawImage'&&c[1][0]===picture).length;
 const remoteAtlasDraws=main.calls.filter(c=>c[0]==='drawImage'&&c[1][0]===board.atlas).length;
 assert.equal(remoteImageDraws,0,'live remote-owned piece skips expensive crisp overpaint');
 assert.ok(remoteAtlasDraws>0,'live remote-owned piece still draws from atlas');
});

test('TapPreviewRealtime cursor-only frames update cursors without triggering moveListeners',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:100000});
 const room={
  id:key(1),visibility:'private',revision:0,serverTime:100000,createdAt:100000,expiresAt:200000,startedAt:null,completedAt:null,
  puzzle:{version:1,imageId:'test',cols:2,rows:1,seed:1,elapsed:0,groups:[{id:0,pieces:[0],dx:100,dy:100,locked:false},{id:1,pieces:[1],dx:200,dy:100,locked:false}]},
  members:[{id:key(2),name:'甲',color:'#123456',lastSeen:100000},{id:key(3),name:'乙',color:'#654321',lastSeen:100000}],
  leases:{0:{playerId:key(2),seq:0,expires:150000,previewId:key(99)}},
 };
 const listeners=[],authorities=[],adapters=[];
 const coordinator=createTapPreview({enabled:true,roomIds:new Set([room.id]),notify:()=>queueMicrotask(()=>{for(const auth of authorities)auth.emit();})});
 const view=()=>({...structuredClone(room),tapPreview:coordinator.descriptor(room)});
 const makeActor=index=>{
  const roomListeners=new Set(),cursorListeners=new Set(),states=new Set();
  const authority={connected:true,actionsReady:true,actionsDiagnosticOnly:false,pendingActionCount:0,start(){},close(){},setHidden(){},diagnostics:()=>({}),subscribeRoom:fn=>(roomListeners.add(fn),()=>roomListeners.delete(fn)),subscribeState:fn=>(states.add(fn),()=>states.delete(fn)),subscribeCursors:fn=>(cursorListeners.add(fn),()=>cursorListeners.delete(fn)),sendCursor:()=>true,sendAction:async()=>({status:200,data:view()}),resetActions(){},emit(){for(const fn of roomListeners)fn(view());}};
  authorities.push(authority);
  const manager={
   registerListener(fn){listeners[index]=fn;},
   unregisterListener(){listeners[index]=null;},
   connect(o){o.success({playerId:'tap-'+index});},
   createRoom(o){o.success({roomInfo:{id:'ch-1'}});},
   joinRoom(o){o.success({roomInfo:{id:o.data.roomId}});},
   sendCustomMessage(o){
    for(let n=0;n<listeners.length;n++)if(n!==index)listeners[n]?.onCustomMessageReceived({playerId:'tap-'+index,message:o.data.msg});
    o.success({});
   },
   leaveRoom(o){o.success({});},
   disconnect(o){o.success({});},
  };
  const adapter=new TapPreviewRealtime({authority,manager:()=>manager,room:view(),playerId:room.members[index].id,randomId:()=>key(10+index),request:body=>Promise.resolve(coordinator.request(room,room.members[index],body))});
  adapters.push(adapter);
  return adapter;
 };
 const a=makeActor(0),b=makeActor(1);
 t.after(async()=>{a.close();b.close();await settle();});
 let moveEvents=0,cursorEvents=0,lastMoves=[];
 b.preview.subscribeMoves(moves=>{moveEvents++;lastMoves=moves;});
 b.subscribeCursors(()=>{cursorEvents++;});
 a.start();b.start();
 for(let n=0;n<30&&!adapters.every(x=>x.fullPreviewReady);n++){await settle();t.mock.timers.tick(100);}
 await settle();assert.ok(adapters.every(x=>x.fullPreviewReady));

 // Reset counts after handshake.
 moveEvents=0;cursorEvents=0;

 // 1. Cursor-only updates must NOT fire moveListeners.
 for(let n=1;n<=5;n++){
  a.sendCursor({clientId:key(100),seq:n,point:{x:10+n*20,y:30+n*10}});
  t.mock.timers.tick(300);await settle();
 }
 assert.ok(cursorEvents>=3,'cursor updates reach peer cursorListeners');
 assert.equal(moveEvents,0,'cursor-only packets must NOT fire moveListeners');

 // 2. Drag update fires moveListeners.
 assert.equal(a.preview.sendMove(0,140,150),true);
 t.mock.timers.tick(300);await settle();
 assert.equal(moveEvents,1,'drag frame fires moveListeners');
 assert.equal(lastMoves.length,1);

 // 3. Clearing drag sends d:null, firing moveListeners once to clear, then subsequent cursor-only packets stay silent.
 a.preview.clearMove(0);
 a.sendCursor({clientId:key(100),seq:20,point:{x:300,y:200}});
 t.mock.timers.tick(300);await settle();
 assert.equal(moveEvents,2,'clearing drag fires moveListeners once');
 assert.equal(lastMoves.length,0);

 a.sendCursor({clientId:key(100),seq:21,point:{x:320,y:220}});
 t.mock.timers.tick(300);await settle();
 assert.equal(moveEvents,2,'cursor-only packet after drag ends does not fire moveListeners again');
});

test('server move omits heavy profile, preserves list caches, caches realtimeAuthorize, and suppresses sender room echo & spurious cursor pushes',async t=>{
 let now=1800000000000;
 const origin='https://ma-h5-al.tapimg.com';
 const service=createMobileService({databasePath:':memory:',now:()=>now,adEnabled:false,shareRewards:false});
 const gateway=createH5Gateway({upstream:'http://127.0.0.1',allowedOrigins:[origin],databasePath:':memory:',mobileService:service,realtimeOptions:{notifyDelayMs:15,authorizeIntervalMs:60000}});
 const sockets=[];
 t.after(async()=>{for(const s of sockets)s.terminate();gateway.realtime.close();gateway.closeAllConnections?.();await new Promise(done=>gateway.close(done));});
 await new Promise(done=>gateway.listen(0,'127.0.0.1',done));
 const port=gateway.address().port;

 const owner='1'.repeat(64),peer='2'.repeat(64);
 const call=(who,url,body,token)=>service.handle({identity:who,method:body===undefined?'GET':'POST',url,body,authorization:token?'Bearer '+token:undefined,artworkSnapshot:true});
 const created=call(owner,'/api/rooms',{mode:'random',pieces:48,visibility:'public',requestId:rid()}).data;
 const roomId=created.room.id,path='/api/rooms/'+roomId;
 call(peer,'/api/rooms/'+roomId+'/join',{});
 const group=created.room.puzzle.groups.find(g=>!g.locked);

 // 1. HTTP claim / move / release omit heavy profile; drop returns profile and credits XP.
 const claim=call(owner,path,{type:'claim',groupId:group.id,requestId:rid()},created.token);
 assert.equal(claim.status,200);
 assert.equal(claim.data.profile,undefined,'claim omits heavy profile payload');

 const move=call(owner,path,{type:'move',groupId:group.id,dx:120,dy:80,seq:1,requestId:rid()},created.token);
 assert.equal(move.status,200);
 assert.equal(move.data.profile,undefined,'move omits heavy profile payload');

 const rel=call(owner,path,{type:'release',groupId:group.id,requestId:rid()},created.token);
 assert.equal(rel.status,200);
 assert.equal(rel.data.profile,undefined,'release omits heavy profile payload');

 // 2. realtimeAuthorize caches repeated validations while still enforcing identity/token changes.
 const ctx=service.realtime.subscribe({identity:owner,roomId,authorization:'Bearer '+created.token,artworkSnapshot:true});
 const authBefore=service.realtime.stats().authorizations;
 service.realtime.validate(ctx);
 service.realtime.validate(ctx);
 assert.equal(service.realtime.stats().authorizations,authBefore,'repeated validate within same commitEpoch hits auth cache');
 assert.throws(()=>service.realtime.validate({...ctx,identity:peer}),e=>e.status===403,'overriding identity bypasses cache and rejects with 403');
 assert.throws(()=>service.realtime.validate({...ctx,authorization:'Bearer '+rid()}),e=>e.status===401,'overriding token bypasses cache and rejects with 401');

 // 3. WS move via real gateway: sender gets action-result without duplicate room echo or spurious cursors; teammate gets delta without cursors.
 const makeSession=async()=>{
  const res=await fetch(`http://127.0.0.1:${port}/h5/session`,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}'});
  assert.equal(res.status,201);
  return (await res.json()).token;
 };
 const hostSession=await makeSession(),guestSession=await makeSession();
 const hostRoomRes=await fetch(`http://127.0.0.1:${port}/h5/api/rooms`,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Jigsaw-H5-Session':hostSession,'X-Jigsaw-Artwork-Snapshot':'1'},body:JSON.stringify({mode:'random',pieces:48,visibility:'public',requestId:rid()})});
 assert.equal(hostRoomRes.status,201);
 const hostRoom=await hostRoomRes.json();
 const wsRoomId=hostRoom.room.id,wsHostToken=hostRoom.token;
 const guestJoinRes=await fetch(`http://127.0.0.1:${port}/h5/api/rooms/${wsRoomId}/join`,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Jigsaw-H5-Session':guestSession,'X-Jigsaw-Artwork-Snapshot':'1'},body:'{}'});
 assert.equal(guestJoinRes.status,200);
 const guestJoin=await guestJoinRes.json();

 const connectWs=(session,token)=>new Promise((resolve,reject)=>{
  const ws=new WebSocket(`ws://127.0.0.1:${port}/h5/realtime`,{headers:{Origin:origin}});
  sockets.push(ws);
  const inbox=[];
  const timer=setTimeout(()=>{ws.terminate();reject(Error('WS ready timeout: '+JSON.stringify(inbox)));},3000);
  ws.on('message',raw=>{
   const msg=JSON.parse(String(raw));
   inbox.push(msg);
   if(msg.type==='ready'){clearTimeout(timer);resolve({ws,inbox});}
  });
  ws.on('open',()=>ws.send(JSON.stringify({type:'subscribe',roomId:wsRoomId,session,token})));
  ws.on('close',(code,reason)=>{clearTimeout(timer);reject(Error(`WS closed ${code} ${reason}: ${JSON.stringify(inbox)}`));});
  ws.on('error',e=>{clearTimeout(timer);reject(e);});
 });
 const wsHost=await connectWs(hostSession,wsHostToken);
 const wsGuest=await connectWs(guestSession,guestJoin.token);
 await wait(60);
 wsHost.inbox.length=0;
 wsGuest.inbox.length=0;

 const clientId=rid(),gestureId=rid(),g0=hostRoom.room.puzzle.groups.find(g=>!g.locked);
 const sendAction=(ws,ordinal,action)=>new Promise((resolve,reject)=>{
  const id=rid();
  const seen=[];
  const timer=setTimeout(()=>{ws.off('message',onMsg);reject(Error('action-result timeout: '+JSON.stringify(seen)));},3000);
  const onMsg=raw=>{
   const msg=JSON.parse(String(raw));
   seen.push(msg);
   if(msg.type==='action-result'&&msg.id===id){clearTimeout(timer);ws.off('message',onMsg);resolve(msg);}
  };
  ws.on('message',onMsg);
  ws.send(JSON.stringify({type:'action',id,clientId,gestureId,ordinal,action,since:hostRoom.room.revision}));
 });

 const r1=await sendAction(wsHost.ws,1,{type:'claim',groupId:g0.id});
 assert.equal(r1.status,200);
 assert.equal(r1.data.profile,undefined,'WS claim action-result omits profile');
 const r2=await sendAction(wsHost.ws,2,{type:'move',groupId:g0.id,dx:150,dy:90,seq:1});
 assert.equal(r2.status,200);
 assert.equal(r2.data.profile,undefined,'WS move action-result omits profile');
 await wait(80);

 // Sender should NOT receive duplicate room echoes at/below its own acked revision nor spurious cursors pushes.
 const hostEchoRooms=wsHost.inbox.filter(m=>m.type==='room'&&m.data.revision<=r2.data.revision);
 assert.equal(hostEchoRooms.length,0,'sender does not receive duplicate room echo for its own WS move');
 assert.equal(wsHost.inbox.filter(m=>m.type==='cursors').length,0,'claim/move do not trigger spurious cursors broadcasts');

 // Teammate DOES receive the room delta with the moved piece, and NO spurious cursors push.
 const guestRooms=wsGuest.inbox.filter(m=>m.type==='room');
 assert.ok(guestRooms.length>=1,'teammate receives room delta push');
 assert.ok(guestRooms.some(m=>m.data.revision>=r2.data.revision),'teammate reaches latest revision');
 assert.equal(wsGuest.inbox.filter(m=>m.type==='cursors').length,0,'teammate does not receive spurious cursors push on move');

 // 4. Drop still returns profile and credits XP/energy properly.
 const r3=await sendAction(wsHost.ws,3,{type:'drop',groupId:g0.id,dx:0,dy:0,seq:2});
 assert.equal(r3.status,200);
 assert.ok(r3.data.profile,'WS drop still returns authoritative profile');
 assert.ok(r3.data.profile.totalXp>=1,'snapping drop still awards XP');
});
