import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {WebSocket} from 'ws';
import {createH5Gateway} from '../server/h5-gateway.mjs';
import {createMobileService} from '../server/mobile-service.mjs';

const rid=()=>randomBytes(16).toString('hex');
const actor=name=>createHash('sha256').update(name).digest('hex');
const origin='https://ma-h5-al.tapimg.com';
const listen=server=>new Promise(done=>server.listen(0,'127.0.0.1',()=>done('http://127.0.0.1:'+server.address().port)));
const wait=ms=>new Promise(done=>setTimeout(done,ms));

function setupService(t,extra={}){
 mkdirSync(resolve('work'),{recursive:true});
 const dir=mkdtempSync(resolve('work/server-lag-perf-'));
 const databasePath=resolve(dir,'mobile.sqlite');
 let now=1800000000000;
 const service=createMobileService({databasePath,now:()=>now,randomInt:min=>min,roomFlushMs:60000,cursorFlushMs:60000,...extra});
 const db=new DatabaseSync(databasePath);
 db.exec('PRAGMA busy_timeout=5000');
 db.exec('CREATE TABLE room_write_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,room_id TEXT NOT NULL); CREATE TRIGGER room_write_audit_u AFTER UPDATE ON mobile_rooms BEGIN INSERT INTO room_write_audit(room_id) VALUES(NEW.id); END;');
 const roomUpdates=roomId=>db.prepare('SELECT COUNT(*) n FROM room_write_audit WHERE room_id=?').get(roomId).n;
 const call=(owner,path,body,token,method)=>service.handle({identity:owner,method:method??(body===undefined?'GET':'POST'),url:path,body:body===undefined?undefined:{requestId:rid(),...body},authorization:token?'Bearer '+token:undefined,artworkSnapshot:true});
 const patchProfile=(owner,updates)=>{const p=JSON.parse(db.prepare('SELECT data FROM mobile_profiles WHERE id=?').get(owner).data);Object.assign(p,updates);db.prepare('UPDATE mobile_profiles SET data=? WHERE id=?').run(JSON.stringify(p),owner);};
 const external=(roomId,change)=>{const d=JSON.parse(db.prepare('SELECT data FROM mobile_rooms WHERE id=?').get(roomId).data);change(d);db.prepare('UPDATE mobile_rooms SET data=? WHERE id=?').run(JSON.stringify(d),roomId);};
 const finish=(owner,ticket)=>{for(const g of ticket.room.puzzle.groups){const p='/api/rooms/'+ticket.room.id;assert.equal(call(owner,p,{type:'claim',groupId:g.id},ticket.token).status,200);assert.equal(call(owner,p,{type:'drop',groupId:g.id,dx:0,dy:0,seq:1},ticket.token).status,200);}};
 t.after(()=>{db.close();service.close();rmSync(dir,{recursive:true,force:true});});
 return {service,db,databasePath,dir,roomUpdates,call,patchProfile,external,finish,now:()=>now,advance:(ms=1000)=>{now+=ms;return now;}};
}

test('SQLite creates targeted hot-path indexes and uses them in query plans',t=>{
 const f=setupService(t);
 const indexes=new Set(f.db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(r=>r.name));
 for(const name of [
  'mobile_requests_created',
  'mobile_requests_room_action_created',
  'mobile_rooms_public_open',
  'mobile_rooms_owner_open',
  'mobile_profiles_first_room',
  'mobile_chat_room_id',
  'mobile_social_players_last_seen',
 ]){
  assert.ok(indexes.has(name),'expected index '+name);
 }
 const plan=sql=>f.db.prepare('EXPLAIN QUERY PLAN '+sql).all().map(r=>r.detail).join(' | ');
 assert.match(plan("DELETE FROM mobile_requests WHERE rowid IN (SELECT rowid FROM mobile_requests WHERE created_at<? AND scope GLOB 'room-action:*' LIMIT ?)"),/mobile_requests_room_action_created/);
 assert.match(plan("SELECT data FROM mobile_rooms WHERE visibility='public' AND completed_at IS NULL AND closed_at IS NULL ORDER BY created_at DESC"),/mobile_rooms_public_open/);
 assert.match(plan("SELECT data FROM mobile_rooms WHERE owner=? AND closed_at IS NULL ORDER BY created_at DESC"),/mobile_rooms_owner_open/);
 assert.match(plan("SELECT id,data FROM mobile_profiles WHERE json_extract(data,'$.firstRoomId')=?"),/mobile_profiles_first_room/);
 assert.match(plan("SELECT id,owner,data FROM mobile_chat WHERE room_id=? AND id>? ORDER BY id DESC LIMIT 100"),/mobile_chat_room_id/);
 assert.match(plan('SELECT COUNT(*) FROM mobile_social_players WHERE last_seen>=?'),/mobile_social_players_last_seen/);
});

