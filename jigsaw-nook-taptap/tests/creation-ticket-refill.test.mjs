import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {createMobileService} from '../server/mobile-service.mjs';
const rid=()=>randomBytes(16).toString('hex'),owner='a'.repeat(64),other='b'.repeat(64);

test('completed creation ad refills each partial inventory, and replay cannot refill after spending',()=>{
 for(const initial of [0,1,2]){
  mkdirSync('work',{recursive:true});const folder=mkdtempSync(resolve('work/ticket-refill-')),databasePath=resolve(folder,'synthetic.sqlite');
  const service=createMobileService({shareRewards:false,databasePath,adEnabled:true,now:()=>1800000000000}),db=new DatabaseSync(databasePath);
  const call=(who,url,body)=>service.handle({identity:who,url,method:body?'POST':'GET',body});
  try{
   call(owner,'/api/mobile/profile');const p=JSON.parse(db.prepare('SELECT data FROM mobile_profiles WHERE id=?').get(owner).data);
   p.supply={energy:1,create:initial};p.firstRoomCompleted=true;p.starterSelectionAvailable=false;
   db.prepare('UPDATE mobile_profiles SET data=? WHERE id=?').run(JSON.stringify(p),owner);
   call(other,'/api/mobile/profile');const otherProfile=JSON.parse(db.prepare('SELECT data FROM mobile_profiles WHERE id=?').get(other).data);otherProfile.supply.create=0;
   db.prepare('UPDATE mobile_profiles SET data=? WHERE id=?').run(JSON.stringify(otherProfile),other);
   const input={kind:'create',requestId:rid()},challenge=call(owner,'/api/mobile/supply/challenge',input);
   assert.equal(challenge.status,200);const redeem={...input,rewardToken:challenge.data.rewardToken,completed:true};
   assert.equal(call(other,'/api/mobile/supply/redeem',redeem).status,403);
   const result=call(owner,'/api/mobile/supply/redeem',redeem);assert.equal(result.status,200);assert.deepEqual(result.data.supply,{energy:1,create:3});
   assert.equal(call(owner,'/api/mobile/supply/challenge',{kind:'create',requestId:rid()}).data.code,'SUPPLY_FULL');
   const room=call(owner,'/api/rooms',{mode:'random',pieces:48,visibility:'private',requestId:rid()});assert.equal(room.status,201);
   assert.equal(call(owner,'/api/mobile/profile').data.supply.create,2);
   assert.equal(call(owner,'/api/mobile/supply/redeem',redeem).status,200);
   assert.equal(call(owner,'/api/mobile/profile').data.supply.create,2,'old completion receipt must not top up again');
  }finally{db.close();service.close();rmSync(folder,{recursive:true,force:true});}
 }
});

test('closed or incomplete ads never refill tickets; energy pack reward stays at one',()=>{
 const service=createMobileService({shareRewards:false,databasePath:':memory:',adEnabled:true,now:()=>1800000000000});
 const call=(url,body)=>service.handle({identity:owner,url,method:body?'POST':'GET',body});
 try{
  assert.equal(call('/api/rooms',{mode:'random',pieces:48,visibility:'private',requestId:rid()}).status,201);
  const before=call('/api/mobile/profile').data.supply.create,input={kind:'create',requestId:rid()},c=call('/api/mobile/supply/challenge',input).data;
  const redeem={...input,rewardToken:c.rewardToken};assert.equal(call('/api/mobile/supply/redeem',{...redeem,completed:false}).status,403);
  call('/api/mobile/supply/cancel',redeem);assert.equal(call('/api/mobile/supply/redeem',{...redeem,completed:true}).data.code,'AD_EXPIRED');
  assert.equal(call('/api/mobile/profile').data.supply.create,before);
  const energy={kind:'energy',requestId:rid()},token=call('/api/mobile/supply/challenge',energy).data.rewardToken;
  assert.equal(call('/api/mobile/supply/redeem',{...energy,rewardToken:token,completed:true}).data.supply.energy,1);
 }finally{service.close();}
});

