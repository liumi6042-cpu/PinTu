import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createMobileService} from '../server/mobile-service.mjs';

const rid=()=>randomBytes(16).toString('hex');
const identity=()=>randomBytes(32).toString('hex');

function createFixture(t,options={}){
 mkdirSync(resolve('work'),{recursive:true});
 const dir=mkdtempSync(resolve('work/mobile-daily-private-'));
 const databasePath=resolve(dir,'mobile.sqlite');
 let now=Date.parse('2026-11-10T04:00:00Z'); // 12:00 Beijing
 const service=createMobileService({databasePath,now:()=>now,randomInt:min=>min,adEnabled:true,shareRewards:false,...options});
 const db=new DatabaseSync(databasePath);
 t.after(()=>{db.close();service.close();rmSync(dir,{recursive:true,force:true});});
 const call=(who,url,body,token,method)=>service.handle({identity:who,url,method:method??(body===undefined?'GET':'POST'),body,authorization:token?'Bearer '+token:undefined});
 const ok=(...args)=>{const res=call(...args);assert.ok([200,201].includes(res.status),JSON.stringify(res));return res.data;};
 const patchProfile=(who,updates)=>{
  ok(who,'/api/mobile/profile');
  const row=db.prepare('SELECT data FROM mobile_profiles WHERE id=?').get(who);
  const data=JSON.parse(row.data);
  Object.assign(data,updates);
  db.prepare('UPDATE mobile_profiles SET data=? WHERE id=?').run(JSON.stringify(data),who);
 };
 return {service,db,call,ok,patchProfile,now:()=>now,setNow:v=>{now=typeof v==='string'?Date.parse(v):v;}};
}

function finishRoom(f,who,ticket){
 const path='/api/rooms/'+ticket.room.id;
 let state=f.ok(who,path,undefined,ticket.token);
 let steps=0;
 while(!state.completedAt){
  const loose=state.puzzle.groups.filter(g=>!g.locked);
  assert.ok(loose.length>0,'expected loose groups before completion');
  const ops=loose.slice(0,25).map(g=>({groupId:g.id,dx:0,dy:0,requestId:rid()}));
  const res=f.call(who,path,{type:'batch',requestId:rid(),ops},ticket.token);
  if(res.status===402&&res.data.code==='ENERGY_EMPTY'){
   const ch=f.ok(who,'/api/mobile/supply/challenge',{kind:'energy',requestId:rid()});
   f.ok(who,'/api/mobile/supply/redeem',{kind:'energy',requestId:rid(),rewardToken:ch.rewardToken,completed:true});
   f.ok(who,'/api/mobile/supply/use',{kind:'energy',requestId:rid()});
   continue;
  }
  assert.equal(res.status,200,JSON.stringify(res));
  state=res.data;
  if(++steps>30)throw Error('room did not finish in expected batches');
 }
 return state;
}

test('private daily room is 108 pieces, requires a creation ticket for new creation, rejoins free with 0 tickets, and preserves starter selection',t=>{
 const f=createFixture(t),zeroTicketPlayer=identity(),stockedPlayer=identity();

 // Case A: 0 creation tickets + starterSelectionAvailable=true -> new room creation requires 1 ticket and preserves starter flag.
 f.patchProfile(zeroTicketPlayer,{supply:{energy:0,create:0},starterSelectionAvailable:true});
 const beforeZero=f.ok(zeroTicketPlayer,'/api/mobile/profile');
 assert.equal(beforeZero.supply.create,0);
 assert.equal(beforeZero.starterSelectionAvailable,true);

 const deniedA=f.call(zeroTicketPlayer,'/api/rooms',{mode:'daily',pieces:48,visibility:'private',requestId:rid()});
 assert.equal(deniedA.status,402);
 assert.equal(deniedA.data.code,'CREATE_TICKET_REQUIRED');
 assert.equal(f.ok(zeroTicketPlayer,'/api/mobile/profile').starterSelectionAvailable,true,'rejected daily room must not consume starter selection');

 // Case B: stocked player with 3 creation tickets -> creating spends 1 ticket; rejoining at 0 tickets still works.
 f.patchProfile(stockedPlayer,{supply:{energy:0,create:3},starterSelectionAvailable:true});
 const resB=f.call(stockedPlayer,'/api/rooms',{mode:'daily',pieces:108,visibility:'private',requestId:rid()});
 assert.equal(resB.status,201);
 assert.equal(resB.data.room.visibility,'private');
 assert.equal(resB.data.room.requestedPieces,108);
 assert.equal(typeof resB.data.inviteCode,'string');
 assert.ok(resB.data.inviteCode.length>=16);

 const daily=f.ok(stockedPlayer,'/api/daily');
 assert.equal(resB.data.room.puzzle.imageId,daily.photo.id);

 const afterB=f.ok(stockedPlayer,'/api/mobile/profile');
 assert.equal(afterB.supply.create,2,'creating a new private daily room spends 1 creation ticket');
 assert.equal(afterB.starterSelectionAvailable,true,'private daily room must not consume starter selection');
 assert.ok(afterB.ownedRooms.some(r=>r.id===resB.data.room.id&&r.visibility==='private'));

 // Re-entering existing private daily room succeeds even after tickets drop to 0.
 f.patchProfile(stockedPlayer,{supply:{energy:0,create:0}});
 const rejoin=f.call(stockedPlayer,'/api/rooms',{mode:'daily',pieces:108,visibility:'private',requestId:rid()});
 assert.equal(rejoin.status,201);
 assert.equal(rejoin.data.room.id,resB.data.room.id);
 assert.equal(f.ok(stockedPlayer,'/api/mobile/profile').supply.create,0);
});

