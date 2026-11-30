import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMobileService} from '../server/mobile-service.mjs';

function fixture(t,serviceOptions={}){
 let now=Date.parse('2026-11-28T10:00:00Z');
 const dir=mkdtempSync(join(tmpdir(),'tuanzi-v2-')),databasePath=join(dir,'mobile.sqlite');
 const make=()=>createMobileService({now:()=>now,randomInt:min=>min,databasePath,...serviceOptions});
 let service=make();
 t.after(()=>{service.close();rmSync(dir,{recursive:true,force:true});});
 const owner=randomBytes(32).toString('hex');
 const callAs=(identity,url,body,method,extra={})=>service.handle({identity,url,method:method??(body===undefined?'GET':'POST'),body,artworkSnapshot:true,...extra});
 const okAs=(identity,url,body,method,extra={})=>{const r=callAs(identity,url,body,method,extra);assert.ok([200,201].includes(r.status),JSON.stringify(r).slice(0,300));return r.data;};
 const call=(url,body,method,extra={})=>callAs(owner,url,body,method,extra);
 const ok=(url,body,method,extra={})=>okAs(owner,url,body,method,extra);
 return {owner,call,ok,callAs,okAs,reqId:()=>randomBytes(16).toString('hex'),newPlayer:()=>randomBytes(32).toString('hex'),restart:()=>{service.close();service=make();},advance:ms=>{now+=ms;},now:()=>now};
}

test('Tuanzi 2.0 state persists across restarts and shares main-game collection wallet coins idempotently',t=>{
 const f=fixture(t);
 const profile=f.ok('/api/mobile/profile');
 assert.equal(profile.capabilities.tuanziTravel,true);

 const init=f.ok('/api/mobile/tuanzi-v2/state');
 assert.equal(init.ok,true);
 assert.equal(init.state,null);
 assert.equal(init.coins,profile.collection.coins);

 // Earn coins from postcard puzzle -> reflects immediately in main-game profile.collection.coins
 const earn1=f.ok('/api/mobile/tuanzi-v2/wallet',{source:'puzzle:cn-hangzhou:24',delta:50});
 assert.equal(earn1.coins,init.coins+50);
 assert.equal(earn1.applied,50);
 assert.equal(earn1.profile.collection.coins,init.coins+50);

 // Replaying the exact same ledger source is idempotent (applied=0, balance unchanged)
 const replay=f.ok('/api/mobile/tuanzi-v2/wallet',{source:'puzzle:cn-hangzhou:24',delta:50});
 assert.equal(replay.coins,init.coins+50);
 assert.equal(replay.applied,0);

 // Spending coins deducts from the exact same main-game wallet
 const spend=f.ok('/api/mobile/tuanzi-v2/wallet',{source:'shop:bento:1',delta:-30});
 assert.equal(spend.coins,init.coins+20);
 assert.equal(spend.applied,-30);

 // Overspending returns 409 COINS_INSUFFICIENT
 const short=f.call('/api/mobile/tuanzi-v2/wallet',{source:'gacha:overspend',delta:-500});
 assert.equal(short.status,409);
 assert.equal(short.data.code,'COINS_INSUFFICIENT');

 // Syncing Tuanzi 2.0 state survives a full server restart
 const saved=f.ok('/api/mobile/tuanzi-v2/sync',{state:{version:4,sceneOverride:'sunset-veranda',chinaCollected:['cn-hangzhou','cn-lhasa']}});
 assert.equal(saved.ok,true);
 f.restart();
 const reloaded=f.ok('/api/mobile/tuanzi-v2/state');
 assert.equal(reloaded.state.version,4);
 assert.equal(reloaded.state.sceneOverride,'sunset-veranda');
 assert.deepEqual(reloaded.state.chinaCollected,['cn-hangzhou','cn-lhasa']);
 assert.equal(reloaded.state.adClaims.dayKey,'2026-11-28');
 assert.equal(reloaded.coins,init.coins+20);
});