test('fresh profiles start with three tickets; saved inventories survive reads and service restarts',()=>{
 mkdirSync('work',{recursive:true});const folder=mkdtempSync(resolve('work/newcomer-tickets-')),databasePath=resolve(folder,'synthetic.sqlite');
 let service=createMobileService({databasePath,now:()=>1800000000000});const db=new DatabaseSync(databasePath);
 const profile=identity=>service.handle({identity,url:'/api/mobile/profile',method:'GET'}).data;
 try{
  assert.equal(profile(owner).supply.create,3);assert.equal(profile(owner).supply.create,3);
  for(const [index,stock]of [0,1,2,3].entries()){
   const identity=String(index+1).repeat(64);profile(identity);
   const saved=JSON.parse(db.prepare('SELECT data FROM mobile_profiles WHERE id=?').get(identity).data);saved.supply.create=stock;
   db.prepare('UPDATE mobile_profiles SET data=? WHERE id=?').run(JSON.stringify(saved),identity);
  }
  service.close();service=createMobileService({databasePath,now:()=>1800000000000});
  for(const [index,stock]of [0,1,2,3].entries())assert.equal(profile(String(index+1).repeat(64)).supply.create,stock,'existing stock is never topped up');
  assert.equal(profile(owner).supply.create,3);assert.equal(profile(other).supply.create,3,'new profiles after restart receive three tickets');
 }finally{db.close();service.close();rmSync(folder,{recursive:true,force:true});}
});