test('private daily room stays out of public lobby, isolates from public daily matching, and enforces invite code',t=>{
 const f=createFixture(t),alice=identity(),bob=identity(),charlie=identity();

 // Alice opens a public daily room first.
 const publicDaily=f.ok(alice,'/api/rooms',{mode:'daily',pieces:108,visibility:'public',requestId:rid()});
 assert.equal(publicDaily.room.visibility,'public');

 // Bob creates a private daily room: must NOT join Alice's public daily room.
 const privateDaily=f.ok(bob,'/api/rooms',{mode:'daily',pieces:108,visibility:'private',requestId:rid()});
 assert.equal(privateDaily.room.visibility,'private');
 assert.notEqual(privateDaily.room.id,publicDaily.room.id);

 // Private daily room never appears in /api/lobby.
 const lobby=f.ok(charlie,'/api/lobby?pieces=108');
 assert.equal(lobby.rooms.some(r=>r.id===publicDaily.room.id),true);
 assert.equal(lobby.rooms.some(r=>r.id===privateDaily.room.id),false);

 // Charlie clicking public daily joins Alice's public room, never Bob's private room.
 const charliePublic=f.ok(charlie,'/api/rooms',{mode:'daily',pieces:108,visibility:'public',requestId:rid()});
 assert.equal(charliePublic.room.id,publicDaily.room.id);

 // Outsider cannot join Bob's private daily room without inviteCode.
 const denied=f.call(charlie,'/api/rooms/'+privateDaily.room.id+'/join',{});
 assert.equal(denied.status,403);
 assert.equal(denied.data.code,'INVITE_REQUIRED');

 // Friend WITH inviteCode can join Bob's private daily room.
 const invited=f.call(charlie,'/api/rooms/'+privateDaily.room.id+'/join',{inviteCode:privateDaily.inviteCode});
 assert.equal(invited.status,200);
 assert.equal(invited.data.room.id,privateDaily.room.id);
});