test('Developed Tuanzi postcards unlock exclusively in owner gallery, allow free public rooms, let guests join, and carry obtainment hints',t=>{
 const f=fixture(t);
 const guest=f.newPlayer();
 const reqId=()=>randomBytes(16).toString('hex');

 // Before developing any postcard: neither owner nor guest sees Tuanzi postcards in gallery
 const galBefore=f.ok('/api/mobile/gallery');
 assert.deepEqual(galBefore.tuanziImageIds,[]);
 assert.ok(!galBefore.imageIds.includes('tuanzi-cn-hangzhou'));

 // Undeveloped postcard (received only, developed:false) does NOT unlock in gallery yet
 f.ok('/api/mobile/tuanzi-v2/sync',{state:{version:4,postcards:[{uid:'pc-1',templateId:'cn-hangzhou',developed:false}]}});
 assert.deepEqual(f.ok('/api/mobile/gallery').tuanziImageIds,[]);

 // Owner develops cn-hangzhou (24-piece completed) -> unlocks in owner gallery ONLY
 const synced=f.ok('/api/mobile/tuanzi-v2/sync',{state:{version:4,postcards:[{uid:'pc-1',templateId:'cn-hangzhou',developed:true}],unlockedMainGallery:['cn-hangzhou']}});
 assert.deepEqual(synced.unlockedImageIds,['tuanzi-cn-hangzhou']);

 const ownerGallery=f.ok('/api/mobile/gallery');
 assert.deepEqual(ownerGallery.tuanziImageIds,['tuanzi-cn-hangzhou']);
 assert.ok(ownerGallery.imageIds.includes('tuanzi-cn-hangzhou'));
 const hangzhouPhoto=ownerGallery.photos.find(p=>p.id==='tuanzi-cn-hangzhou');
 assert.ok(hangzhouPhoto);
 assert.equal(hangzhouPhoto.src,'/tuanzi-v2/assets/postcards/cn-hangzhou.webp');
 assert.match(hangzhouPhoto.tuanziOrigin,/团子去旅行/);

 // Guest does NOT see tuanzi-cn-hangzhou in their gallery and CANNOT create a room with it
 const guestGallery=f.okAs(guest,'/api/mobile/gallery');
 assert.deepEqual(guestGallery.tuanziImageIds,[]);
 assert.ok(!guestGallery.imageIds.includes('tuanzi-cn-hangzhou'));
 const blocked=f.callAs(guest,'/api/rooms',{mode:'selected',imageId:'tuanzi-cn-hangzhou',pieces:108,visibility:'public',requestId:reqId()});
 assert.equal(blocked.status,403);
 assert.equal(blocked.data.code,'TUANZI_POSTCARD_LOCKED');
 assert.match(blocked.data.error,/团子去旅行/);

 // Owner creates a FREE public 108-piece room (does not spend creation ticket or starter free choice!)
 const beforeProfile=f.ok('/api/mobile/profile');
 const created=f.ok('/api/rooms',{mode:'selected',imageId:'tuanzi-cn-hangzhou',pieces:108,visibility:'public',requestId:reqId()});
 assert.equal(created.room.puzzle.imageId,'tuanzi-cn-hangzhou');
 assert.equal(created.room.photo.src,'/tuanzi-v2/assets/postcards/cn-hangzhou.webp');
 assert.match(created.room.tuanziOrigin,/团子去旅行/);
 const afterProfile=f.ok('/api/mobile/profile');
 assert.equal(afterProfile.supply.create,beforeProfile.supply.create);
 assert.equal(afterProfile.starterSelectionAvailable,beforeProfile.starterSelectionAvailable);

 // Owner can also create 48 and 300 piece public rooms cleanly
 const created48=f.ok('/api/rooms',{mode:'selected',imageId:'tuanzi-cn-hangzhou',pieces:48,visibility:'public',requestId:reqId()});
 assert.equal(created48.room.requestedPieces,48);
 assert.ok(created48.room.puzzle.cols*created48.room.puzzle.rows>=48&&created48.room.puzzle.cols*created48.room.puzzle.rows<=56);
 const created300=f.ok('/api/rooms',{mode:'selected',imageId:'tuanzi-cn-hangzhou',pieces:300,visibility:'public',requestId:reqId()});
 assert.equal(created300.room.requestedPieces,300);
 assert.ok(created300.room.puzzle.cols*created300.room.puzzle.rows>=280);

 // Guest sees the owner's public Tuanzi room in Lobby with thumbnail & obtainment hint, and CAN join it!
 const lobby=f.okAs(guest,'/api/lobby?limit=16');
 const listed=lobby.rooms.find(r=>r.id===created.room.id);
 assert.ok(listed,'owner public Tuanzi room should appear in public lobby');
 assert.equal(listed.thumbSrc,'/tuanzi-v2/assets/postcards/thumbs/cn-hangzhou.webp');
 assert.match(listed.tuanziOrigin,/团子去旅行/);

 const joined=f.okAs(guest,'/api/rooms/'+created.room.id+'/join',{requestId:reqId()});
 assert.equal(joined.room.id,created.room.id);
 assert.equal(joined.room.photo.src,'/tuanzi-v2/assets/postcards/cn-hangzhou.webp');
 assert.match(joined.room.tuanziOrigin,/团子去旅行/);

 // Random room creation NEVER selects a Tuanzi postcard
 const randomRoom=f.ok('/api/rooms',{mode:'random',pieces:48,visibility:'public',requestId:reqId()});
 assert.ok(!randomRoom.room.puzzle.imageId.startsWith('tuanzi-'));

 // Unlocked gallery persists across server restart
 f.restart();
 assert.deepEqual(f.ok('/api/mobile/gallery').tuanziImageIds,['tuanzi-cn-hangzhou']);
});

