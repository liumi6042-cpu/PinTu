import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {createMobileService} from '../server/mobile-service.mjs';
import {GALLERY_VISIBLE_PHOTOS} from '../outputs/mobile/engine.mjs';

// 治愈时光: 2 completed rewarded ads unlock one picture permanently; capped at 4 unlock ads / 2 unlocks per Beijing day.
const rid=()=>randomBytes(16).toString('hex'),DAY=86400000;
const ids=GALLERY_VISIBLE_PHOTOS.slice(0,6).map(photo=>photo.id),[free,ad1,ad2,ad3,ad4,ad5]=ids;
const album=(id,imageIds,extra={})=>({id,title:id,description:'',imageIds,coverImageId:imageIds[0],showOnPc:true,showOnMobile:true,purchasable:false,price:0,decorationId:null,milestones:[],...extra});
const albums={schema:'jigsaw-albums/v1',albums:[album('free',[free]),album('healing-time',[ad1,ad2,ad3,ad4,ad5],{showOnPc:false,purchasable:true,price:1,milestones:[{id:'milestone-3',target:3,coins:30,decorationId:null}]})]};
function fixture(options={}){
 let clock=Date.parse('2030-06-01T10:00:00+08:00');
 const root=resolve('work');mkdirSync(root,{recursive:true});const dir=mkdtempSync(resolve(root,'ad-unlock-')),databasePath=resolve(dir,'mobile.sqlite');
 const service=createMobileService({databasePath,now:()=>clock,adEnabled:true,albumContent:{read:()=>albums},...options}),db=new DatabaseSync(databasePath),identity='a'.repeat(64);
 const call=(url,body,who=identity)=>service.handle({identity:who,url,method:body===undefined?'GET':'POST',body});
 call('/api/mobile/profile');
 const profile=JSON.parse(db.prepare('SELECT data FROM mobile_profiles WHERE id=?').get(identity).data);
 profile.starterSelectionAvailable=false;profile.supply.create=3;db.prepare('UPDATE mobile_profiles SET data=? WHERE id=?').run(JSON.stringify(profile),identity);
 const create=imageId=>call('/api/rooms',{mode:'selected',pieces:48,visibility:'public',imageId,requestId:rid()});
 const unlock=imageId=>{const requestId=rid(),challenge=call('/api/mobile/collection/unlock/challenge',{imageId,requestId});assert.equal(challenge.status,200,JSON.stringify(challenge.data));
  return {requestId,rewardToken:challenge.data.rewardToken,redeem:(extra={})=>call('/api/mobile/collection/unlock/redeem',{imageId,requestId,rewardToken:challenge.data.rewardToken,completed:true,...extra})};};
 return {call,create,unlock,db,identity,advanceDays(days){clock+=days*DAY;},close(){db.close();service.close();assert.ok(dir.startsWith(root+sep));rmSync(dir,{recursive:true,force:true});}};
}

test('ad album is locked, exposes 4-ad / 2-picture daily quota metadata, and refuses coin purchase',()=>{
 const f=fixture();try{
  const gallery=f.call('/api/mobile/gallery').data;assert.deepEqual(gallery.freeImageIds,[free]);assert.deepEqual(gallery.packedImageIds.sort(),[ad1,ad2,ad3,ad4,ad5].sort());
  const pack=f.call('/api/mobile/collection').data.packs.find(item=>item.id==='healing-time');
  assert.equal(pack.unlock,'ad');assert.equal(pack.owned,false);assert.equal(pack.unlocked,0);
  assert.equal(pack.adRequired,2);assert.equal(pack.dailyLimit,4);assert.equal(pack.dailyUsed,0);assert.equal(pack.dailyUnlockLimit,2);
  assert.ok(pack.images.every(image=>image.owned===false&&image.adProgress===0&&image.adRequired===2));
  assert.equal(f.call('/api/mobile/collection').data.albums.find(item=>item.id==='healing-time').unlock,'ad');
  f.db.prepare('INSERT INTO mobile_collection_wallets VALUES(?,10000,0,NULL)').run(f.identity);
  const bought=f.call('/api/mobile/collection/buy',{packId:'healing-time',requestId:rid()});assert.equal(bought.status,409);assert.equal(bought.data.code,'AD_UNLOCK_ONLY');
  assert.equal(f.call('/api/mobile/profile').data.collection.coins,10000);
  const locked=f.create(ad1);assert.equal(locked.status,403);assert.equal(locked.data.code,'PACK_LOCKED');assert.match(locked.data.error,/每日限 2 张/);
 }finally{f.close();}
});