test('volatile WS moves skip immediate SQLite writes, keep shared snapshots immutable, preserve rollback safety, and strip profile from error receipts',t=>{
 const f=setupService(t),a=actor('vol-a'),b=actor('vol-b');
 const created=f.call(a,'/api/rooms',{mode:'random',pieces:48,visibility:'public'});assert.equal(created.status,201);
 const roomId=created.data.room.id,joined=f.call(b,'/api/rooms/'+roomId+'/join',{});assert.equal(joined.status,200);
 const ca=f.service.realtime.subscribe({roomId,identity:a,authorization:'Bearer '+created.data.token,artworkSnapshot:true});
 const cb=f.service.realtime.subscribe({roomId,identity:b,authorization:'Bearer '+joined.data.token,artworkSnapshot:true});
 f.service.realtime.actionCapabilities(ca);
 const clientId=rid(),gesture1=rid();let ordinal=0;
 const send=(gestureId,action)=>f.service.realtime.writeAction(ca,{id:rid(),clientId,gestureId,ordinal:++ordinal,action});
 const g0=created.data.room.puzzle.groups[0].id,g1=created.data.room.puzzle.groups[1].id;
 assert.equal(send(gesture1,{type:'claim',groupId:g0}).status,200);
 const updatesAfterClaim=f.roomUpdates(roomId);
 const beforePeerRead=f.service.realtime.readRoom(cb,null),beforeRoomObj=cb.room;
 // 20 rapid WS moves must incur zero immediate SQLite room writes while peers see every revision live.
 for(let seq=1;seq<=20;seq++){
  const res=send(gesture1,{type:'move',groupId:g0,seq,dx:10+seq*3,dy:20+seq*2});
  assert.equal(res.status,200);
  assert.equal(typeof res.data.diagnosticTiming?.serverMs,'number');
 }
 assert.equal(f.roomUpdates(roomId),updatesAfterClaim,'volatile WS moves must not write mobile_rooms immediately');
 assert.equal(f.service.realtime.stats().volatileMoves,20);
 const peerAfterMove=f.service.realtime.readRoom(cb,beforePeerRead.revision);
 assert.equal(peerAfterMove.revision,beforePeerRead.revision+20);
 assert.notEqual(cb.room,beforeRoomObj,'volatile moves keep previously shared room objects immutable');
 const movedGroup=(peerAfterMove.groups??peerAfterMove.puzzle.groups).find(g=>g.id===g0);
 assert.equal(movedGroup.dx,70);assert.equal(movedGroup.dy,60);
 assert.equal(beforeRoomObj.puzzle.groups.find(g=>g.id===g0).dx,created.data.room.puzzle.groups[0].dx,'old shared snapshot is untouched');
 // Out-of-order ordinal is still rejected against volatile stream state without consuming an ordinal.
 assert.equal(f.service.realtime.writeAction(ca,{id:rid(),clientId,gestureId:gesture1,ordinal:ordinal+5,action:{type:'move',groupId:g0,seq:21,dx:72,dy:62}}).data.code,'DIAGNOSTIC_ACTION_ORDER');
 // Durable drop commits the latest volatile state + ordinal atomically.
 const dropRes=send(gesture1,{type:'drop',groupId:g0,seq:21,dx:75,dy:65});
 assert.equal(dropRes.status,200);
 assert.equal(f.db.prepare('SELECT ordinal FROM mobile_room_action_streams WHERE room_id=? AND client_id=?').get(roomId,clientId).ordinal,ordinal);
 // Verify 402 ENERGY_EMPTY rollback after volatile move preserves the move position, strips profile from persisted receipt, and still returns fresh profile on replay.
 const paidRoom=f.call(a,'/api/rooms',{mode:'random',pieces:48,visibility:'public'}).data;
 const cPaid=f.service.realtime.subscribe({roomId:paidRoom.room.id,identity:a,authorization:'Bearer '+paidRoom.token,artworkSnapshot:true});
 f.service.realtime.actionCapabilities(cPaid);
 f.patchProfile(a,{energy:0,autoSupply:false});
 const cid2=rid(),gPaid=rid(),pg0=paidRoom.room.puzzle.groups[0].id;
 assert.equal(f.service.realtime.writeAction(cPaid,{id:rid(),clientId:cid2,gestureId:gPaid,ordinal:1,action:{type:'claim',groupId:pg0}}).status,200);
 assert.equal(f.service.realtime.writeAction(cPaid,{id:rid(),clientId:cid2,gestureId:gPaid,ordinal:2,action:{type:'move',groupId:pg0,seq:1,dx:123,dy:45}}).status,200);
 const failEnv={id:rid(),clientId:cid2,gestureId:gPaid,ordinal:3,action:{type:'drop',groupId:pg0,seq:2,dx:0,dy:0}};
 const denied=f.service.realtime.writeAction(cPaid,failEnv);
 assert.equal(denied.status,402);assert.equal(denied.data.code,'ENERGY_EMPTY');assert.equal(denied.data.profile.energy,0);
 const rawPaid=JSON.parse(f.db.prepare('SELECT data FROM mobile_rooms WHERE id=?').get(paidRoom.room.id).data);
 assert.equal(rawPaid.puzzle.groups.find(g=>g.id===pg0).dx,123,'volatile move before 402 rollback survives');
 assert.equal(rawPaid.leases[pg0],undefined,'402 releases the held lease');
 assert.equal(rawPaid.roomActions.receipts[failEnv.id].error.profile,undefined,'persisted error receipt must not embed profile payload');
 const replayed=f.service.realtime.writeAction(cPaid,failEnv);
 assert.equal(replayed.status,402);assert.equal(replayed.data.profile.energy,0,'replaying 402 receipt still attaches fresh profile');
 // HTTP move also buffers in memory and flushes on realtime.flush().
 const updatesBeforeHttpMove=f.roomUpdates(roomId);
 assert.equal(f.call(b,'/api/rooms/'+roomId,{type:'claim',groupId:g1},joined.data.token).status,200);
 const updatesAfterHttpClaim=f.roomUpdates(roomId);assert.ok(updatesAfterHttpClaim>updatesBeforeHttpMove);
 for(let seq=1;seq<=5;seq++){
  assert.equal(f.call(b,'/api/rooms/'+roomId,{type:'move',groupId:g1,seq,dx:30+seq,dy:40+seq},joined.data.token).status,200);
 }
 assert.equal(f.roomUpdates(roomId),updatesAfterHttpClaim,'HTTP moves must not write mobile_rooms immediately');
 f.service.realtime.flush();
 assert.equal(f.roomUpdates(roomId),updatesAfterHttpClaim+1,'flush persists buffered volatile room once');
 const flushed=JSON.parse(f.db.prepare('SELECT data FROM mobile_rooms WHERE id=?').get(roomId).data);
 assert.equal(flushed.puzzle.groups.find(g=>g.id===g1).dx,35);
});