test('Tuanzi 2.0 endpoints emit authoritative serverNow and reject future clock jumps or clock rollbacks',t=>{
 const f=fixture(t);
 const stateRes=f.ok('/api/mobile/tuanzi-v2/state');
 const serverNow=stateRes.serverNow;
 assert.equal(typeof serverNow,'number');
 assert.equal(stateRes.clockMode,'server');

 // Normal sync at authoritative server time succeeds and returns serverNow
 const okSync=f.ok('/api/mobile/tuanzi-v2/sync',{state:{version:4,now:serverNow,status:'home',postcards:[]}});
 assert.equal(okSync.serverNow,serverNow);

 // Jumping client clock +30 days into the future is rejected with 409 TUANZI_CLOCK_SKEW + serverNow
 const futureRes=f.call('/api/mobile/tuanzi-v2/sync',{state:{version:4,now:serverNow+30*86400000,status:'home',postcards:[]}});
 assert.equal(futureRes.status,409);
 assert.equal(futureRes.data.code,'TUANZI_CLOCK_SKEW');
 assert.equal(futureRes.data.serverNow,serverNow);

 // Advancing server clock by 2 hours allows syncing up to the new authoritative time
 f.advance(2*3600*1000);
 const advancedNow=f.ok('/api/mobile/tuanzi-v2/state').serverNow;
 assert.equal(advancedNow,serverNow+2*3600*1000);
 const okSync2=f.ok('/api/mobile/tuanzi-v2/sync',{state:{version:4,now:advancedNow,status:'home',postcards:[]}});
 assert.equal(okSync2.serverNow,advancedNow);

 // Rolling client clock backwards by 1 hour is rejected with 409 TUANZI_CLOCK_ROLLBACK + serverNow
 const rollbackRes=f.call('/api/mobile/tuanzi-v2/sync',{state:{version:4,now:advancedNow-3600*1000,status:'home',postcards:[]}});
 assert.equal(rollbackRes.status,409);
 assert.equal(rollbackRes.data.code,'TUANZI_CLOCK_ROLLBACK');
 assert.equal(rollbackRes.data.serverNow,advancedNow);
});

