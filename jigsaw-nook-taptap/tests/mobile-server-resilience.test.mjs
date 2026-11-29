import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {WebSocket} from 'ws';
import {createMobileService} from '../server/mobile-service.mjs';
import {createH5Gateway,legacyWebView} from '../server/h5-gateway.mjs';
import {PHOTOS,photoGuidance,gridForDimensions} from '../outputs/mobile/engine.mjs';

const rid=()=>randomBytes(16).toString('hex');
const identity=()=>randomBytes(32).toString('hex');
const DAY=86400000,HOUR=3600000;
const photo=PHOTOS.find(p=>p.galleryVisible!==false&&gridForDimensions(photoGuidance(p.id).width,photoGuidance(p.id).height,48).count===48);

function fixture(t,extraOptions={}){
 mkdirSync(resolve('work'),{recursive:true});
 const dir=mkdtempSync(resolve('work/mobile-server-resilience-')),databasePath=resolve(dir,'mobile.sqlite');
 let now=Date.parse('2026-11-29T12:00:00Z');
 const service=createMobileService({databasePath,now:()=>now,randomInt:(_min,max)=>max-1,requestPruneStartMs:DAY,...extraOptions});
 const db=new DatabaseSync(databasePath);
 t.after(()=>{db.close();service.close();rmSync(dir,{recursive:true,force:true});});
 const call=(actor,url,body,token,method=body===undefined?'GET':'POST')=>service.handle({identity:actor,url,method,body,authorization:token?'Bearer '+token:undefined,artworkSnapshot:true});
 const ok=(...args)=>{const reply=call(...args);assert.ok([200,201].includes(reply.status),JSON.stringify(reply));return reply.data;};
 return {dir,databasePath,service,db,call,ok,get now(){return now;},tick:ms=>{now+=ms;}};
}