test('four completed ads unlock up to two pictures per Beijing day; replay is idempotent and resets next day',()=>{
 const f=fixture();try{
  // Watch 1/2 on ad1: records progress without unlocking ownership yet.
  const first=f.unlock(ad1),step1=first.redeem();assert.equal(step1.status,200,JSON.stringify(step1.data));
  assert.deepEqual(step1.data.unlocked,{imageId:ad1,alreadyOwned:false,unlocked:false,progress:1,required:2,dailyUsed:1,dailyLimit:4,dailyUnlocked:0,dailyUnlockLimit:2});
  assert.equal(step1.data.packs.find(item=>item.id==='healing-time').unlocked,0);
  assert.equal(step1.data.packs.find(item=>item.id==='healing-time').images[0].adProgress,1);
  assert.equal(f.create(ad1).data.code,'PACK_LOCKED','1/2 progress does not unlock yet');
  // Replaying Watch 1 does not double-count progress.
  assert.equal(first.redeem().status,200);
  assert.equal(f.call('/api/mobile/collection').data.packs.find(item=>item.id==='healing-time').dailyUsed,1);
  // Watch 2/2 on ad1: unlocks ad1 permanently while keeping room for a 2nd picture today (2/4 ads, 1/2 unlocks).
  const second=f.unlock(ad1),step2=second.redeem();assert.equal(step2.status,200,JSON.stringify(step2.data));
  assert.deepEqual(step2.data.unlocked,{imageId:ad1,alreadyOwned:false,unlocked:true,progress:2,required:2,dailyUsed:2,dailyLimit:4,dailyUnlocked:1,dailyUnlockLimit:2});
  const pack1=step2.data.packs.find(item=>item.id==='healing-time');assert.equal(pack1.unlocked,1);assert.equal(pack1.owned,false);assert.equal(pack1.dailyUsed,2);
  assert.deepEqual(pack1.images.map(image=>image.owned),[true,false,false,false,false]);
  assert.equal(second.redeem().status,200,'same request replays');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM mobile_collection_owned WHERE owner=? AND kind='image'").get(f.identity).n,1);
  assert.equal(f.create(ad1).status,201);
  assert.equal(f.create(ad2).data.code,'PACK_LOCKED');
  // Already unlocked picture returns IMAGE_UNLOCKED; a 2nd picture (ad2) can still be unlocked today.
  assert.equal(f.call('/api/mobile/collection/unlock/challenge',{imageId:ad1,requestId:rid()}).data.code,'IMAGE_UNLOCKED');
  assert.equal(f.unlock(ad2).redeem().data.unlocked.unlocked,false);
  const step4=f.unlock(ad2).redeem();assert.equal(step4.status,200);
  assert.deepEqual(step4.data.unlocked,{imageId:ad2,alreadyOwned:false,unlocked:true,progress:2,required:2,dailyUsed:4,dailyLimit:4,dailyUnlocked:2,dailyUnlockLimit:2});
  assert.equal(f.create(ad2).status,201);
  // A 3rd picture on the same Beijing day hits daily limit.
  const capped=f.call('/api/mobile/collection/unlock/challenge',{imageId:ad3,requestId:rid()});assert.equal(capped.status,409);assert.equal(capped.data.code,'AD_UNLOCK_DAILY_LIMIT');
  // Next Beijing days reset daily quota so ad3+ad4 unlock on day 2 and ad5 completes the pack on day 3.
  f.advanceDays(1);
  for(const id of [ad3,ad4]){
   assert.equal(f.unlock(id).redeem().data.unlocked.unlocked,false);
   assert.equal(f.unlock(id).redeem().data.unlocked.unlocked,true);
  }
  assert.equal(f.call('/api/mobile/collection/unlock/challenge',{imageId:ad5,requestId:rid()}).data.code,'AD_UNLOCK_DAILY_LIMIT');
  f.advanceDays(1);
  assert.equal(f.unlock(ad5).redeem().data.unlocked.unlocked,false);
  assert.equal(f.unlock(ad5).redeem().data.unlocked.unlocked,true);
  assert.equal(f.call('/api/mobile/collection').data.packs.find(item=>item.id==='healing-time').owned,true);
 }finally{f.close();}
});

test('splitting four ads across four pictures still enforces max two picture unlocks per day',()=>{
 const f=fixture();try{
  // Day 1: 1 ad each on ad1, ad2, ad3, ad4 -> daily watches 4/4, unlocks 0/2.
  for(const id of [ad1,ad2,ad3,ad4])assert.equal(f.unlock(id).redeem().data.unlocked.progress,1);
  assert.equal(f.call('/api/mobile/collection/unlock/challenge',{imageId:ad5,requestId:rid()}).data.code,'AD_UNLOCK_DAILY_LIMIT');
  // Day 2: 1st & 2nd ads finish ad1 & ad2 (unlocked! dailyUnlocked=2/2); 3rd ad cannot also unlock ad3 today,
  // but may start ad5 (0/2 -> 1/2) without exceeding 2 unlocks/day.
  f.advanceDays(1);
  assert.equal(f.unlock(ad1).redeem().data.unlocked.unlocked,true);
  assert.equal(f.unlock(ad2).redeem().data.unlocked.unlocked,true);
  const thirdUnlock=f.call('/api/mobile/collection/unlock/challenge',{imageId:ad3,requestId:rid()});
  assert.equal(thirdUnlock.status,409);assert.equal(thirdUnlock.data.code,'AD_UNLOCK_DAILY_LIMIT');
  const startFifth=f.unlock(ad5).redeem();assert.equal(startFifth.status,200);assert.equal(startFifth.data.unlocked.progress,1);assert.equal(startFifth.data.unlocked.unlocked,false);
 }finally{f.close();}
});