test('Tuanzi 2.0 rewarded ads enforce server challenge/redeem/cancel, Beijing daily caps, idempotency, and coin anti-tamper',t=>{
 const f=fixture(t,{adEnabled:true});
 const init=f.ok('/api/mobile/tuanzi-v2/state');
 assert.equal(init.adClaims.dayKey,'2026-11-28');
 assert.equal(init.adClaims.remaining.gachaFree,3);
 assert.equal(init.adClaims.remaining.chinaWish,1);
 const startCoins=init.coins;

 // 1. Forged token on /ad/redeem is rejected with 403 AD_REQUIRED
 const forged=f.call('/api/mobile/tuanzi-v2/ad/redeem',{placement:'gachaFree',requestId:f.reqId(),rewardToken:'deadbeef',completed:true});
 assert.equal(forged.status,403);
 assert.equal(forged.data.code,'AD_REQUIRED');

 // 2. Early cancel marks challenge used=2 (un-redeemable) without consuming daily quota
 const cancelReqId=f.reqId();
 const chCancel=f.ok('/api/mobile/tuanzi-v2/ad/challenge',{placement:'chinaWish',requestId:cancelReqId});
 const cancelled=f.ok('/api/mobile/tuanzi-v2/ad/cancel',{placement:'chinaWish',requestId:cancelReqId,rewardToken:chCancel.rewardToken});
 assert.equal(cancelled.adClaims.remaining.chinaWish,1);
 const redeemCancelled=f.call('/api/mobile/tuanzi-v2/ad/redeem',{placement:'chinaWish',requestId:cancelReqId,rewardToken:chCancel.rewardToken,completed:true});
 assert.equal(redeemCancelled.status,403);
 assert.equal(redeemCancelled.data.code,'AD_EXPIRED');

 // 3. Completing chinaWish (daily limit 1) succeeds once, idempotent retry succeeds without double-count, 2nd attempt hits 409
 const wishReq1=f.reqId();
 const wishCh1=f.ok('/api/mobile/tuanzi-v2/ad/challenge',{placement:'chinaWish',requestId:wishReq1});
 const wishRedeem1=f.ok('/api/mobile/tuanzi-v2/ad/redeem',{placement:'chinaWish',requestId:wishReq1,rewardToken:wishCh1.rewardToken,completed:true});
 assert.equal(wishRedeem1.redeemed,true);
 assert.equal(wishRedeem1.adClaims.counts.chinaWish,1);
 assert.equal(wishRedeem1.adClaims.remaining.chinaWish,0);
 // Idempotent network retry returns original success
 const wishRetry=f.ok('/api/mobile/tuanzi-v2/ad/redeem',{placement:'chinaWish',requestId:wishReq1,rewardToken:wishCh1.rewardToken,completed:true});
 assert.equal(wishRetry.redeemed,true);
 assert.equal(wishRetry.adClaims.counts.chinaWish,1);
 // Second distinct chinaWish challenge on the same Beijing day is blocked BEFORE ad playback
 const wishBlocked=f.call('/api/mobile/tuanzi-v2/ad/challenge',{placement:'chinaWish',requestId:f.reqId()});
 assert.equal(wishBlocked.status,409);
 assert.equal(wishBlocked.data.code,'TUANZI_AD_DAILY_LIMIT');
 assert.equal(wishBlocked.data.adClaims.remaining.chinaWish,0);

 // 4. Tampering state.adClaims via /sync cannot reset server-enforced counts
 const syncRes=f.ok('/api/mobile/tuanzi-v2/sync',{state:{version:4,now:init.serverNow,status:'home',postcards:[],adClaims:{dayKey:'2026-11-28',counts:{chinaWish:0}}}});
 assert.equal(syncRes.adClaims.counts.chinaWish,1);
 const afterState=f.ok('/api/mobile/tuanzi-v2/state');
 assert.equal(afterState.state.adClaims.counts.chinaWish,1);
 assert.equal(afterState.adClaims.remaining.chinaWish,0);

 // 5. puzzleDouble awards bounded coins directly on server, blocks duplicate cardUid, and blocks raw /wallet ad coin minting
 const fakeWallet=f.call('/api/mobile/tuanzi-v2/wallet',{source:'tuanzi:ad:double:fake:1',delta:100});
 assert.equal(fakeWallet.status,403);
 assert.equal(fakeWallet.data.code,'TUANZI_AD_REDEEM_REQUIRED');

 const dblReq=f.reqId();
 const dblCh=f.ok('/api/mobile/tuanzi-v2/ad/challenge',{placement:'puzzleDouble',requestId:dblReq,cardUid:'pc-hz-01'});
 const dblRedeem=f.ok('/api/mobile/tuanzi-v2/ad/redeem',{placement:'puzzleDouble',requestId:dblReq,rewardToken:dblCh.rewardToken,completed:true,baseCoins:9999,cardUid:'pc-hz-01'});
 assert.equal(dblRedeem.extraCoins,120,'server clamps double reward to safe upper bound');
 assert.equal(dblRedeem.coins,startCoins+120);
 assert.equal(dblRedeem.adClaims.counts.puzzleDouble,1);
 // Idempotent retry does NOT award another +120 coins
 const dblRetry=f.ok('/api/mobile/tuanzi-v2/ad/redeem',{placement:'puzzleDouble',requestId:dblReq,rewardToken:dblCh.rewardToken,completed:true,baseCoins:9999,cardUid:'pc-hz-01'});
 assert.equal(dblRetry.coins,startCoins+120);
 // Trying to double-claim the exact same postcard cardUid again is blocked with 409 TUANZI_AD_ALREADY_CLAIMED
 const dupCard=f.call('/api/mobile/tuanzi-v2/ad/challenge',{placement:'puzzleDouble',requestId:f.reqId(),cardUid:'pc-hz-01'});
 assert.equal(dupCard.status,409);
 assert.equal(dupCard.data.code,'TUANZI_AD_ALREADY_CLAIMED');

 // 6. Crossing Beijing midnight (2026-11-28 18:00+08 -> +8h -> 2026-11-29 02:00+08) resets daily quotas cleanly
 f.advance(8*3600*1000);
 const nextDay=f.ok('/api/mobile/tuanzi-v2/state');
 assert.equal(nextDay.adClaims.dayKey,'2026-11-29');
 assert.equal(nextDay.adClaims.remaining.chinaWish,1);
 assert.equal(nextDay.adClaims.remaining.puzzleDouble,3);

 // 7. Web profile (ads disabled) rejects ad challenge cleanly with 503 ADS_UNAVAILABLE
 const webF=fixture(t,{runtimeProfile:'web'});
 const webCh=webF.call('/api/mobile/tuanzi-v2/ad/challenge',{placement:'gachaFree',requestId:webF.reqId()});
 assert.equal(webCh.status,503);
 assert.equal(webCh.data.code,'ADS_UNAVAILABLE');
});

