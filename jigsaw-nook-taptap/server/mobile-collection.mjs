import catalog from '../lib/mobile-collection-catalog.json' with {type:'json'};
import {DEFAULT_GAME_SETTINGS} from './game-settings.mjs';
import {isRetiredDecoration,availableDecorationId} from '../lib/decoration-policy.mjs';

export const MOBILE_COLLECTION_CATALOG=catalog;
// Gift-only rewards stay out of game settings, whose decoration list must match the code.
const REWARD_DECORATIONS=Object.freeze((catalog.rewardDecorations??[]).map(item=>Object.freeze({...item})));
const reject=(status,code,message)=>{throw Object.assign(new Error(message),{status,code});};
/** Albums whose pictures unlock one by one after rewarded ads (2026-11-05 「治愈时光」). The content admin stores
 * them as purchasable with price 1 so every server treats the pictures as locked; coins never buy them. */
export const AD_UNLOCK_ALBUM_IDS=Object.freeze(new Set(['healing-time','four-seasons-table','curiosity-cabinet','mint-pastoral']));
export const AD_UNLOCK_ADS_PER_IMAGE=2;
export const AD_UNLOCK_DAILY_WATCH_LIMIT=4;
export const AD_UNLOCK_DAILY_UNLOCK_LIMIT=2;
const adAlbum=album=>AD_UNLOCK_ALBUM_IDS.has(album?.id);
const beijingDay=now=>new Date(now+8*3600000).toISOString().slice(0,10);

/** Operator grant for gift-only rewards, also used by scripts/grant-decoration.mjs
 * on the live database. Idempotent; true only when newly granted. */
export function grantRewardDecoration(db,owner,decorationId,now){
 if(typeof owner!=='string'||!owner)throw new TypeError('Invalid decoration owner');
 if(!REWARD_DECORATIONS.some(item=>item.id===decorationId))reject(400,'INVALID_DECORATION','装饰不存在');
 return db.prepare('INSERT OR IGNORE INTO mobile_collection_owned VALUES(?,?,?,?)').run(owner,'decoration',decorationId,now).changes>0;
}

/** All mutations share the service's synchronous SQLite IMMEDIATE transaction
 * with puzzle actions and request receipts. The client never selects an owner. */