test('non-drop idempotent mutations store compact receipt:1 rows and replay fresh views without double-granting',t=>{
 const f=fixture(t),actor=identity();
 // Initialize player and seed high coins + energy pack + unopened gift.
 f.ok(actor,'/api/mobile/profile');
 const rawProfile=JSON.parse(f.db.prepare('SELECT data FROM mobile_profiles WHERE id=?').get(actor).data);
 f.db.prepare('UPDATE mobile_profiles SET data=? WHERE id=?').run(JSON.stringify({...rawProfile,level:10,energy:10,energyAt:f.now,supply:{energy:2,create:5}}),actor);
 f.db.prepare('INSERT INTO mobile_collection_wallets(owner,coins,fragments,equipped) VALUES(?,?,?,NULL) ON CONFLICT(owner) DO UPDATE SET coins=excluded.coins').run(actor,5000,0);
 f.db.prepare('INSERT INTO mobile_task_gifts(id,owner,kind,source,energy,xp,created_at,opened_at) VALUES(?,?,?,?,?,?,?,NULL)').run(rid(),actor,'ten-5','test-gift-1',5,2,f.now);

 // 1. create-room
 const createReq={mode:'selected',imageId:photo.id,pieces:48,visibility:'private',requestId:rid()};
 const created=f.ok(actor,'/api/rooms',createReq);
 const createRow=f.db.prepare("SELECT response FROM mobile_requests WHERE owner=? AND scope='create-room' AND request_id=?").get(actor,createReq.requestId);
 assert.ok(createRow.response.length<400,'create-room receipt should be compact, got '+createRow.response.length);
 assert.equal(JSON.parse(createRow.response).receipt,1);
 const createdRetry=f.ok(actor,'/api/rooms',createReq);
 assert.equal(createdRetry.token,created.token);
 assert.equal(createdRetry.playerId,created.playerId);
 assert.equal(createdRetry.room.id,created.room.id);
 assert.equal(createdRetry.inviteCode,created.inviteCode);
 assert.equal(createdRetry.room.puzzle.groups.length,created.room.puzzle.groups.length);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mobile_rooms WHERE owner=?').get(actor).n,1,'retry must not create a second room');
 assert.equal(f.call(actor,'/api/rooms',{...createReq,pieces:108}).status,409);

 // 2. help (assistance)
 const helpReq={kind:'hint',lasting:true,requestId:rid()};
 const helped=f.ok(actor,'/api/rooms/'+created.room.id+'/assistance',helpReq,created.token);
 const helpRow=f.db.prepare('SELECT response FROM mobile_requests WHERE owner=? AND scope=? AND request_id=?').get(actor,'help:'+created.room.id,helpReq.requestId);
 assert.ok(helpRow.response.length<64,'help receipt should be tiny, got '+helpRow.response.length);
 assert.equal(JSON.parse(helpRow.response).receipt,1);
 const helpedRetry=f.ok(actor,'/api/rooms/'+created.room.id+'/assistance',helpReq,created.token);
 assert.equal(helpedRetry.freeRemaining.hint,helped.freeRemaining.hint,'retry must not consume a second free hint');
 assert.equal(helpedRetry.grants.length,helped.grants.length);

 // 3. gift-open
 const giftReq={kind:'ten-5',quantity:1,requestId:rid()};
 const giftOpened=f.ok(actor,'/api/mobile/gifts/open',giftReq);
 const giftRow=f.db.prepare("SELECT response FROM mobile_requests WHERE owner=? AND scope='gift-open' AND request_id=?").get(actor,giftReq.requestId);
 assert.ok(giftRow.response.length<500,'gift-open receipt should be compact, got '+giftRow.response.length);
 assert.equal(JSON.parse(giftRow.response).receipt,1);
 assert.equal(JSON.parse(giftRow.response).profile,undefined,'receipt must not embed full profile');
 const giftRetry=f.ok(actor,'/api/mobile/gifts/open',giftReq);
 assert.deepEqual(giftRetry.opened,giftOpened.opened);
 assert.equal(giftRetry.profile.energy,giftOpened.profile.energy,'retry must not double-grant energy');
 assert.equal(giftRetry.profile.totalXp,giftOpened.profile.totalXp);

 // 4. supply-use
 const useReq={kind:'energy',requestId:rid()};
 const used=f.ok(actor,'/api/mobile/supply/use',useReq);
 const useRow=f.db.prepare("SELECT response FROM mobile_requests WHERE owner=? AND scope='supply-use' AND request_id=?").get(actor,useReq.requestId);
 assert.ok(useRow.response.length<64,'supply-use receipt should be tiny, got '+useRow.response.length);
 const usedRetry=f.ok(actor,'/api/mobile/supply/use',useReq);
 assert.equal(usedRetry.supply.energy,used.supply.energy,'retry must not consume a second energy pack');

 // 5. weekly-gift-claim
 f.ok(actor,'/api/mobile/retention');
 const weeklyReq={requestId:rid()};
 const weekly=f.ok(actor,'/api/mobile/retention/weekly-claim',weeklyReq);
 const weeklyRow=f.db.prepare("SELECT response FROM mobile_requests WHERE owner=? AND scope='weekly-gift-claim' AND request_id=?").get(actor,weeklyReq.requestId);
 assert.ok(weeklyRow.response.length<500,'weekly-gift-claim receipt should be compact, got '+weeklyRow.response.length);
 assert.equal(JSON.parse(weeklyRow.response).receipt,1);
 const weeklyRetry=f.ok(actor,'/api/mobile/retention/weekly-claim',weeklyReq);
 assert.deepEqual(weeklyRetry.granted,weekly.granted);
 assert.equal(weeklyRetry.profile.collection.coins,weekly.profile.collection.coins);

 // 6. collection-buy
 const catalog=f.ok(actor,'/api/mobile/collection');
 const buyable=catalog.packs.find(pack=>!pack.owned&&!pack.adUnlock&&pack.price>0&&pack.price<=5000);
 assert.ok(buyable,'expected at least one buyable pack');
 const buyReq={packId:buyable.id,requestId:rid()};
 const bought=f.ok(actor,'/api/mobile/collection/buy',buyReq);
 const buyRow=f.db.prepare("SELECT response FROM mobile_requests WHERE owner=? AND scope='collection-buy' AND request_id=?").get(actor,buyReq.requestId);
 assert.ok(buyRow.response.length<1000,'collection-buy receipt should be compact, got '+buyRow.response.length);
 assert.equal(JSON.parse(buyRow.response).receipt,1);
 assert.equal(JSON.parse(buyRow.response).profile,undefined,'collection-buy receipt must not embed full profile');
 const boughtRetry=f.ok(actor,'/api/mobile/collection/buy',buyReq);
 assert.deepEqual(boughtRetry.purchase,bought.purchase);
 assert.equal(boughtRetry.profile.collection.coins,bought.profile.collection.coins);

 // 7. level-offline-clears
 const levelsView=f.ok(actor,'/api/levels');
 const firstLevel=levelsView.chapters[0].levels[0];
 const clearReq={requestId:rid(),clears:[{clearId:rid(),levelId:firstLevel.id,completedAt:f.now-1000,elapsedMs:firstLevel.pieces*300,pieces:firstLevel.pieces}]};
 const cleared=f.ok(actor,'/api/levels/offline-clears',clearReq);
 const clearRow=f.db.prepare("SELECT response FROM mobile_requests WHERE owner=? AND scope='level-offline-clears' AND request_id=?").get(actor,clearReq.requestId);
 assert.ok(clearRow.response.length<500,'offline-clears receipt should be compact, got '+clearRow.response.length);
 assert.equal(JSON.parse(clearRow.response).receipt,1);
 const clearedRetry=f.ok(actor,'/api/levels/offline-clears',clearReq);
 assert.deepEqual(clearedRetry.results,cleared.results);
 assert.equal(clearedRetry.energy,cleared.energy);
 assert.equal(clearedRetry.profile.energy,cleared.profile.energy);

 // 8. Legacy pre-receipt rows without receipt:1 still replay verbatim.
 const legacyReply={legacyMarker:true,opened:{energy:99}};
 f.db.prepare("UPDATE mobile_requests SET response=? WHERE owner=? AND scope='gift-open' AND request_id=?").run(JSON.stringify(legacyReply),actor,giftReq.requestId);
 assert.deepEqual(f.ok(actor,'/api/mobile/gifts/open',giftReq),legacyReply);
});