test('all mobile room creations require a creation ticket except story levels and joins; newcomers keep 3 tickets',async()=>{
 const {GALLERY_VISIBLE_PHOTOS}=await import('../outputs/mobile/engine.mjs');
 const [free1,free2,owned1,ad1,...storyPhotos]=GALLERY_VISIBLE_PHOTOS.slice(0,10).map(photo=>photo.id);
 const storyIds=storyPhotos.slice(0,6);
 const albums={schema:'jigsaw-albums/v1',albums:[
  {id:'free-animals',title:'免费图集',description:'',imageIds:[free1,free2],coverImageId:free1,showOnPc:true,showOnMobile:true,purchasable:false,price:0,decorationId:null,milestones:[]},
  {id:'paid-pack',title:'金币图包',description:'',imageIds:[owned1],coverImageId:owned1,showOnPc:true,showOnMobile:true,purchasable:true,price:120,decorationId:null,milestones:[]},
  {id:'healing-time',title:'治愈时光',description:'',imageIds:[ad1],coverImageId:ad1,showOnPc:false,showOnMobile:true,purchasable:true,price:1,decorationId:null,milestones:[]},
  {id:'shiguang-ch1',title:'第一章',description:'',imageIds:storyIds,coverImageId:storyIds[0],showOnPc:false,showOnMobile:false,purchasable:false,price:0,decorationId:null,milestones:[]},
 ]};
 const levels={schema:'jigsaw-levels/v1',firstClearEnergy:30,chapters:[{id:'ch1',title:'第一章',albumId:'shiguang-ch1',pieces:[12,16,20,24,30,35]}]};
 mkdirSync('work',{recursive:true});const folder=mkdtempSync(resolve('work/all-rooms-tickets-')),databasePath=resolve(folder,'synthetic.sqlite');
 const now=1800000000000;
 const service=createMobileService({databasePath,adEnabled:true,now:()=>now,randomInt:min=>min,albumContent:{read:()=>albums},levels});
 const db=new DatabaseSync(databasePath);
 const call=(identity,url,body)=>service.handle({identity,url,method:body===undefined?'GET':'POST',body});
 const set=(identity,updates)=>{const row=db.prepare('SELECT data FROM mobile_profiles WHERE id=?').get(identity),p=JSON.parse(row.data);Object.assign(p,updates);db.prepare('UPDATE mobile_profiles SET data=? WHERE id=?').run(JSON.stringify(p),identity);};
 const stock=identity=>call(identity,'/api/mobile/profile').data.supply.create;
 try{
  const player=owner,joiner=other;
  assert.equal(stock(player),3,'new users still start with 3 creation tickets');
  db.prepare('INSERT INTO mobile_collection_owned VALUES(?,?,?,?)').run(player,'pack','paid-pack',now);
  db.prepare('INSERT INTO mobile_collection_owned VALUES(?,?,?,?)').run(player,'image',ad1,now);

  // 1. Free-zone selected public, owned pack public, and ad-unlocked public all spend 1 ticket each (3 -> 0).
  const freePublic=call(player,'/api/rooms',{mode:'selected',imageId:free1,pieces:48,visibility:'public',requestId:rid()});
  assert.equal(freePublic.status,201);assert.equal(stock(player),2,'free-zone public creation spends 1 ticket');
  const ownedPublic=call(player,'/api/rooms',{mode:'selected',imageId:owned1,pieces:48,visibility:'public',requestId:rid()});
  assert.equal(ownedPublic.status,201);assert.equal(stock(player),1,'owned-pack public creation spends 1 ticket');
  const adPublic=call(player,'/api/rooms',{mode:'selected',imageId:ad1,pieces:48,visibility:'public',requestId:rid()});
  assert.equal(adPublic.status,201);assert.equal(stock(player),0,'ad-unlocked public creation spends 1 ticket');

  // Clear active rooms from player's 5-room list so ROOM_LIMIT never masks CREATE_TICKET_REQUIRED.
  for(const roomId of [freePublic.data.room.id,ownedPublic.data.room.id,adPublic.data.room.id]){
   assert.equal(call(player,'/api/my-rooms',{action:'remove',roomId}).status,200);
  }

  // 2. With 0 tickets (even with legacy starterSelectionAvailable=true), all non-level creates reject 402.
  set(player,{starterSelectionAvailable:true});
  for(const body of [
   {mode:'selected',imageId:free1,pieces:48,visibility:'public'},
   {mode:'selected',imageId:free1,pieces:48,visibility:'private'},
   {mode:'selected',imageId:owned1,pieces:48,visibility:'public'},
   {mode:'selected',imageId:ad1,pieces:48,visibility:'public'},
   {mode:'random',pieces:48,visibility:'public'},
   {mode:'random',pieces:48,visibility:'private'},
   {mode:'daily',pieces:108,visibility:'public'},
   {mode:'daily',pieces:108,visibility:'private'},
  ]){
   const denied=call(player,'/api/rooms',{...body,requestId:rid()});
   assert.equal(denied.status,402,JSON.stringify({body,denied}));
   assert.equal(denied.data.code,'CREATE_TICKET_REQUIRED');
   assert.equal(denied.data.profile?.supply?.create,0);
  }
  assert.equal(call(player,'/api/mobile/profile').data.starterSelectionAvailable,true);

  // 3. Random public spends 1 ticket when stocked and returns updated profile immediately.
  set(player,{supply:{energy:0,create:1}});
  const randomReq={mode:'random',pieces:48,visibility:'public',requestId:rid()};
  const randomPublic=call(player,'/api/rooms',randomReq);
  assert.equal(randomPublic.status,201);assert.equal(stock(player),0);
  assert.equal(randomPublic.data.profile?.supply?.create,0,'create-room reply must carry updated ticket stock');
  const randomReplay=call(player,'/api/rooms',randomReq);
  assert.equal(randomReplay.status,201);
  assert.equal(randomReplay.data.profile?.supply?.create,0,'replayed create-room reply must keep updated ticket stock');

  // 4. Exceptions: story levels, joining existing public rooms, and joining existing public daily work at 0 tickets.
  const story=call(player,'/api/rooms',{mode:'level',levelId:'ch1-1',requestId:rid()});
  assert.equal(story.status,201,JSON.stringify(story.data));assert.equal(stock(player),0);

  // Joiner creates today's public daily table (spending 1 of joiner's 3 newcomer tickets), then player joins it free at 0 tickets.
  assert.equal(stock(joiner),3);
  const createdDaily=call(joiner,'/api/rooms',{mode:'daily',pieces:108,visibility:'public',requestId:rid()});
  assert.equal(createdDaily.status,201);assert.equal(stock(joiner),2);
  assert.equal(createdDaily.data.profile?.supply?.create,2);
  const joinedDaily=call(player,'/api/rooms',{mode:'daily',pieces:108,visibility:'public',requestId:rid()});
  assert.equal(joinedDaily.status,201);assert.equal(joinedDaily.data.room.id,createdDaily.data.room.id);assert.equal(stock(player),0);
  assert.equal(joinedDaily.data.profile?.supply?.create,0);
  const joinedDirect=call(player,'/api/rooms/'+randomPublic.data.room.id+'/join',{});
  assert.equal(joinedDirect.status,200);
  assert.equal(joinedDirect.data.profile?.supply?.create,0);
  assert.equal(stock(player),0);
 }finally{db.close();service.close();rmSync(folder,{recursive:true,force:true});}
});