test('H5 gateway serves remote Tuanzi 2.0 full-res postcards & thumbs lazily with CORP/CORS headers and blocks traversal',async t=>{
 const {createH5Gateway}=await import('../server/h5-gateway.mjs');
 const dir=mkdtempSync(join(tmpdir(),'tuanzi-v2-gw-'));
 const service=createMobileService({databasePath:join(dir,'mobile.sqlite'),adEnabled:true});
 const gw=createH5Gateway({upstream:'http://127.0.0.1',databasePath:join(dir,'sessions.sqlite'),mobileService:service,allowedOrigins:['http://127.0.0.1:3213'],assetPaths:[]});
 t.after(async()=>{await new Promise(r=>gw.close(r));rmSync(dir,{recursive:true,force:true});});
 await new Promise(r=>gw.listen(0,'127.0.0.1',r));
 const {port}=gw.address();
 const base=`http://127.0.0.1:${port}`;

 // Full-res non-starter China postcard streams remotely from /h5/assets/tuanzi-v2/postcards/*.webp
 const fullRes=await fetch(`${base}/h5/assets/tuanzi-v2/postcards/cn-beijing.webp`,{headers:{Origin:'http://127.0.0.1:3213'}});
 assert.equal(fullRes.status,200);
 assert.equal(fullRes.headers.get('content-type'),'image/webp');
 assert.equal(fullRes.headers.get('cross-origin-resource-policy'),'cross-origin');
 assert.equal(fullRes.headers.get('access-control-allow-origin'),'http://127.0.0.1:3213');
 const fullBytes=await fullRes.arrayBuffer();
 assert.ok(fullBytes.byteLength>50000,'full-res postcard should be high-res WebP');

 // Lightweight thumbnail is much smaller than full-res
 const thumbRes=await fetch(`${base}/h5/assets/tuanzi-v2/postcards/thumbs/cn-beijing.webp`);
 assert.equal(thumbRes.status,200);
 const thumbBytes=await thumbRes.arrayBuffer();
 assert.ok(thumbBytes.byteLength>2000&&thumbBytes.byteLength<fullBytes.byteLength/3,'thumbnail must be much smaller than full-res');

 // Path traversal and invalid filenames are strictly rejected with 404
 const bad1=await fetch(`${base}/h5/assets/tuanzi-v2/postcards/%2e%2e/cat/tuanzi-nap.webp`);
 assert.equal(bad1.status,404);
 const bad2=await fetch(`${base}/h5/assets/tuanzi-v2/postcards/not-a-real-card.webp`);
 assert.equal(bad2.status,404);
});