test('multi-stage pruneRequests prunes expired other receipts, ad challenges, tool grants, and old events with indexes',async t=>{
 const f=fixture(t,{requestPruneBatch:2,requestPruneYieldMs:0});
 // Verify all new cleanup indexes exist.
 assert.ok(f.db.prepare("SELECT 1 FROM pragma_index_list('mobile_ad_challenges') WHERE name='mobile_ad_challenges_expires'").get());
 assert.ok(f.db.prepare("SELECT 1 FROM pragma_index_list('mobile_tool_grants') WHERE name='mobile_tool_grants_expires'").get());
 assert.ok(f.db.prepare("SELECT 1 FROM pragma_index_list('mobile_events') WHERE name='mobile_events_created'").get());

 const insReq=f.db.prepare('INSERT INTO mobile_requests VALUES(?,?,?,?,?,?)');
 insReq.run('u1','room-action:r1','ra-old','h','{}',f.now-25*HOUR);
 insReq.run('u1','room-action:r1','ra-fresh','h','{}',f.now-HOUR);
 insReq.run('u1','gift-open','gift-3d','h','{}',f.now-3*DAY);
 insReq.run('u1','gift-open','gift-15d','h','{}',f.now-15*DAY);
 insReq.run('u1','create-room','room-20d','h','{}',f.now-20*DAY);

 const insAd=f.db.prepare('INSERT INTO mobile_ad_challenges VALUES(?,?,?,?,?,?,?,0)');
 insAd.run('tok-old','u1','energy','r1','supply','h',f.now-8*DAY);
 insAd.run('tok-recent','u1','energy','r2','supply','h',f.now-DAY);
 insAd.run('tok-live','u1','energy','r3','supply','h',f.now+HOUR);

 const insGrant=f.db.prepare('INSERT INTO mobile_tool_grants VALUES(?,?,?,?,?,?)');
 insGrant.run('room1','u1','g-old','underlay',f.now-8*DAY,'{}');
 insGrant.run('room1','u1','g-recent','underlay',f.now-DAY,'{}');
 insGrant.run('room1','u1','g-live','underlay',f.now+DAY,'{}');

 const insEvent=f.db.prepare('INSERT INTO mobile_events(owner,kind,room_id,data,created_at) VALUES(?,?,?,?,?)');
 insEvent.run('u1','room-join','room1','{}',f.now-95*DAY);
 insEvent.run('u1','room-join','room1','{}',f.now-91*DAY);
 insEvent.run('u1','room-join','room1','{}',f.now-30*DAY);

 const removedRequests=await f.service.pruneRequests();
 assert.equal(removedRequests,3,'1 old room-action + 2 old other requests pruned');
 assert.deepEqual(f.db.prepare('SELECT request_id FROM mobile_requests ORDER BY request_id').all().map(r=>r.request_id),['gift-3d','ra-fresh']);
 assert.deepEqual(f.db.prepare('SELECT token FROM mobile_ad_challenges ORDER BY token').all().map(r=>r.token),['tok-live','tok-recent']);
 assert.deepEqual(f.db.prepare('SELECT request_id FROM mobile_tool_grants ORDER BY request_id').all().map(r=>r.request_id),['g-live','g-recent']);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mobile_events').get().n,1,'only the 30-day event stays');
});

test('brand-new players are marked room-history seeded automatically to avoid full mobile_rooms scans',t=>{
 const f=fixture(t),freshPlayer=identity();
 f.ok(freshPlayer,'/api/mobile/profile');
 assert.ok(f.db.prepare('SELECT 1 FROM mobile_room_history_seeded WHERE owner=?').get(freshPlayer),'new player should be pre-seeded on profile creation');
});