test('keepalive heartbeat avoids room rewrites, revision bumps and WS fanout while still falling back on state changes',t=>{
 const f=setupService(t),a=actor('hb-a');
 const created=f.call(a,'/api/rooms',{mode:'random',pieces:48,visibility:'public'}).data;
 const roomId=created.room.id,path='/api/rooms/'+roomId;
 let notifications=0;
 const unsub=f.service.realtime.onChange((id,kind)=>{if(id===roomId&&kind.room)notifications++;});
 t.after(unsub);
 const beforeRev=created.room.revision,beforeUpdates=f.roomUpdates(roomId);
 f.advance(5000);
 const hb=f.call(a,path,{type:'heartbeat'},created.token);
 assert.equal(hb.status,200);
 assert.equal(hb.data.revision,beforeRev,'routine keepalive heartbeat does not bump revision');
 assert.equal(f.roomUpdates(roomId),beforeUpdates,'routine keepalive heartbeat does not immediately rewrite mobile_rooms');
 assert.equal(notifications,0,'routine keepalive heartbeat does not trigger WS room fanout');
 assert.equal(f.service.realtime.stats().volatileHeartbeats,1);
 // Lobby reflects refreshed lastSeen from volatile heartbeat.
 assert.equal(f.call(a,'/api/lobby?limit=24').data.rooms.find(r=>r.id===roomId).players,1);
 // Expired lease forces fallback to durable path so lease cleanup broadcasts and persists.
 const g0=created.room.puzzle.groups[0].id;
 assert.equal(f.call(a,path,{type:'claim',groupId:g0},created.token).status,200);
 const updatesAfterClaim=f.roomUpdates(roomId),notifsAfterClaim=notifications;
 f.advance(16000);
 const hbExpire=f.call(a,path,{type:'heartbeat'},created.token);
 assert.equal(hbExpire.status,200);
 assert.equal(hbExpire.data.leases[g0],undefined,'expired lease is cleared on heartbeat');
 assert.ok(f.roomUpdates(roomId)>updatesAfterClaim,'lease-expiring heartbeat persists durably');
 assert.ok(notifications>notifsAfterClaim,'lease-expiring heartbeat notifies WS peers');
});