test('Main-game room completions accelerate away Tuanzi trips or grant tickets (3/day cap), and guests finishing Tuanzi postcard rooms reward owners with coins & thank-you notes',async t=>{
 const ownerId=randomBytes(32).toString('hex');
 let now=Date.parse('2026-11-28T01:00:00+08:00');
 const dir=mkdtempSync(join(tmpdir(),'tuanzi-v2-link-')),databasePath=join(dir,'mobile.sqlite');
 const service=createMobileService({now:()=>now,randomInt:min=>min,databasePath,diagnosticAccountIds:[ownerId],tapTap:{exchangeCode:async()=>({openid:'diag-tuanzi-owner'})}});
 t.after(()=>{service.close();rmSync(dir,{recursive:true,force:true});});
 const bound=await service.bindTapTap({identity:ownerId,code:'tuanzi-diag-code',nickname:'团子房主'});
 assert.equal(bound.status,200);
 const reqId=()=>randomBytes(16).toString('hex');
 const callAs=(identity,url,body,method,extra={})=>service.handle({identity,url,method:method??(body===undefined?'GET':'POST'),body,artworkSnapshot:true,...extra});
 const okAs=(identity,url,body,method,extra={})=>{const r=callAs(identity,url,body,method,extra);assert.ok([200,201].includes(r.status),JSON.stringify(r).slice(0,300));return r.data;};

 const solveRoom=(actors,roomTicket)=>{
  let current=roomTicket.room,step=0;
  while(current.completedAt===null){
   const g=current.puzzle.groups.find(item=>!item.locked);
   assert.ok(g,'expected unlocked group');
   const actor=actors[step%actors.length];
   const headers={authorization:'Bearer '+actor.token};
   okAs(actor.id,'/api/rooms/'+current.id,{type:'claim',groupId:g.id,requestId:reqId()},'POST',headers);
   current=okAs(actor.id,'/api/rooms/'+current.id,{type:'drop',groupId:g.id,dx:0,dy:0,seq:step+1,requestId:reqId()},'POST',headers);
   step++;
  }
  return current;
 };

 // 1. Owner starts with Tuanzi AWAY (4h trip) and unlocked cn-hangzhou postcard
 const departedAt=now-10*60*1000;
 const origPostcardAt=now+2*3600*1000;
 const origReturnAt=now+4*3600*1000;
 okAs(ownerId,'/api/mobile/tuanzi-v2/sync',{
  state:{
   version:4,
   now,
   status:'away',
   trip:{departedAt,postcardAt:origPostcardAt,returnAt:origReturnAt,cardSent:false,templateId:'cn-hangzhou'},
   postcards:[{uid:'pc-hz',templateId:'cn-hangzhou',developed:true}],
   unlockedMainGallery:['cn-hangzhou'],
   tickets:2,
  },
 });

 // 2. Diagnostic rooms NEVER emit Tuanzi boosts or touch trip returnAt
 const diagTicket=okAs(ownerId,'/api/mobile/diagnostics/room',{requestId:reqId()});
 const diagDone=solveRoom([{id:ownerId,token:diagTicket.token}],diagTicket);
 assert.equal(diagDone.mobileResult,undefined);
 assert.equal(okAs(ownerId,'/api/mobile/tuanzi-v2/state').state.trip.returnAt,origReturnAt);
 assert.deepEqual(okAs(ownerId,'/api/mobile/tuanzi-v2/state').pendingInbox,[]);

 // 3. Owner completes main-game room #1 while Tuanzi is AWAY -> expedites trip by 1h immediately + adds expedite inbox item
 const r1=okAs(ownerId,'/api/rooms',{mode:'random',pieces:48,visibility:'public',requestId:reqId()});
 const done1=solveRoom([{id:ownerId,token:r1.token}],r1);
 assert.equal(done1.mobileResult.tuanziBonus.mode,'expedite');
 assert.equal(done1.mobileResult.tuanziBonus.boostMs,3600000);
 const stAfter1=okAs(ownerId,'/api/mobile/tuanzi-v2/state');
 assert.equal(stAfter1.state.trip.returnAt,origReturnAt-3600000,'returnAt pulled 1 hour earlier');
 assert.equal(stAfter1.state.trip.postcardAt,origPostcardAt-3600000,'postcardAt pulled 1 hour earlier');
 assert.equal(stAfter1.pendingInbox.length,1);
 assert.equal(stAfter1.pendingInbox[0].kind,'trip_boost');
 assert.equal(stAfter1.pendingInbox[0].mode,'expedite');

 // 4. Switch Tuanzi to HOME; completing room #2 and #3 on same Beijing day grants +1 ticket each; room #4 hits daily cap (3/day)
 now+=3*3600*1000;
 okAs(ownerId,'/api/mobile/tuanzi-v2/sync',{
  state:{
   version:4,
   now,
   status:'home',
   trip:null,
   postcards:[{uid:'pc-hz',templateId:'cn-hangzhou',developed:true}],
   unlockedMainGallery:['cn-hangzhou'],
   tickets:2,
  },
 });
 const r2=okAs(ownerId,'/api/rooms',{mode:'random',pieces:48,visibility:'public',requestId:reqId()});
 const done2=solveRoom([{id:ownerId,token:r2.token}],r2);
 assert.equal(done2.mobileResult.tuanziBonus.mode,'ticket');
 assert.equal(done2.mobileResult.tuanziBonus.tickets,1);

 now+=3*3600*1000;
 const r3=okAs(ownerId,'/api/rooms',{mode:'random',pieces:48,visibility:'public',requestId:reqId()});
 const done3=solveRoom([{id:ownerId,token:r3.token}],r3);
 assert.equal(done3.mobileResult.tuanziBonus.mode,'ticket');

 now+=3*3600*1000;
 const r4=okAs(ownerId,'/api/rooms',{mode:'random',pieces:48,visibility:'public',requestId:reqId()});
 const done4=solveRoom([{id:ownerId,token:r4.token}],r4);
 assert.equal(done4.mobileResult.tuanziBonus,undefined,'4th main-game completion on same Beijing day is capped at 3/day');

 // 5. Owner opens a public Tuanzi postcard room (cn-hangzhou, 48p); a GUEST joins & completes it!
 //    -> Owner receives +15 coins directly in main-game wallet + a guest_thanks inbox note (+1 ticket),
 //    -> Guest sees guestThankedOwner=true in their mobileResult AND also earns their own ticket boost!
 const guestId=randomBytes(32).toString('hex');
 const ownerCoinsBefore=okAs(ownerId,'/api/mobile/tuanzi-v2/state').coins;
 const pcRoom=okAs(ownerId,'/api/rooms',{mode:'selected',imageId:'tuanzi-cn-hangzhou',pieces:48,visibility:'public',requestId:reqId()});
 const guestJoin=okAs(guestId,'/api/rooms/'+pcRoom.room.id+'/join',{requestId:reqId()});
 const guestDone=solveRoom([{id:guestId,token:guestJoin.token}],guestJoin);
 assert.equal(guestDone.mobileResult.guestThankedOwner,true);
 assert.equal(guestDone.mobileResult.tuanziBonus.mode,'ticket','guest without Tuanzi save still receives +1 ticket boost');

 const ownerAfterGuest=okAs(ownerId,'/api/mobile/tuanzi-v2/state');
 assert.equal(ownerAfterGuest.coins,ownerCoinsBefore+15,'owner wallet credited +15 coins immediately');
 const guestNote=ownerAfterGuest.pendingInbox.find(item=>item.kind==='guest_thanks');
 assert.ok(guestNote,'owner should receive a visitor thank-you note in Tuanzi inbox');
 assert.equal(guestNote.coins,15);
 assert.equal(guestNote.tickets,1);
 assert.equal(guestNote.cardId,'cn-hangzhou');
 assert.equal(guestNote.pieces,48);

 // 6. Claiming all pending inbox items clears them idempotently
 const allIds=ownerAfterGuest.pendingInbox.map(item=>item.id);
 assert.equal(allIds.length,4,'3 trip_boost + 1 guest_thanks');
 const claimed=okAs(ownerId,'/api/mobile/tuanzi-v2/inbox/claim',{ids:allIds});
 assert.deepEqual(claimed.claimedIds,allIds);
 assert.deepEqual(claimed.pendingInbox,[]);
 // Re-claiming same IDs is an idempotent no-op
 const reclaimed=okAs(ownerId,'/api/mobile/tuanzi-v2/inbox/claim',{ids:allIds});
 assert.deepEqual(reclaimed.claimedIds,[]);
 assert.deepEqual(reclaimed.pendingInbox,[]);

 // 7. Crossing Beijing midnight resets the 3/day main-game boost cap cleanly
 now+=16*3600*1000;
 const rNextDay=okAs(ownerId,'/api/rooms',{mode:'random',pieces:48,visibility:'public',requestId:reqId()});
 const doneNextDay=solveRoom([{id:ownerId,token:rNextDay.token}],rNextDay);
 assert.equal(doneNextDay.mobileResult.tuanziBonus.mode,'ticket');
});