test('redeem needs the matching completed challenge, failed/uncancelled challenges never consume daily cap, and redeem still enforces daily limit',()=>{
 const f=fixture();try{
  const u=f.unlock(ad1);
  assert.equal(u.redeem({completed:false}).data.code,'AD_EXPIRED');
  const other=f.call('/api/mobile/collection/unlock/redeem',{imageId:ad2,requestId:u.requestId,rewardToken:u.rewardToken,completed:true});assert.equal(other.status,403);assert.equal(other.data.code,'AD_REQUIRED');
  const stranger=f.call('/api/mobile/collection/unlock/redeem',{imageId:ad1,requestId:u.requestId,rewardToken:u.rewardToken,completed:true},'b'.repeat(64));assert.equal(stranger.status,403);
  const v=f.unlock(ad3);
  // Multiple unredeemed/uncancelled challenges (e.g. failed ads whose /cancel dropped or raced) must NOT trip AD_UNLOCK_DAILY_LIMIT.
  const w1=f.unlock(ad1),w2=f.unlock(ad2),w3=f.unlock(ad2),wOver=f.unlock(ad4);
  assert.equal(f.call('/api/mobile/collection/unlock/cancel',{imageId:ad3,requestId:v.requestId,rewardToken:v.rewardToken}).status,200);
  assert.equal(v.redeem().data.code,'AD_EXPIRED','cancelled chance cannot be redeemed');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM mobile_collection_owned WHERE kind='image'").get().n,0);
  // Even with multiple open challenges, actual redemptions remain strictly capped at 4 watches / 2 unlocks per Beijing day.
  assert.equal(u.redeem().status,200);
  assert.equal(w1.redeem().status,200);
  assert.equal(w2.redeem().status,200);
  assert.equal(w3.redeem().status,200);
  const over=wOver.redeem();
  assert.equal(over.status,409);
  assert.equal(over.data.code,'AD_UNLOCK_DAILY_LIMIT');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM mobile_collection_owned WHERE kind='image'").get().n,2);
 }finally{f.close();}
});

test('free pictures, missing ads and the web runtime cannot use the ad unlock',()=>{
 const f=fixture();try{
  const bad=f.call('/api/mobile/collection/unlock/challenge',{imageId:free,requestId:rid()});assert.equal(bad.status,400);assert.equal(bad.data.code,'INVALID_AD_IMAGE');
 }finally{f.close();}
 const g=fixture({adEnabled:false});try{
  const off=g.call('/api/mobile/collection/unlock/challenge',{imageId:ad1,requestId:rid()});assert.equal(off.status,503);assert.equal(off.data.code,'ADS_UNAVAILABLE');
 }finally{g.close();}
});

test('four-seasons-table, curiosity-cabinet and mint-pastoral use the same per-picture ad unlock rule',()=>{
 for(const albumId of ['four-seasons-table','curiosity-cabinet','mint-pastoral']){
  const customAlbums={schema:'jigsaw-albums/v1',albums:[album('free',[free]),album(albumId,[ad1,ad2,ad3],{showOnPc:false,purchasable:true,price:1,milestones:[{id:'milestone-3',target:3,coins:30,decorationId:null}]})]};
  const f=fixture({albumContent:{read:()=>customAlbums}});try{
   const pack=f.call('/api/mobile/collection').data.packs.find(item=>item.id===albumId);
   assert.equal(pack.unlock,'ad');assert.equal(pack.owned,false);assert.equal(pack.unlocked,0);assert.equal(pack.adRequired,2);assert.equal(pack.dailyLimit,4);assert.equal(pack.dailyUnlockLimit,2);
   assert.equal(f.call('/api/mobile/collection/buy',{packId:albumId,requestId:rid()}).data.code,'AD_UNLOCK_ONLY');
   const first=f.unlock(ad1).redeem();assert.equal(first.status,200);assert.equal(first.data.unlocked.progress,1);assert.equal(first.data.unlocked.unlocked,false);
   assert.equal(f.create(ad1).data.code,'PACK_LOCKED');
   const second=f.unlock(ad1).redeem();assert.equal(second.status,200);assert.equal(second.data.unlocked.progress,2);assert.equal(second.data.unlocked.unlocked,true);
   assert.equal(f.create(ad1).status,201);
   assert.equal(f.create(ad2).data.code,'PACK_LOCKED');
   assert.equal(f.unlock(ad2).redeem().data.unlocked.unlocked,false);
   assert.equal(f.unlock(ad2).redeem().data.unlocked.unlocked,true);
   assert.equal(f.create(ad2).status,201);
   assert.equal(f.call('/api/mobile/collection/unlock/challenge',{imageId:ad3,requestId:rid()}).data.code,'AD_UNLOCK_DAILY_LIMIT');
  }finally{f.close();}
 }
});