test('incremental public/owned list caches stay accurate across room lifecycle and cap roomActions.gestures at 48',t=>{
 const f=setupService(t),a=actor('cache-owner'),b=actor('cache-guest');
 f.call(a,'/api/mobile/profile');
 f.patchProfile(a,{energy:10000});
 const done1=f.call(a,'/api/rooms',{mode:'random',pieces:48,visibility:'public'}).data;
 f.finish(a,done1);
 const live=f.call(a,'/api/rooms',{mode:'random',pieces:48,visibility:'public'}).data;
 const roomId=live.room.id,path='/api/rooms/'+roomId;
 assert.equal(f.call(a,'/api/lobby?limit=24').data.total,1);
 assert.equal(f.call(a,'/api/mobile/profile').data.ownedRooms.length,2);
 const bt=f.call(b,path+'/join',{}).data;
 assert.equal(f.call(a,'/api/lobby?limit=24').data.rooms[0].players,2);
 assert.equal(f.call(a,'/api/mobile/profile').data.ownedRooms.find(r=>r.id===roomId).players,2);
 // Drop a piece and verify both public lobby and ownedRooms see updated placed count immediately.
 const g0=live.room.puzzle.groups[0].id;
 assert.equal(f.call(a,path,{type:'claim',groupId:g0},live.token).status,200);
 assert.equal(f.call(a,path,{type:'drop',groupId:g0,dx:0,dy:0,seq:1},live.token).status,200);
 assert.equal(f.call(a,'/api/lobby?limit=24').data.rooms[0].placed,1);
 assert.equal(f.call(a,'/api/mobile/profile').data.ownedRooms.find(r=>r.id===roomId).placed,1);
 // External SQLite edit is detected via PRAGMA data_version.
 f.external(roomId,d=>{d.title='外部同步标题';});
 assert.equal(f.call(a,'/api/lobby?limit=24').data.rooms[0].title,'外部同步标题');
 assert.equal(f.call(a,'/api/mobile/profile').data.ownedRooms.find(r=>r.id===roomId).title,'外部同步标题');
 // Gesture history inside roomActions is bounded to 48 closed gestures.
 const ca=f.service.realtime.subscribe({roomId,identity:a,authorization:'Bearer '+live.token,artworkSnapshot:true});
 f.service.realtime.actionCapabilities(ca);
 const cid=rid(),g1=live.room.puzzle.groups[1].id;let ord=0;
 for(let i=0;i<60;i++){
  const gid=rid();
  assert.equal(f.service.realtime.writeAction(ca,{id:rid(),clientId:cid,gestureId:gid,ordinal:++ord,action:{type:'claim',groupId:g1}}).status,200);
  assert.equal(f.service.realtime.writeAction(ca,{id:rid(),clientId:cid,gestureId:gid,ordinal:++ord,action:{type:'release',groupId:g1}}).status,200);
 }
 const raw=JSON.parse(f.db.prepare('SELECT data FROM mobile_rooms WHERE id=?').get(roomId).data);
 assert.ok(Object.keys(raw.roomActions.gestures).length<=48,'closed gestures capped at 48, got '+Object.keys(raw.roomActions.gestures).length);
});