test('legacyWebView only gates Chrome < 93 or unversioned legacy tokens, never modern Huawei/HarmonyOS Chrome 93+',()=>{
 assert.equal(legacyWebView('Mozilla/5.0 (Linux; Android 10; ABR-AL00; wv) Chrome/88.0.4324.93 Mobile Safari/537.36'),true);
 assert.equal(legacyWebView('Mozilla/5.0 (Linux; Android 10; wv) Chrome/92.0.4515.131 Mobile Safari/537.36'),true);
 assert.equal(legacyWebView('Mozilla/5.0 (Linux; Android 10; wv) Chrome/93.0.4577.82 Mobile Safari/537.36'),false);
 assert.equal(legacyWebView('Mozilla/5.0 (Linux; Android 12; DBY-W09 Build/HUAWEIDBY-W09; wv) AppleWebKit/537.36 Chrome/121.0.6167.71 Mobile Safari/537.36'),false);
 assert.equal(legacyWebView('Mozilla/5.0 (Linux; Android 12; HarmonyOS; NOH-AN00; HMSCore 6.13.0.302) Chrome/114.0.5735.196 Mobile Safari/537.36'),false);
 assert.equal(legacyWebView('Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 ArkWeb/4.1.6.1 Mobile Safari/537.36'),true);
 assert.equal(legacyWebView(''),false);
});

test('h5-gateway indexes h5_sessions(expires_at) and honors configurable maxSessions',async t=>{
 mkdirSync(resolve('work'),{recursive:true});
 const dir=mkdtempSync(resolve('work/h5-session-resilience-')),dbPath=resolve(dir,'sessions.sqlite');
 const mobileDb=resolve(dir,'mobile.sqlite');
 const mobileService=createMobileService({databasePath:mobileDb,requestPruneStartMs:DAY});
 const server=createH5Gateway({
  upstream:'http://127.0.0.1:1',allowedOrigins:['https://ma-h5-al.tapimg.com'],
  databasePath:dbPath,mobileService,maxSessions:100,sessionRateLimit:200,
 });
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 const db=new DatabaseSync(dbPath);
 t.after(async()=>{db.close();await new Promise(done=>server.close(done));rmSync(dir,{recursive:true,force:true});});
 assert.ok(db.prepare("SELECT 1 FROM pragma_index_list('h5_sessions') WHERE name='h5_sessions_expires'").get(),'h5_sessions_expires index');
 const port=server.address().port;
 // Fill to configured maxSessions=100, verify cap triggers 503, then freeing one slot succeeds with 201.
 const ins=db.prepare('INSERT INTO h5_sessions VALUES(?,?,?)');
 const future=Date.now()+DAY;
 for(let i=0;i<100;i++)ins.run('tok-'+i,'puzzle_guest='+i,future);
 const full=await fetch(`http://127.0.0.1:${port}/h5/session`,{method:'POST',headers:{Origin:'https://ma-h5-al.tapimg.com'}});
 assert.equal(full.status,503);
 db.prepare("DELETE FROM h5_sessions WHERE token_hash='tok-0'").run();
 const res=await fetch(`http://127.0.0.1:${port}/h5/session`,{method:'POST',headers:{Origin:'https://ma-h5-al.tapimg.com'}});
 assert.equal(res.status,201);
 const body=await res.json();
 assert.match(body.token,/^[a-f0-9]{64}$/);
});

test('room-realtime raises default per-IP WebSocket capacity above 16 while still enforcing explicit caps',async t=>{
 mkdirSync(resolve('work'),{recursive:true});
 const dir=mkdtempSync(resolve('work/ws-cap-resilience-')),origin='https://ma-h5-al.tapimg.com';
 const mobileService=createMobileService({databasePath:resolve(dir,'mobile.sqlite'),requestPruneStartMs:DAY});
 const gateway=createH5Gateway({
  upstream:'http://127.0.0.1:1',allowedOrigins:[origin],
  databasePath:resolve(dir,'sessions.sqlite'),mobileService,
 });
 await new Promise(done=>gateway.listen(0,'127.0.0.1',done));
 const sockets=[];
 t.after(async()=>{
  for(const ws of sockets)try{ws.terminate();}catch{}
  gateway.realtime.close();
  await new Promise(done=>gateway.close(done));
  rmSync(dir,{recursive:true,force:true});
 });
 const port=gateway.address().port;
 // Previously rejected at 17 (default maxConnectionsPerAddress=16); default is now 64.
 for(let i=0;i<20;i++){
  const ws=new WebSocket(`ws://127.0.0.1:${port}/h5/realtime`,{headers:{Origin:origin}});
  sockets.push(ws);
  await new Promise((res,rej)=>{ws.once('open',res);ws.once('error',rej);ws.once('unexpected-response',(_r,resp)=>rej(Error('rejected '+resp.statusCode)));});
 }
 assert.equal(sockets.length,20);
});