test('tuanzi-v2 native main-game postcard completion: atomic 24p development, gallery unlock, double-reward ticket sync, and 48p bonus',t=>{
 let now=Date.UTC(2026,10,30,10,0,0);
 const service=createMobileService({now:()=>now,adEnabled:true});
 t.after(()=>service.close());
 const playerId=randomBytes(32).toString('hex');
 const call=(url,body)=>service.handle({identity:playerId,method:body===undefined?'GET':'POST',url,body});
 const ok=(url,body)=>{const r=call(url,body);assert.equal(r.status,200,`expected 200 on ${url}: ${JSON.stringify(r.data)}`);return r.data;};
 const reqId=()=>randomBytes(16).toString('hex');

 // Seed initial state with an undeveloped cn-hangzhou postcard
 ok('/api/mobile/tuanzi-v2/sync',{
  state:{
   version:4,
   now,
   status:'home',
   trip:null,
   postcards:[{uid:'pc-starter-hz',templateId:'cn-hangzhou',read:false,developed:false}],
   unlockedMainGallery:['grandma-shop'],
   cleared48Postcards:[],
   tickets:1,
   logs:[],
  },
 });
 const coinsBefore=ok('/api/mobile/tuanzi-v2/state').coins;
 const galleryBefore=ok('/api/mobile/gallery');
 assert.ok(!galleryBefore.tuanziImageIds.includes('tuanzi-cn-hangzhou'),'locked before 24p completion');

 // 1. Complete 24p postcard via native main-game PuzzleBoard endpoint
 const done24=ok('/api/mobile/tuanzi-v2/postcard/complete',{uid:'pc-starter-hz',cardId:'cn-hangzhou',pieces:24});
 assert.equal(done24.newlyDeveloped,true);
 assert.equal(done24.coinsAwarded,30);
 assert.equal(done24.ticketsAwarded,1);
 assert.equal(done24.unlockedGallery,true);
 assert.equal(done24.galleryPhotoId,'tuanzi-cn-hangzhou');
 assert.equal(done24.canDouble,true);
 assert.equal(done24.coins,coinsBefore+30);
 assert.ok(done24.unlockedImageIds.includes('tuanzi-cn-hangzhou'));

 // Cloud state & main-game Gallery immediately reflect development + ticket + unlock
 const stAfter24=ok('/api/mobile/tuanzi-v2/state');
 assert.equal(stAfter24.state.postcards[0].developed,true);
 assert.equal(stAfter24.state.postcards[0].read,true);
 assert.equal(stAfter24.state.tickets,2);
 const galleryAfter=ok('/api/mobile/gallery');
 assert.ok(galleryAfter.tuanziImageIds.includes('tuanzi-cn-hangzhou'),'unlocked immediately in main-game Gallery');

 // 2. Re-completing 24p is strictly idempotent (zero duplicate coins/tickets)
 const replay24=ok('/api/mobile/tuanzi-v2/postcard/complete',{uid:'pc-starter-hz',cardId:'cn-hangzhou',pieces:24});
 assert.equal(replay24.newlyDeveloped,false);
 assert.equal(replay24.coinsAwarded,0);
 assert.equal(replay24.ticketsAwarded,0);
 assert.equal(replay24.coins,coinsBefore+30);

 // 3. Native CompletionPanel double-reward ad credits +30 coins AND +1 ticket atomically
 const dblReq=reqId();
 const chal=ok('/api/mobile/tuanzi-v2/ad/challenge',{placement:'puzzleDouble',requestId:dblReq,cardUid:'pc-starter-hz'});
 const redeemed=ok('/api/mobile/tuanzi-v2/ad/redeem',{
  placement:'puzzleDouble',
  requestId:dblReq,
  rewardToken:chal.rewardToken,
  completed:true,
  baseCoins:30,
  cardUid:'pc-starter-hz',
  applyTicketToState:true,
 });
 assert.equal(redeemed.extraCoins,30);
 assert.equal(redeemed.extraTickets,1);
 assert.equal(redeemed.coins,coinsBefore+60);
 assert.equal(ok('/api/mobile/tuanzi-v2/state').state.tickets,3);

 // Duplicate double-reward for same cardUid is blocked
 const dupChal=call('/api/mobile/tuanzi-v2/ad/challenge',{placement:'puzzleDouble',requestId:reqId(),cardUid:'pc-starter-hz'});
 assert.equal(dupChal.status,409);
 assert.equal(dupChal.data.code,'TUANZI_AD_ALREADY_CLAIMED');

 // 4. Completing 48p challenge awards +50 coins and +1 ticket once, idempotent on replay
 const done48=ok('/api/mobile/tuanzi-v2/postcard/complete',{uid:'pc-starter-hz',cardId:'cn-hangzhou',pieces:48});
 assert.equal(done48.newlyCleared48,true);
 assert.equal(done48.coinsAwarded,50);
 assert.equal(done48.ticketsAwarded,1);
 assert.equal(done48.coins,coinsBefore+110);
 assert.equal(ok('/api/mobile/tuanzi-v2/state').state.tickets,4);

 const replay48=ok('/api/mobile/tuanzi-v2/postcard/complete',{uid:'pc-starter-hz',cardId:'cn-hangzhou',pieces:48});
 assert.equal(replay48.newlyCleared48,false);
 assert.equal(replay48.coinsAwarded,0);
 assert.equal(replay48.ticketsAwarded,0);
});