test('re-entering private daily room today rejoins same room even at 5/5 cap, and rotates after turnover or removal',t=>{
 const f=createFixture(t),player=identity();

 // Create today's private daily room.
 const first=f.ok(player,'/api/rooms',{mode:'daily',pieces:108,visibility:'private',requestId:rid()});
 // Re-clicking immediately returns the same room without duplicating ownedRooms.
 const second=f.ok(player,'/api/rooms',{mode:'daily',pieces:108,visibility:'private',requestId:rid()});
 assert.equal(second.room.id,first.room.id);
 assert.equal(second.inviteCode,first.inviteCode);
 assert.equal(f.ok(player,'/api/mobile/profile').ownedRooms.length,1);

 // Fill remaining 4/5 slots with ordinary public rooms so player is at 5/5 unfinished rooms.
 for(let i=0;i<4;i++){
  if(f.ok(player,'/api/mobile/profile').supply.create<1)f.patchProfile(player,{supply:{energy:0,create:3}});
  f.ok(player,'/api/rooms',{mode:'random',pieces:48,visibility:'public',requestId:rid()});
 }
 assert.equal(f.ok(player,'/api/mobile/profile').ownedRooms.filter(r=>!r.completed).length,5);

 // Rejoining today's private daily room STILL works even at 5/5 cap.
 const rejoinedAtCap=f.ok(player,'/api/rooms',{mode:'daily',pieces:108,visibility:'private',requestId:rid()});
 assert.equal(rejoinedAtCap.room.id,first.room.id);

 // Removing today's private daily room from owned list frees a slot and lets the next click create a fresh room.
 assert.equal(f.call(player,'/api/rooms/'+first.room.id,undefined,undefined,'DELETE').status,200);
 const freshAfterDelete=f.ok(player,'/api/rooms',{mode:'daily',pieces:108,visibility:'private',requestId:rid()});
 assert.notEqual(freshAfterDelete.room.id,first.room.id);
 assert.equal(freshAfterDelete.room.visibility,'private');

 // A different player at 5/5 unfinished rooms WITHOUT today's private daily room hits ROOM_LIMIT.
 const fullPlayer=identity();
 for(let i=0;i<5;i++){
  if(f.ok(fullPlayer,'/api/mobile/profile').supply.create<1)f.patchProfile(fullPlayer,{supply:{energy:0,create:3}});
  f.ok(fullPlayer,'/api/rooms',{mode:'random',pieces:48,visibility:'public',requestId:rid()});
 }
 const blocked=f.call(fullPlayer,'/api/rooms',{mode:'daily',pieces:108,visibility:'private',requestId:rid()});
 assert.equal(blocked.status,409);
 assert.equal(blocked.data.code,'ROOM_LIMIT');

 // Next daily turnover (after 20:00 Beijing) creates a brand-new private daily room rather than rejoining yesterday's.
 assert.equal(f.call(player,'/api/rooms/'+freshAfterDelete.room.id,undefined,undefined,'DELETE').status,200);
 f.patchProfile(player,{supply:{energy:0,create:3}});
 f.setNow('2026-11-10T12:05:00Z'); // 20:05 Beijing -> next daily day (2026-11-11)
 const nextDay=f.ok(player,'/api/rooms',{mode:'daily',pieces:108,visibility:'private',requestId:rid()});
 assert.notEqual(nextDay.room.id,freshAfterDelete.room.id);
 assert.equal(nextDay.room.visibility,'private');
});

test('private daily room grants normal streak, dailyFinishedCount, energy deduction, coins, XP and collection progress',t=>{
 const f=createFixture(t),player=identity(),observer=identity();

 // Set player past newcomer protection and level 10 so single merges don't trigger level-up energy refill.
 f.patchProfile(player,{level:10,xp:0,totalXp:500,energy:80,energyAt:f.now(),firstRoomCompleted:true,supply:{energy:2,create:3}});

 const beforeLobby=f.ok(observer,'/api/lobby');
 assert.equal(beforeLobby.dailyFinished,0);
 const beforeProfile=f.ok(player,'/api/mobile/profile');
 const beforeCoins=beforeProfile.collection.coins;
 const beforeXp=beforeProfile.totalXp;

 const ticket=f.ok(player,'/api/rooms',{mode:'daily',pieces:108,visibility:'private',requestId:rid()});
 const path='/api/rooms/'+ticket.room.id;
 const snap=f.ok(player,path,undefined,ticket.token);
 const firstLoose=snap.puzzle.groups.find(g=>!g.locked);
 f.ok(player,path,{type:'claim',groupId:firstLoose.id},ticket.token);
 f.ok(player,path,{type:'drop',groupId:firstLoose.id,dx:0,dy:0,seq:1,requestId:rid()},ticket.token);

 // After a single valid merge: energy deducted, XP gained, daily streak incremented.
 const midProfile=f.ok(player,'/api/mobile/profile');
 assert.ok(midProfile.energy<beforeProfile.energy,'private daily merge deducts energy normally');
 assert.ok(midProfile.totalXp>beforeXp,'private daily merge awards XP normally');
 const retention=f.ok(player,'/api/mobile/retention');
 assert.equal(retention.dailyStreak.todayDone,true);
 assert.equal(retention.dailyStreak.count,1);

 // Finish the entire private daily room and verify settlement, rewards, collection and dailyFinishedCount.
 const completed=finishRoom(f,player,ticket);
 assert.ok(completed.completedAt);
 assert.ok(completed.mobileResult);
 assert.notEqual(completed.mobileResult.customEntertainment,true);
 assert.ok(completed.mobileResult.coins>0,'private daily completion grants coins');
 assert.ok(completed.mobileResult.xp>0,'private daily completion grants XP');

 const afterProfile=f.ok(player,'/api/mobile/profile');
 assert.ok(afterProfile.collection.coins>beforeCoins);
 assert.equal(f.ok(observer,'/api/lobby').dailyFinished,1,'private daily completion counts in dailyFinishedCount');

 // Once completed, clicking private daily again starts a new room rather than rejoining the finished one.
 const replayNew=f.ok(player,'/api/rooms',{mode:'daily',pieces:108,visibility:'private',requestId:rid()});
 assert.notEqual(replayNew.room.id,ticket.room.id);
});