export function createMobileCollection({db,photos,dailyContent=null,readSettings=()=>DEFAULT_GAME_SETTINGS,readAlbums=()=>null,albumTarget='mobile-shared'}){
 const photoById=new Map(photos.map(photo=>[photo.id,photo]));
 const packById=new Map(catalog.packs.map(pack=>[pack.id,pack]));
 const decorationById=()=>new Map([...readSettings().decorations,...REWARD_DECORATIONS].map(decoration=>[decoration.id,decoration]));
 const packsByImage=new Map();
 for(const pack of catalog.packs)for(const imageId of pack.imageIds){
  if(!photoById.has(imageId))throw new Error('Collection artwork unavailable: '+imageId);
  packsByImage.set(imageId,[...(packsByImage.get(imageId)??[]),pack.id]);
 }
 db.exec(`
 CREATE TABLE IF NOT EXISTS mobile_collection_wallets(owner TEXT PRIMARY KEY,coins INTEGER NOT NULL DEFAULT 0 CHECK(coins>=0),fragments INTEGER NOT NULL DEFAULT 0 CHECK(fragments>=0),equipped TEXT);
 CREATE TABLE IF NOT EXISTS mobile_collection_ledger(owner TEXT NOT NULL,source TEXT NOT NULL,coins INTEGER NOT NULL,fragments INTEGER NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(owner,source));
 CREATE TABLE IF NOT EXISTS mobile_collection_owned(owner TEXT NOT NULL,kind TEXT NOT NULL,item_id TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(owner,kind,item_id));
 CREATE TABLE IF NOT EXISTS mobile_collection_artworks(owner TEXT NOT NULL,image_id TEXT NOT NULL,pieces INTEGER NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(owner,image_id,pieces));
 CREATE TABLE IF NOT EXISTS mobile_collection_milestones(owner TEXT NOT NULL,album_id TEXT NOT NULL,target INTEGER NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(owner,album_id,target));
 CREATE TABLE IF NOT EXISTS mobile_collection_milestone_rewards(owner TEXT NOT NULL,album_id TEXT NOT NULL,milestone_id TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(owner,album_id,milestone_id));
 CREATE TABLE IF NOT EXISTS mobile_collection_completions(room_id TEXT NOT NULL,owner TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(room_id,owner));
 CREATE TABLE IF NOT EXISTS mobile_collection_legacy_rooms(room_id TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS mobile_collection_ad_progress(owner TEXT NOT NULL,image_id TEXT NOT NULL,watched INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL,PRIMARY KEY(owner,image_id));
 CREATE TABLE IF NOT EXISTS mobile_collection_ad_daily(owner TEXT NOT NULL,day TEXT NOT NULL,watches INTEGER NOT NULL DEFAULT 0,unlocks INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL,PRIMARY KEY(owner,day));
 `);
 // Preserve completed legacy milestones under stable IDs before thresholds can change.
 for(const row of db.prepare('SELECT owner,album_id,target,created_at FROM mobile_collection_milestones').all()){
  const milestone=catalog.milestones.find(item=>item.target===row.target),album=packById.get(row.album_id);
  const ledger=db.prepare('SELECT coins FROM mobile_collection_ledger WHERE owner=? AND source=?').get(row.owner,'album:'+row.album_id+':'+row.target);
  if(!ledger)continue;
  const reward={target:row.target,coins:ledger.coins,...(milestone?.albumDecoration&&album?{decorationId:album.decorationId}:{})};
  db.prepare('INSERT OR IGNORE INTO mobile_collection_milestone_rewards VALUES(?,?,?,?,?)').run(row.owner,row.album_id,'milestone-'+row.target,JSON.stringify(reward),row.created_at);
 }
 // Installing this system must not turn old finished rooms into new rewards.
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_rooms'").get()){
  db.exec('INSERT OR IGNORE INTO mobile_collection_legacy_rooms SELECT id FROM mobile_rooms WHERE completed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM mobile_collection_completions WHERE room_id=mobile_rooms.id)');
 }
 function wallet(owner){return db.prepare('SELECT coins,fragments,equipped FROM mobile_collection_wallets WHERE owner=?').get(owner)??{coins:0,fragments:0,equipped:null};}
 function ensureWallet(owner){db.prepare('INSERT OR IGNORE INTO mobile_collection_wallets(owner,equipped) VALUES(?,NULL)').run(owner);}
 function has(owner,kind,itemId){return !!db.prepare('SELECT 1 FROM mobile_collection_owned WHERE owner=? AND kind=? AND item_id=?').get(owner,kind,itemId);}
 function ownsDecoration(owner,decorationId){return !isRetiredDecoration(decorationId)&&decorationById().get(decorationId)?.source==='default'||has(owner,'decoration',decorationId);}
 // Gift decorations are listed only for players who already own them.
 function ownedGifts(owner,equippedId){return REWARD_DECORATIONS.filter(item=>has(owner,'decoration',item.id)).map(item=>({...item,owned:true,equipped:equippedId===item.id}));}
 function equipped(owner){const item=decorationById().get(wallet(owner).equipped);return item&&!isRetiredDecoration(item.id)&&ownsDecoration(owner,item.id)?{...item}:null;}
 function overlay(now){
  return dailyContent?.albumEntries(now,albumTarget)??[];
 }
 const visibleAlbum=album=>albumTarget==='pc'?album.showOnPc:album.showOnMobile;
 function managedAlbums(now){
  const document=readAlbums();if(!document)return null;
  const planned=dailyContent?.managedImageIds(now)??new Set(),released=dailyContent?.releasedImageIds?.(now)??new Set(overlay(now).flatMap(entry=>entry.imageIds));
  const assigned=new Set(document.albums.flatMap(album=>album.imageIds));
  const additions=overlay(now);
  return document.albums.map(album=>({...album,imageIds:[...new Set([...album.imageIds,...additions.filter(entry=>entry.album.id===album.id).flatMap(entry=>entry.imageIds).filter(imageId=>!assigned.has(imageId))])].filter(imageId=>!planned.has(imageId)||released.has(imageId))}));
 }
 /** Coin milestones of one managed album for the story page, hidden chapter albums included. */
 function albumMilestones(owner,albumId,now=Date.now()){
  const album=managedAlbums(now)?.find(item=>item.id===albumId);if(!album)return [];
  const issued=new Set(db.prepare('SELECT milestone_id FROM mobile_collection_milestone_rewards WHERE owner=? AND album_id=?').all(owner,albumId).map(row=>row.milestone_id));
  return (album.milestones??[]).map(m=>({target:m.target,coins:m.coins??0,earned:issued.has(m.id)}));
 }
 function albumImages(albumId,now=Date.now()){
  const managed=managedAlbums(now),album=managed?managed.find(album=>album.id===albumId):packById.get(albumId);
  return album?{imageIds:[...album.imageIds],coverImageId:album.coverImageId??null}:null;
 }
 function packImages(pack,now){return [...new Set([...pack.imageIds,...overlay(now).filter(entry=>entry.album.id===pack.id).flatMap(entry=>entry.imageIds)])];}
 function summary(owner,now=Date.now()){
  const w=wallet(owner),ownedPackIds=db.prepare("SELECT item_id FROM mobile_collection_owned WHERE owner=? AND kind='pack' ORDER BY created_at,item_id").all(owner).map(row=>row.item_id);
  const managed=managedAlbums(now),byId=managed?new Map(managed.map(album=>[album.id,album])):null;
  const currentImages=ownedPackIds.flatMap(id=>byId?byId.get(id)?.imageIds??[]:packById.has(id)?packImages(packById.get(id),now):[]);
  const promisedImages=managed?ownedPackIds.flatMap(id=>packById.get(id)?.imageIds??[]):[];
  const purchasedImages=db.prepare("SELECT item_id FROM mobile_collection_owned WHERE owner=? AND kind='image' ORDER BY created_at,item_id").all(owner).map(row=>row.item_id);
  return {coins:w.coins,fragments:w.fragments,ownedPackIds,ownedImageIds:[...new Set([...currentImages,...promisedImages,...purchasedImages])],equipped:equipped(owner)};
 }
 function change(owner,source,coins,fragments,now){
  if(!Number.isSafeInteger(coins)||!Number.isSafeInteger(fragments))throw new TypeError('Invalid collection amount');
  ensureWallet(owner);
  const recorded=db.prepare('SELECT coins,fragments FROM mobile_collection_ledger WHERE owner=? AND source=?').get(owner,source);
  if(recorded){if(recorded.coins!==coins||recorded.fragments!==fragments)throw new Error('Collection receipt conflict');return false;}
  const current=wallet(owner);
  if(current.coins+coins<0)reject(409,'COINS_INSUFFICIENT','金币不足，继续拼图即可积累');
  if(current.fragments+fragments<0)reject(409,'FRAGMENTS_INSUFFICIENT','装饰碎片不足，完成拼图后可以获得');
  db.prepare('INSERT INTO mobile_collection_ledger VALUES(?,?,?,?,?)').run(owner,source,coins,fragments,now);
  db.prepare('UPDATE mobile_collection_wallets SET coins=coins+?,fragments=fragments+? WHERE owner=?').run(coins,fragments,owner);
  return true;
 }
 function awardCoins(owner,source,coins,now){
  if(typeof source!=='string'||!source||source.length>512||!Number.isSafeInteger(coins)||coins<0)throw new TypeError('Invalid coin award');
  if(db.prepare('SELECT 1 FROM mobile_collection_ledger WHERE owner=? AND source=?').get(owner,source))return 0;
  return change(owner,source,coins,0,now)?coins:0;
 }
 /** Coins and 碎片 under one ledger source (redeem codes); {coins:0,fragments:0} when that source was already paid. */
 function awardWallet(owner,source,{coins=0,fragments=0},now){
  if(typeof source!=='string'||!source||source.length>512||!Number.isSafeInteger(coins)||coins<0||!Number.isSafeInteger(fragments)||fragments<0)throw new TypeError('Invalid wallet award');
  if(db.prepare('SELECT 1 FROM mobile_collection_ledger WHERE owner=? AND source=?').get(owner,source))return {coins:0,fragments:0};
  return change(owner,source,coins,fragments,now)?{coins,fragments}:{coins:0,fragments:0};
 }
 // Task grants use the same wallet, ledger and transaction as all collection rewards.
 function awardTaskCoins(owner,source,coins,now){
  if(typeof source!=='string'||!source||source.length>512||!Number.isSafeInteger(coins)||coins<0)throw new TypeError('Invalid task coin award');
  const key='task:'+source;
  if(db.prepare('SELECT 1 FROM mobile_collection_ledger WHERE owner=? AND source=?').get(owner,key))return 0;
  return change(owner,key,coins,0,now)?coins:0;
 }
 function imagePacks(imageId,now){const managed=managedAlbums(now);return managed?managed.filter(album=>album.purchasable&&album.imageIds.includes(imageId)).map(album=>album.id):[...new Set([...(packsByImage.get(imageId)??[]),...overlay(now).filter(entry=>(packById.has(entry.album.id)||entry.album.purchasable)&&entry.imageIds.includes(imageId)).map(entry=>entry.album.id)])];}
 function ownsImage(owner,imageId,now=Date.now()){return has(owner,'image',imageId)||imagePacks(imageId,now).some(packId=>has(owner,'pack',packId))||(packsByImage.get(imageId)??[]).some(packId=>has(owner,'pack',packId));}
 const requiresPurchase=album=>album.purchasable&&album.price>0;
 function randomAllowed(owner,imageId,now=Date.now()){const managed=managedAlbums(now);if(managed)return managed.some(album=>visibleAlbum(album)&&album.imageIds.includes(imageId)&&(!requiresPurchase(album)||ownsImage(owner,imageId,now)));return !imagePacks(imageId,now).length||ownsImage(owner,imageId,now);}
 function freeImageIds(now=Date.now()){
  const managed=managedAlbums(now);
  if(managed)return [...new Set(managed.filter(album=>visibleAlbum(album)&&!requiresPurchase(album)).flatMap(album=>album.imageIds))];
  const paid=new Set(packedImageIds(now));return galleryPhotos(now).filter(photo=>!paid.has(photo.id)).map(photo=>photo.id);
 }
 function packedImageIds(now=Date.now()){const managed=managedAlbums(now);if(managed){const free=new Set(managed.filter(album=>visibleAlbum(album)&&!requiresPurchase(album)).flatMap(album=>album.imageIds));return [...new Set(managed.filter(album=>visibleAlbum(album)&&requiresPurchase(album)).flatMap(album=>album.imageIds))].filter(id=>!free.has(id));}return [...new Set([...packsByImage.keys(),...overlay(now).filter(entry=>packById.has(entry.album.id)||entry.album.purchasable).flatMap(entry=>entry.imageIds)])];}
 function galleryPhotos(now=Date.now()){const managed=managedAlbums(now);if(!managed)return dailyContent?.galleryPhotos(now)??photos;const shown=new Set(managed.filter(visibleAlbum).flatMap(album=>album.imageIds));return photos.filter(photo=>shown.has(photo.id));}
 /** The shown album a picture belongs to (a paid one first), for postcards that only link to it. */
 function albumOf(imageId,now=Date.now()){const managed=managedAlbums(now);if(!managed)return null;const albums=managed.filter(album=>visibleAlbum(album)&&album.imageIds.includes(imageId)),album=albums.find(requiresPurchase)??albums[0];return album?{id:album.id,title:album.title,paid:requiresPurchase(album)}:null;}
 function photoView(photo){return {id:photo.id,title:photo.title,src:photo.src,thumbSrc:photo.thumbSrc};}
 function managedView(owner,now,configured){
  const settings=readSettings(),s=summary(owner,now),collected=new Map();
  for(const entry of db.prepare('SELECT image_id,pieces FROM mobile_collection_artworks WHERE owner=?').all(owner))collected.set(entry.image_id,[...(collected.get(entry.image_id)??[]),entry.pieces]);
  const adProgress=adProgressMap(owner),adDaily=adDailyState(owner,now);
  const adMeta={unlock:'ad',adRequired:AD_UNLOCK_ADS_PER_IMAGE,dailyLimit:adDaily.watchLimit,dailyUsed:adDaily.watches,dailyUnlocked:adDaily.unlocks,dailyUnlockLimit:adDaily.unlockLimit};
  const imageView=imageId=>({...photoView(photoById.get(imageId)),collected:collected.has(imageId),difficulties:(collected.get(imageId)??[]).sort((a,b)=>a-b)});
  const adImageView=imageId=>{const owned=has(owner,'image',imageId);return {...imageView(imageId),owned,adProgress:owned?AD_UNLOCK_ADS_PER_IMAGE:Math.min(AD_UNLOCK_ADS_PER_IMAGE-1,adProgress.get(imageId)??0),adRequired:AD_UNLOCK_ADS_PER_IMAGE};};
  const issued=db.prepare('SELECT album_id,milestone_id,data FROM mobile_collection_milestone_rewards WHERE owner=?').all(owner);
  const shown=configured.filter(album=>visibleAlbum(album)&&album.imageIds.length),albums=shown.map(album=>({id:album.id,title:album.title,description:album.description,...(adAlbum(album)?adMeta:{}),images:album.imageIds.map(adAlbum(album)?adImageView:imageView),collected:album.imageIds.filter(id=>collected.has(id)).length,total:album.imageIds.length,milestones:album.milestones.map(m=>{
   const record=issued.find(row=>row.album_id===album.id&&row.milestone_id===m.id),reward=record?JSON.parse(record.data):null,earned=!!reward;
   const decorationId=availableDecorationId(reward?reward.decorationId:m.decorationId);
   return {id:album.id+'-'+m.id,target:reward?.target??m.target,coins:reward?.coins??m.coins,...(decorationId?{decorationId}:{}),earned,claimed:earned,claimable:false};
  })}));
  const packs=shown.filter(album=>requiresPurchase(album)&&album.imageIds.length).map(album=>({...album,...(adAlbum(album)?{...adMeta,owned:album.imageIds.every(id=>has(owner,'image',id)),unlocked:album.imageIds.filter(id=>has(owner,'image',id)).length}:{owned:s.ownedPackIds.includes(album.id)}),images:album.imageIds.map(adAlbum(album)?adImageView:imageView),coverSrc:photoById.get(album.coverImageId&&album.imageIds.includes(album.coverImageId)?album.coverImageId:album.imageIds[0]).thumbSrc}));
  const decorations=settings.decorations.filter(item=>!isRetiredDecoration(item.id)).map(item=>({...item,rewardAlbums:shown.flatMap(album=>album.milestones.filter(m=>m.decorationId===item.id).map(m=>({id:album.id,title:album.title,target:m.target}))),owned:ownsDecoration(owner,item.id),equipped:s.equipped?.id===item.id})).filter(item=>item.enabled!==false||item.owned).concat(ownedGifts(owner,s.equipped?.id));
  return {wallet:{coins:s.coins,fragments:s.fragments},albums,packs,decorations,equipped:s.equipped,tuning:settings.collection,serverTime:now};
 }
 function view(owner,now){
  const configured=managedAlbums(now);if(configured)return managedView(owner,now,configured);
  const settings=readSettings(),s=summary(owner,now),entries=db.prepare('SELECT image_id,pieces FROM mobile_collection_artworks WHERE owner=?').all(owner),collected=new Map();
  for(const entry of entries)collected.set(entry.image_id,[...(collected.get(entry.image_id)??[]),entry.pieces]);
  const imageView=imageId=>({...photoView(photoById.get(imageId)),collected:collected.has(imageId),difficulties:(collected.get(imageId)??[]).sort((a,b)=>a-b)});
  const milestones=db.prepare('SELECT album_id,milestone_id,data FROM mobile_collection_milestone_rewards WHERE owner=?').all(owner);
  const additions=overlay(now),managed=dailyContent?.managedImageIds(now)??new Set(),visible=new Set(dailyContent?dailyContent.galleryPhotos(now).map(photo=>photo.id):photos.map(photo=>photo.id));
  const shown=id=>!managed.has(id)||visible.has(id);
  const assigned=new Map(additions.flatMap(entry=>entry.imageIds.map(imageId=>[imageId,entry.album.id])));
  const albums=catalog.packs.map(pack=>{const imageIds=packImages(pack,now).filter(id=>!managed.has(id)||assigned.get(id)===pack.id);return {
   id:pack.id,title:pack.title,description:pack.description,images:imageIds.map(imageView),collected:imageIds.filter(id=>collected.has(id)).length,total:imageIds.length,
   milestones:settings.milestones.map(m=>{const record=milestones.find(row=>row.album_id===pack.id&&row.milestone_id===m.id),issued=record?JSON.parse(record.data):null,earned=!!issued,decorationId=availableDecorationId(issued?issued.decorationId:m.albumDecoration?pack.decorationId:null);return {id:pack.id+'-'+m.id,target:issued?.target??m.target,coins:issued?.coins??m.coins,...(decorationId?{decorationId}:{}),earned,claimed:earned,claimable:false};})
  };});
  // Free-gallery works remain collectable, without paid-pack set rewards.
  const basicImages=photos.filter(photo=>photo.status==='published'&&photo.galleryVisible!==false&&!packsByImage.has(photo.id)&&!managed.has(photo.id));
  albums.push({id:'everyday-gallery',title:'日常拾光',description:'在自由图库里遇见的每一幅画，也值得收藏。',images:basicImages.map(photo=>imageView(photo.id)),collected:basicImages.filter(photo=>collected.has(photo.id)).length,total:basicImages.length,milestones:[]});
  for(const {album,imageIds} of additions)if(!packById.has(album.id)){
   const existing=albums.find(item=>item.id===album.id);
   if(existing){existing.images.push(...imageIds.map(imageView));existing.total=existing.images.length;existing.collected=existing.images.filter(image=>image.collected).length;}
   else albums.push({id:album.id,title:album.title,description:album.description,images:imageIds.map(imageView),collected:imageIds.filter(id=>collected.has(id)).length,total:imageIds.length,milestones:[]});
  }
  const packs=catalog.packs.map(pack=>{const imageIds=packImages(pack,now).filter(shown);return {...pack,imageIds,owned:s.ownedPackIds.includes(pack.id),images:imageIds.map(imageView),coverSrc:photoById.get(pack.imageIds[0]).thumbSrc};});
  const decorations=settings.decorations.filter(item=>!isRetiredDecoration(item.id)).map(item=>({...item,owned:ownsDecoration(owner,item.id),equipped:s.equipped?.id===item.id})).filter(item=>item.enabled!==false||item.owned).concat(ownedGifts(owner,s.equipped?.id));
  return {wallet:{coins:s.coins,fragments:s.fragments},albums:albums.filter(album=>album.total>0),packs:packs.filter(pack=>pack.imageIds.length),decorations,equipped:s.equipped,tuning:settings.collection,serverTime:now};
 }
 function buy(owner,packId,now){
  const managed=managedAlbums(now),pack=managed?managed.find(album=>album.id===packId&&album.purchasable&&visibleAlbum(album)&&album.imageIds.length):packById.get(packId);if(!pack)reject(400,'INVALID_PACK','图包不存在');
  if(adAlbum(pack))reject(409,'AD_UNLOCK_ONLY','这本相册每张图看两次广告解锁，请更新到最新版本');
  if(has(owner,'pack',packId))return {alreadyOwned:true};
  change(owner,'buy:'+packId,-pack.price,0,now);
  db.prepare('INSERT INTO mobile_collection_owned VALUES(?,?,?,?)').run(owner,'pack',packId,now);
  const imageIds=managed?[...pack.imageIds]:packImages(pack,now);
  // Permanent image rights survive later changes to an album's members.
  for(const imageId of imageIds)db.prepare('INSERT OR IGNORE INTO mobile_collection_owned VALUES(?,?,?,?)').run(owner,'image',imageId,now);
  return {alreadyOwned:false,imageIds};
 }
 /** The shown ad album that holds imageId; rejects pictures that are not ad pictures. */
 function adUnlockAlbum(imageId,now=Date.now()){
  const album=(managedAlbums(now)??[]).find(item=>adAlbum(item)&&visibleAlbum(item)&&item.imageIds.includes(imageId));
  if(!album)reject(400,'INVALID_AD_IMAGE','这张图不需要看广告解锁');
  return album;
 }
 function adUnlocked(owner,imageId){return has(owner,'image',imageId);}
 function adProgressMap(owner){
  const map=new Map();
  for(const row of db.prepare('SELECT image_id,watched FROM mobile_collection_ad_progress WHERE owner=?').all(owner))map.set(row.image_id,Number(row.watched)||0);
  return map;
 }
 function adDailyState(owner,now=Date.now()){
  const day=beijingDay(now),row=db.prepare('SELECT watches,unlocks FROM mobile_collection_ad_daily WHERE owner=? AND day=?').get(owner,day);
  return {day,watches:Number(row?.watches)||0,unlocks:Number(row?.unlocks)||0,watchLimit:AD_UNLOCK_DAILY_WATCH_LIMIT,unlockLimit:AD_UNLOCK_DAILY_UNLOCK_LIMIT};
 }
 function adImageProgress(owner,imageId){
  if(has(owner,'image',imageId))return AD_UNLOCK_ADS_PER_IMAGE;
  const row=db.prepare('SELECT watched FROM mobile_collection_ad_progress WHERE owner=? AND image_id=?').get(owner,imageId);
  return Math.min(AD_UNLOCK_ADS_PER_IMAGE-1,Math.max(0,Number(row?.watched)||0));
 }
 function assertAdUnlockAllowed(owner,imageId,now=Date.now(),pendingWatches=0){
  adUnlockAlbum(imageId,now);
  if(has(owner,'image',imageId))reject(409,'IMAGE_UNLOCKED','这张图已经解锁了');
  const daily=adDailyState(owner,now),progress=adImageProgress(owner,imageId);
  if(daily.watches+pendingWatches>=AD_UNLOCK_DAILY_WATCH_LIMIT)reject(409,'AD_UNLOCK_DAILY_LIMIT','今天的解锁广告次数已用完（每日限 '+AD_UNLOCK_DAILY_WATCH_LIMIT+' 次），明天再来吧');
  if(progress+1>=AD_UNLOCK_ADS_PER_IMAGE&&daily.unlocks>=AD_UNLOCK_DAILY_UNLOCK_LIMIT)reject(409,'AD_UNLOCK_DAILY_LIMIT','今天已经解锁 '+AD_UNLOCK_DAILY_UNLOCK_LIMIT+' 张图了，明天再来解锁下一张吧');
  return {progress,required:AD_UNLOCK_ADS_PER_IMAGE,daily};
 }
 /** Records one completed rewarded ad toward an ad-album picture; grants permanent ownership on the 2nd watch. */
 function unlockAdImage(owner,imageId,now){
  adUnlockAlbum(imageId,now);
  if(has(owner,'image',imageId)){
   const daily=adDailyState(owner,now);
   return {alreadyOwned:true,unlocked:false,progress:AD_UNLOCK_ADS_PER_IMAGE,required:AD_UNLOCK_ADS_PER_IMAGE,dailyUsed:daily.watches,dailyLimit:daily.watchLimit,dailyUnlocked:daily.unlocks,dailyUnlockLimit:daily.unlockLimit};
  }
  assertAdUnlockAllowed(owner,imageId,now,0);
  const day=beijingDay(now),prev=adImageProgress(owner,imageId),next=Math.min(AD_UNLOCK_ADS_PER_IMAGE,prev+1),newlyUnlocked=next>=AD_UNLOCK_ADS_PER_IMAGE;
  db.prepare('INSERT INTO mobile_collection_ad_progress(owner,image_id,watched,updated_at) VALUES(?,?,?,?) ON CONFLICT(owner,image_id) DO UPDATE SET watched=excluded.watched,updated_at=excluded.updated_at').run(owner,imageId,next,now);
  if(newlyUnlocked)db.prepare('INSERT OR IGNORE INTO mobile_collection_owned VALUES(?,?,?,?)').run(owner,'image',imageId,now);
  db.prepare('INSERT INTO mobile_collection_ad_daily(owner,day,watches,unlocks,updated_at) VALUES(?,?,1,?,?) ON CONFLICT(owner,day) DO UPDATE SET watches=watches+1,unlocks=unlocks+excluded.unlocks,updated_at=excluded.updated_at').run(owner,day,newlyUnlocked?1:0,now);
  const daily=adDailyState(owner,now);
  return {alreadyOwned:false,unlocked:newlyUnlocked,progress:next,required:AD_UNLOCK_ADS_PER_IMAGE,dailyUsed:daily.watches,dailyLimit:daily.watchLimit,dailyUnlocked:daily.unlocks,dailyUnlockLimit:daily.unlockLimit};
 }
 function craft(owner,decorationId,now){
  const item=decorationById().get(decorationId);if(!item)reject(400,'INVALID_DECORATION','装饰不存在');
  if(isRetiredDecoration(decorationId))reject(409,'DECORATION_RETIRED','这件装饰已移除，正在重新制作');
  if(ownsDecoration(owner,decorationId))return {alreadyOwned:true};
  if(item.source==='gift')reject(409,'GIFT_ONLY','这件装饰在论坛或评论区反馈获得');
  if(item.enabled===false)reject(409,'DECORATION_DISABLED','这件装饰暂未开放');
  if(item.source!=='craft')reject(409,'ALBUM_REQUIRED','集齐对应图鉴即可获得这件装饰');
  change(owner,'craft:'+decorationId,0,-item.cost,now);
  db.prepare('INSERT INTO mobile_collection_owned VALUES(?,?,?,?)').run(owner,'decoration',decorationId,now);
  return {alreadyOwned:false};
 }
 function equip(owner,decorationId){
  if(decorationId!==null&&!decorationById().has(decorationId))reject(400,'INVALID_DECORATION','装饰不存在');
  if(isRetiredDecoration(decorationId))reject(409,'DECORATION_RETIRED','这件装饰已移除，正在重新制作');
  if(decorationId!==null&&!ownsDecoration(owner,decorationId))reject(403,'DECORATION_NOT_OWNED','请先获得这件装饰');
  ensureWallet(owner);db.prepare('UPDATE mobile_collection_wallets SET equipped=? WHERE owner=?').run(decorationId,owner);
 }
 function grantDecoration(owner,decorationId,now){return grantRewardDecoration(db,owner,decorationId,now);}
 /** Redeem codes may give any current decoration, catalogue or gift-only. A retired or removed one is reported, not granted. */
 function grantCodeDecoration(owner,decorationId,now){
  const item=decorationById().get(decorationId),view=item?{id:item.id,title:item.title,kind:item.kind,artKey:item.artKey,color:item.color}:{id:decorationId};
  if(!item||isRetiredDecoration(decorationId))return {...view,status:'unavailable'};
  if(ownsDecoration(owner,decorationId))return {...view,status:'owned'};
  db.prepare('INSERT OR IGNORE INTO mobile_collection_owned VALUES(?,?,?,?)').run(owner,'decoration',decorationId,now);
  return {...view,status:'granted'};
 }
 function contribution(owner,roomId,requestId,now){
  const source='contribution:'+roomId+':'+requestId;if(db.prepare('SELECT 1 FROM mobile_collection_ledger WHERE owner=? AND source=?').get(owner,source))return 0;
  const coins=readSettings().collection.contributionCoins;return change(owner,source,coins,0,now)?coins:0;
 }
 function awardMilestones(owner,settings,now){
  const albumRewards=[];
  const collected=new Set(db.prepare('SELECT DISTINCT image_id FROM mobile_collection_artworks WHERE owner=?').all(owner).map(row=>row.image_id));
  const managed=managedAlbums(now);
  for(const album of managed??catalog.packs){
   const imageIds=managed?album.imageIds:packImages(album,now);if(!imageIds.length)continue;
   const count=imageIds.filter(id=>collected.has(id)).length;
   const milestones=managed?album.milestones:settings.milestones.map(m=>({...m,decorationId:m.albumDecoration?album.decorationId:null}));
   for(const m of milestones){
    if(count<m.target)continue;
    const decorationId=availableDecorationId(m.decorationId),reward={target:m.target,coins:m.coins,...(decorationId?{decorationId}:{})};
    const awarded=db.prepare('INSERT OR IGNORE INTO mobile_collection_milestone_rewards VALUES(?,?,?,?,?)').run(owner,album.id,m.id,JSON.stringify(reward),now);if(!awarded.changes)continue;
    db.prepare('INSERT OR IGNORE INTO mobile_collection_milestones VALUES(?,?,?,?)').run(owner,album.id,m.target,now);
    change(owner,'album-milestone:'+album.id+':'+m.id,m.coins,0,now);
    if(decorationId)db.prepare('INSERT OR IGNORE INTO mobile_collection_owned VALUES(?,?,?,?)').run(owner,'decoration',decorationId,now);
    albumRewards.push({albumId:album.id,title:album.title,target:m.target,coins:m.coins,...(decorationId?{decorationId}: {})});
   }
  }
  return albumRewards;
 }
 function complete(owner,room,contribution,now){
  const old=db.prepare('SELECT data FROM mobile_collection_completions WHERE room_id=? AND owner=?').get(room.id,owner);if(old)return JSON.parse(old.data);
  if(db.prepare('SELECT 1 FROM mobile_collection_legacy_rooms WHERE room_id=?').get(room.id)||!room.completedAt||!Number.isSafeInteger(contribution)||contribution<=0)return null;
  const settings=readSettings(),tuning=settings.collection;
  const coins=Math.ceil(contribution*tuning.completionCoinRatio),fragments=Math.min(tuning.completionFragmentMaximum,Math.max(tuning.completionFragmentMinimum,Math.floor(contribution/tuning.fragmentContributionStep)));
  change(owner,'completion:'+room.id,coins,fragments,now);
  const imageId=room.puzzle.imageId,pieces=room.mobilePieces,qualifies=contribution>=tuning.catalogMinimumContributions&&photoById.has(imageId),hadImage=!!db.prepare('SELECT 1 FROM mobile_collection_artworks WHERE owner=? AND image_id=?').get(owner,imageId);
  if(qualifies)db.prepare('INSERT OR IGNORE INTO mobile_collection_artworks VALUES(?,?,?,?)').run(owner,imageId,pieces,now);
  const albumRewards=qualifies?awardMilestones(owner,settings,now):[];
  const result={coins,fragments,catalog:{imageId,qualified:qualifies,minimumContributions:tuning.catalogMinimumContributions,newlyCollected:qualifies&&!hadImage,difficulty:qualifies?pieces:null,albumRewards}};
  db.prepare('INSERT INTO mobile_collection_completions VALUES(?,?,?,?)').run(room.id,owner,JSON.stringify(result),now);return result;
 }
 function upgradeCompletion(owner,room,contribution,now){
  const row=db.prepare('SELECT data FROM mobile_collection_completions WHERE room_id=? AND owner=?').get(room.id,owner);
  if(!row)return complete(owner,room,contribution,now);
  if(db.prepare('SELECT 1 FROM mobile_collection_legacy_rooms WHERE room_id=?').get(room.id)||!room.completedAt||!Number.isSafeInteger(contribution)||contribution<=0)return JSON.parse(row.data);
  const existing=JSON.parse(row.data),settings=readSettings(),tuning=settings.collection;
  const doubled=!!db.prepare('SELECT 1 FROM mobile_collection_ledger WHERE owner=? AND source=?').get(owner,'completion-double:'+room.id);
  const targetCoins=Math.ceil(contribution*tuning.completionCoinRatio),targetFragments=Math.min(tuning.completionFragmentMaximum,Math.max(tuning.completionFragmentMinimum,Math.floor(contribution/tuning.fragmentContributionStep)));
  const deltaCoins=doubled?0:Math.max(0,targetCoins-(Number(existing.coins)||0)),deltaFragments=doubled?0:Math.max(0,targetFragments-(Number(existing.fragments)||0));
  if(deltaCoins>0||deltaFragments>0)change(owner,'completion-late:'+room.id+':'+contribution,deltaCoins,deltaFragments,now);
  let catalogState=existing.catalog;
  const imageId=room.puzzle.imageId,pieces=room.mobilePieces,qualifies=contribution>=tuning.catalogMinimumContributions&&photoById.has(imageId);
  if(qualifies&&!catalogState?.qualified){
   const hadImage=!!db.prepare('SELECT 1 FROM mobile_collection_artworks WHERE owner=? AND image_id=?').get(owner,imageId);
   db.prepare('INSERT OR IGNORE INTO mobile_collection_artworks VALUES(?,?,?,?)').run(owner,imageId,pieces,now);
   const albumRewards=awardMilestones(owner,settings,now);
   catalogState={imageId,qualified:true,minimumContributions:tuning.catalogMinimumContributions,newlyCollected:!hadImage,difficulty:pieces,albumRewards};
  }
  const updated={...existing,coins:(Number(existing.coins)||0)+deltaCoins,fragments:(Number(existing.fragments)||0)+deltaFragments,catalog:catalogState};
  db.prepare('UPDATE mobile_collection_completions SET data=? WHERE room_id=? AND owner=?').run(JSON.stringify(updated),room.id,owner);
  return updated;
 }
 function completionDoubleState(owner,roomId){
  const row=db.prepare('SELECT data FROM mobile_collection_completions WHERE room_id=? AND owner=?').get(roomId,owner);
  if(!row)return null;
  const parsed=JSON.parse(row.data),coins=Number(parsed.coins)||0,fragments=Number(parsed.fragments)||0;
  const doubled=db.prepare('SELECT coins,fragments FROM mobile_collection_ledger WHERE owner=? AND source=?').get(owner,'completion-double:'+roomId);
  return {coins,fragments,claimed:Boolean(doubled),bonus:doubled?{coins:doubled.coins,fragments:doubled.fragments}:null};
 }
 function assertCompletionDoubleAllowed(owner,roomId){
  const state=completionDoubleState(owner,roomId);
  if(!state||(state.coins<=0&&state.fragments<=0))reject(404,'COMPLETION_NOT_FOUND','没有可翻倍的完图奖励');
  if(state.claimed)reject(409,'COMPLETION_ALREADY_DOUBLED','这次完图奖励已经翻倍领取过了');
  return {coins:state.coins,fragments:state.fragments};
 }
 function claimCompletionDouble(owner,roomId,now){
  const state=completionDoubleState(owner,roomId);
  if(!state||(state.coins<=0&&state.fragments<=0))reject(404,'COMPLETION_NOT_FOUND','没有可翻倍的完图奖励');
  if(state.claimed)return {alreadyClaimed:true,coins:state.bonus.coins,fragments:state.bonus.fragments};
  change(owner,'completion-double:'+roomId,state.coins,state.fragments,now);
  return {alreadyClaimed:false,coins:state.coins,fragments:state.fragments};
 }
 function completion(owner,roomId){
  const row=db.prepare('SELECT data FROM mobile_collection_completions WHERE room_id=? AND owner=?').get(roomId,owner);
  if(!row)return {coins:0,fragments:0,catalog:null};
  const parsed=JSON.parse(row.data);
  const doubled=db.prepare('SELECT coins,fragments FROM mobile_collection_ledger WHERE owner=? AND source=?').get(owner,'completion-double:'+roomId);
  return {...parsed,doubleClaimed:Boolean(doubled),...(doubled?{doubleBonus:{coins:doubled.coins,fragments:doubled.fragments}}:{})};
 }
 function completedImageIds(owner){
  return db.prepare('SELECT DISTINCT image_id FROM mobile_collection_artworks WHERE owner=? ORDER BY image_id').all(owner).map(row=>row.image_id);
 }
 function playerStats(owner,now){
  const albums=view(owner,now).albums;
  return {completedPuzzles:Number(db.prepare('SELECT COUNT(DISTINCT image_id) n FROM mobile_collection_artworks WHERE owner=?').get(owner).n),ownedPacks:summary(owner,now).ownedPackIds.length,completedAlbums:albums.filter(album=>album.total>0&&album.collected===album.total).length};
 }
 return {view,summary,buy,adUnlockAlbum,adUnlocked,adDailyState,assertAdUnlockAllowed,unlockAdImage,craft,equip,contribution,complete,upgradeCompletion,completion,completedImageIds,assertCompletionDoubleAllowed,claimCompletionDouble,ownsImage,randomAllowed,freeImageIds,packedImageIds,galleryPhotos,albumImages,albumMilestones,albumOf,equipped,awardTaskCoins,awardCoins,awardWallet,playerStats,grantDecoration,grantCodeDecoration};
}