test('WS hub skips redundant room:delta echo back to acting peer while pushing delta to teammates',async t=>{
 mkdirSync(resolve('work'),{recursive:true});
 const dir=mkdtempSync(resolve('work/ws-echo-perf-'));
 const service=createMobileService({databasePath:resolve(dir,'mobile.sqlite'),roomFlushMs:60000,cursorFlushMs:60000});
 const gateway=createH5Gateway({upstream:'http://127.0.0.1',allowedOrigins:[origin],databasePath:resolve(dir,'sessions.sqlite'),mobileService:service});
 const base=await listen(gateway),sockets=[];
 t.after(async()=>{for(const s of sockets)s.terminate();gateway.realtime.close();await new Promise(done=>gateway.close(done));rmSync(dir,{recursive:true,force:true});});
 const call=async(actor,path,body,token)=>{const r=await fetch(base+'/h5'+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(actor?{'X-Jigsaw-H5-Session':actor.session}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
 const session=async()=>{const r=await call(null,'/session',{});return {session:r.data.token};};
 const connect=(actor,ticket)=>new Promise((done,fail)=>{
  const ws=new WebSocket(base.replace('http:','ws:')+'/h5/realtime',{headers:{Origin:origin}});sockets.push(ws);
  const messages=[],waiters=[];
  const peer={ws,messages,waitFor(pred){const hit=messages.find(pred);if(hit)return Promise.resolve(hit);return new Promise((res,rej)=>{const timer=setTimeout(()=>rej(Error('timeout')),3000);waiters.push({pred,res:v=>{clearTimeout(timer);res(v);}});});}};
  ws.on('message',bytes=>{const v=JSON.parse(bytes.toString());messages.push(v);for(let i=waiters.length-1;i>=0;i--)if(waiters[i].pred(v))waiters.splice(i,1)[0].res(v);});
  ws.once('error',fail);
  ws.once('open',()=>{ws.send(JSON.stringify({type:'subscribe',roomId:ticket.room.id,token:ticket.token,session:actor.session}));done(peer);});
 });
 const a=await session(),b=await session();
 const ticket=(await call(a,'/api/rooms',{mode:'random',pieces:48,visibility:'private',requestId:rid()})).data;
 const bt=(await call(b,'/api/rooms/'+ticket.room.id+'/join',{inviteCode:ticket.inviteCode})).data;
 const pa=await connect(a,ticket),pb=await connect(b,bt);
 await Promise.all([pa.waitFor(m=>m.type==='room'),pb.waitFor(m=>m.type==='room')]);
 const baseRev=pa.messages.find(m=>m.type==='room').data.revision;
 const cid=rid(),gid=rid(),g0=ticket.room.puzzle.groups[0].id;
 const claimId=rid(),moveId=rid();
 pa.ws.send(JSON.stringify({type:'action',id:claimId,clientId:cid,gestureId:gid,ordinal:1,since:baseRev,action:{type:'claim',groupId:g0}}));
 const claimAck=await pa.waitFor(m=>m.type==='action-result'&&m.id===claimId);
 assert.equal(claimAck.status,200);
 pa.ws.send(JSON.stringify({type:'action',id:moveId,clientId:cid,gestureId:gid,ordinal:2,since:claimAck.data.revision,action:{type:'move',groupId:g0,seq:1,dx:88,dy:99}}));
 const moveAck=await pa.waitFor(m=>m.type==='action-result'&&m.id===moveId);
 assert.equal(moveAck.status,200);
 const peerMoveDelta=await pb.waitFor(m=>m.type==='room'&&m.data.revision===moveAck.data.revision);
 assert.equal(peerMoveDelta.data.groups.find(g=>g.id===g0).dx,88,'teammate receives live volatile move delta');
 await wait(80);
 const actorEchoes=pa.messages.filter(m=>m.type==='room'&&m.data.revision>baseRev);
 assert.equal(actorEchoes.length,0,'actor must not receive redundant room:delta echoes for revisions already returned in action-result');
});
