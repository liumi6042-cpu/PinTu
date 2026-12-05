import test from 'node:test';
import { readFileSync as readSourceFile } from 'node:fs';
import { dirname as pathDirname } from 'node:path';
import { fileURLToPath as urlToPath } from 'node:url';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createHash,randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createMobileService,mobileGridForPhoto} from '../server/mobile-service.mjs';
import {
 PHOTOS,RESTORABLE_PHOTOS,photoGuidance,currentRoomArtwork,
 HIGH_PIECES_MIN_COUNT,HIGH_PIECES_MIN_IMAGE_PIXELS,supportsHighResolutionPieces,
 customGridForDimensions,
} from '../outputs/mobile/engine.mjs';
import {countsForDimensions,allowedPieceCounts,PIECE_RESOLUTION_ERROR} from '../lib/piece-policy.ts';
import {makeRoom,addMember} from '../lib/room-engine.ts';
import {restorePuzzle,createFittedPuzzle} from '../lib/puzzle-engine.ts';
import {localTestGrid,LOCAL_TEST_PIECES} from '../lib/local-test-room.ts';

const rid=()=>randomBytes(16).toString('hex');
const actor=name=>createHash('sha256').update(name).digest('hex');

const uiBundle=await build({
 stdin:{contents:'export {GameApp} from "./mobile/app"; export {GameClient} from "./mobile/client";',resolveDir:process.cwd(),loader:'ts'},
 bundle:true,write:false,platform:'node',format:'esm',
});
const {GameApp,GameClient}=await import('data:text/javascript;base64,'+Buffer.from(uiBundle.outputFiles[0].text).toString('base64'));

function setupService(t){
 mkdirSync(resolve('work'),{recursive:true});
 const dir=mkdtempSync(resolve('work/mobile-500-clarity-')),databasePath=resolve(dir,'mobile.sqlite');
 const now=1800000000000;
 const service=createMobileService({databasePath,now:()=>now,randomInt:min=>min});
 const db=new DatabaseSync(databasePath);
 t.after(()=>{db.close();service.close();assert.ok(dir.startsWith(resolve('work')+sep));rmSync(dir,{recursive:true,force:true});});
 const call=(owner,path,body,token,method)=>service.handle({
  identity:owner,method:method??(body===undefined?'GET':'POST'),url:path,
  body:body===undefined?undefined:{requestId:rid(),...body},
  authorization:token?'Bearer '+token:undefined,artworkSnapshot:true,
 });
 const makeReady=owner=>{
  assert.equal(call(owner,'/api/mobile/profile').status,200);
  db.prepare("UPDATE mobile_profiles SET data=json_set(data,'$.level',15,'$.energy',200,'$.firstRoomCompleted',json('true'),'$.supply.create',5) WHERE id=?").run(owner);
 };
 return {db,service,call,makeReady,now};
}

test('clarity rules block <4MP built-in artwork at 500/1000 while preserving <500, HD, custom, and local 1000-test',()=>{
 assert.equal(HIGH_PIECES_MIN_COUNT,500);
 assert.equal(HIGH_PIECES_MIN_IMAGE_PIXELS,4_000_000);

 // 1.57MP (e.g. 午夜橱窗 1254x1254) passes <=300 and blocks >=500.
 for(const [w,h] of [[1254,1254],[1536,1024],[1774,887],[1448,1086],[1122,1402]]){
  assert.equal(supportsHighResolutionPieces(w,h,300),true);
  assert.equal(supportsHighResolutionPieces(w,h,500),false);
  assert.equal(supportsHighResolutionPieces(w,h,1000),false);
  assert.deepEqual(countsForDimensions(w,h),[108,300]);
  assert.equal(mobileGridForPhoto({width:w,height:h},300)?.count<=500,true);
  assert.equal(mobileGridForPhoto({width:w,height:h},500),null);
 }

 // HD >= 4.44MP passes 500 and 1000 across exact and <=500 clamped mobile grids.
 for(const [w,h] of [[2432,1824],[2144,2144],[2816,1584],[3147,1574],[3840,2160]]){
  assert.equal(supportsHighResolutionPieces(w,h,500),true);
  assert.equal(supportsHighResolutionPieces(w,h,1000),true);
  assert.deepEqual(countsForDimensions(w,h),[108,300,500,1000]);
  const grid=mobileGridForPhoto({width:w,height:h},500);
  assert.ok(grid&&grid.count>=48&&grid.count<=500&&grid.pixels>=85,`${w}x${h}: ${JSON.stringify(grid)}`);
 }

 // Custom upload rule (1000x1400) & local 1000-piece test grid (800x600) stay intact.
 const custom500=customGridForDimensions(1000,1400,500);
 assert.ok(custom500&&custom500.count<=500);
 const local1000=localTestGrid(800,600,LOCAL_TEST_PIECES);
 assert.ok(local1000.count>=850&&local1000.count<=1000);

 // PC/Web catalog blocking via makeRoom while old restored 500-piece rooms remain playable.
 const lowId=PHOTOS.find(p=>{const d=photoGuidance(p.id);return d&&d.width*d.height<4_000_000;}).id;
 assert.deepEqual(allowedPieceCounts(lowId),[108,300]);
 assert.throws(()=>makeRoom('pc-low-500',lowId,500,1000),{message:PIECE_RESOLUTION_ERROR});
 const legacyRoom=makeRoom('pc-legacy-500','mountain-lake-reflection-hd-v3',500,1000);
 legacyRoom.puzzle=createFittedPuzzle(lowId,22,22,1);
 addMember(legacyRoom,'p1','玩家一','d'.repeat(64),1001,'acc1');
 assert.equal(restorePuzzle(JSON.stringify(legacyRoom.puzzle),RESTORABLE_PHOTOS.map(p=>p.id)).cols,22);
});

test('mobile service rejects new low-res 500 rooms, filters random 500 to HD, accepts active upgrades, and keeps existing rooms playable',t=>{
 const f=setupService(t),owner=actor('clarity-owner'),peer=actor('clarity-peer');
 f.makeReady(owner);f.makeReady(peer);

 const lowResPhoto=PHOTOS.find(p=>{
  if(p.galleryVisible===false)return false;
  const g=photoGuidance(p.id),art=currentRoomArtwork(p,500,false);
  return g&&art.width*art.height<4_000_000;
 });
 assert.ok(lowResPhoto);

 // 1. Selected 500 on <4MP is rejected without spending creation tickets; 300 still works.
 const blocked=f.call(owner,'/api/rooms',{mode:'selected',imageId:lowResPhoto.id,pieces:500,visibility:'public'});
 assert.equal(blocked.status,400);
 assert.equal(blocked.data.code,'UNSUPPORTED_RESOLUTION');
 assert.equal(f.call(owner,'/api/mobile/profile').data.supply.create,5);

 const allowed300=f.call(owner,'/api/rooms',{mode:'selected',imageId:lowResPhoto.id,pieces:300,visibility:'public'});
 assert.equal(allowed300.status,201);

 // 2. Upgraded active square artwork (2144x2144 even with 1254x1254 legacy guidance) supports 500 when unlocked/free.
 const upgradedFreeSquare=PHOTOS.find(p=>{
  if(p.galleryVisible===false)return false;
  const g=photoGuidance(p.id),art=currentRoomArtwork(p,500,false);
  return g&&g.width===1254&&art.width===2144&&art.height===2144;
 });
 if(upgradedFreeSquare){
  assert.ok(mobileGridForPhoto({...upgradedFreeSquare,...currentRoomArtwork(upgradedFreeSquare,500,false)},500));
  const upgradedRoom=f.call(owner,'/api/rooms',{mode:'selected',imageId:upgradedFreeSquare.id,pieces:500,visibility:'public'});
  assert.equal(upgradedRoom.status,201);
  assert.equal(upgradedRoom.data.room.artwork.width,2144);
 }

 // 3. Random 500 excludes low-res photos and explains clearly if portrait has no unlocked HD photo.
 const rand500=f.call(owner,'/api/rooms',{mode:'random',pieces:500,visibility:'public',direction:'all'});
 assert.equal(rand500.status,201);
 const pickedArt=rand500.data.room.artwork;
 assert.ok(pickedArt.width*pickedArt.height>=4_000_000,'random 500 must pick HD artwork');
 const portraitNoHd=f.call(owner,'/api/rooms',{mode:'random',pieces:500,visibility:'public',direction:'portrait'});
 assert.equal(portraitNoHd.status,400);
 assert.equal(portraitNoHd.data.code,'NO_IMAGE_AVAILABLE');

 // 4. Existing/legacy low-res 500 room created earlier stays joinable and playable cleanly.
 const legacyPuzzle=createFittedPuzzle(lowResPhoto.id,22,22,7);
 const legacyRoom={
  id:rid(),ownerId:owner,visibility:'public',title:lowResPhoto.title,
  artwork:{revision:'legacy-'+lowResPhoto.id,src:lowResPhoto.src,thumbSrc:lowResPhoto.thumbSrc,width:1536,height:1024},
  puzzle:legacyPuzzle,mobilePieces:500,mobileMode:'gallery',mobileDay:null,mobileInviteCode:null,
  revision:0,createdAt:f.now-86400000,expiresAt:f.now+29*86400000,completedAt:null,retentionVersion:2,
  lastPlayedAt:f.now-86400000,members:[],leases:{},startedAt:null,participants:{},
 };
 f.db.prepare('INSERT INTO mobile_rooms VALUES(?,?,?,?,?,?,?,?)')
  .run(legacyRoom.id,owner,'public',500,legacyRoom.createdAt,null,null,JSON.stringify(legacyRoom));

 const joined=f.call(peer,'/api/rooms/'+legacyRoom.id+'/join',{});
 assert.equal(joined.status,200);
 const snap=f.call(peer,'/api/rooms/'+legacyRoom.id,undefined,joined.data.token,'GET');
 assert.equal(snap.status,200);
 assert.equal(snap.data.puzzle.cols*snap.data.puzzle.rows,484);
 const g0=snap.data.puzzle.groups[0].id;
 assert.equal(f.call(peer,'/api/rooms/'+legacyRoom.id,{type:'claim',groupId:g0},joined.data.token).status,200);
 assert.equal(f.call(peer,'/api/rooms/'+legacyRoom.id,{type:'drop',groupId:g0,dx:0,dy:0,seq:1},joined.data.token).status,200);
});

test('Gallery UI mutes 500 on <4MP photos without clobbering random 500, then restores 500 on HD photos',()=>{
 const low={id:'low-night-window',title:'午夜橱窗',src:'/p/low.webp',thumbSrc:'/p/low-t.webp',category:'城景',width:1254,height:1254};
 const hd={id:'hd-mountain',title:'静谧雪山',src:'/p/hd.webp',thumbSrc:'/p/hd-t.webp',category:'风景',width:3144,height:1572};
 const photos=[low,hd],launched=[],notes=[],segmentsCalls=[],texts=[];
 const app=Object.create(GameApp.prototype);
 Object.defineProperty(app,'layout',{value:'desktop',configurable:true});
 Object.defineProperty(app,'colors',{value:{ink:'#3b2820',muted:'#7a6458',cream:'#fff8ee',onAccent:'#fff9f0',berry:'#a94763',overlay:'rgba(0,0,0,.4)'},configurable:true});
 Object.defineProperty(app,'pieceCounts',{value:[48,108,300,500],configurable:true});
 Object.defineProperty(app,'usesCreationTickets',{value:true,configurable:true});
 Object.defineProperty(app,'ownRoomLimit',{value:5,configurable:true});
 Object.defineProperty(app,'ownedRoomCount',{value:0,configurable:true});
 Object.defineProperty(app,'formalWeb',{value:false,configurable:true});
 Object.defineProperty(app,'ticketClaimAvailable',{value:true,configurable:true});
 Object.defineProperty(app,'localBenchmarkAvailable',{value:false,configurable:true});
 Object.assign(app,{
  route:'gallery',scroll:0,extent:0,bodyTop:80,bodyBottom:680,contentOrigin:{x:0,y:0},
  direction:'all',category:'全部',search:'',source:'all',unplayedOnly:false,packId:null,
  selected:low.id,pieces:500,visibility:'public',customDraft:null,rooms:[],
  sharedPhotos:photos,galleryIds:new Set(photos.map(p=>p.id)),freeGalleryIds:new Set(photos.map(p=>p.id)),
  completedGalleryIds:new Set(),collection:null,busy:false,
  platform:{config:{id:'taptap'},viewport:()=>({width:1280,height:720,top:0,bottom:0})},
  client:{config:{capabilities:{customUpload:true,createTickets:true}},profile:{level:15,supply:{create:2,energy:50},firstSelectionAvailable:true,collection:{ownedImageIds:[]}},asset:s=>s},
  stage:{
   w:1280,h:720,ctx:{fillStyle:'',strokeStyle:'',font:'',fillRect(){},save(){},restore(){},measureText:t=>({width:String(t).length*9})},
   measure:t=>String(t).length*9,color:v=>v,icon(){},frame(){},panel(){},image(){},
   button(_r,label,fn){hits.push({label,fn});},
   text(t){texts.push(String(t));},
   segments(_r,options,value,change,muted){segmentsCalls.push({options,value,change,muted});},
   hit(){},clip(_r,draw){draw();},
  },
  note:msg=>notes.push(msg),
  invalidate(){},
  launch:input=>{launched.push(input);return Promise.resolve();},
  drawPictureButton(_r,label,fn){hits.push({label,fn});},
  drawPhotoCard(){},
  pieceLevel:()=>0,
  photoTag:()=>({label:'免费',tone:'free'}),
  galleryPack:()=>null,
  adUnlockRequired:()=>0,adUnlockedToday:()=>0,adUnlockProgress:()=>0,adUnlockBlockedReason:()=>null,
  showModal(){},navigate(){},
 });
 let hits=[];
 segmentsCalls.length=0;
 app.drawCreatePanel({x:900,y:90,w:350,h:460},low,new Set(),false);

 const segLow=segmentsCalls[0];
 assert.equal(segLow.value,300,'displays 300 as active choice for low-res artwork when global pieces=500');
 assert.deepEqual(segLow.muted,[500],'mutes 500 chip for low-res artwork');
 assert.equal(segLow.options.find(([n])=>n===500)[1],'500·需高清');

 segLow.change(500);
 assert.match(notes.at(-1),/清晰度/);
 assert.equal(app.pieces,500,'tapping muted 500 must not erase random/HD 500 preference');

 hits.find(h=>h.label==='开一桌').fn();
 assert.deepEqual(launched.at(-1),{mode:'selected',pieces:300,visibility:'public',imageId:low.id});
 hits.find(h=>h.label==='随机开一桌（公开 · 1 张券）').fn();
 assert.deepEqual(launched.at(-1),{mode:'random',pieces:500,visibility:'public',direction:'all'});

 // Switch to HD artwork -> 500 is immediately re-enabled and selected cleanly.
 app.selected=hd.id;hits=[];segmentsCalls.length=0;
 app.drawCreatePanel({x:900,y:90,w:350,h:460},hd,new Set(),false);
 const segHd=segmentsCalls[0];
 assert.equal(segHd.value,500);
 assert.deepEqual(segHd.muted,[]);
 assert.equal(segHd.options.find(([n])=>n===500)[1],'500');
 hits.find(h=>h.label==='开一桌').fn();
 assert.deepEqual(launched.at(-1),{mode:'selected',pieces:500,visibility:'public',imageId:hd.id});

 // Owned public images and zero tickets still enforce creation ticket prompts (no free bypass).
 app.client.profile.supply.create=0;
 hits=[];texts.length=0;
 app.drawCreatePanel({x:900,y:90,w:350,h:460},hd,new Set([hd.id]),false);
 assert.equal(hits.some(h=>h.label==='开一桌'),false);
 assert.ok(hits.some(h=>h.label==='观看 TapTap 广告'));
 assert.ok(texts.join('').includes('需要 1 张建房券 · 公开和私人开桌均消耗 1 张'));
 assert.equal(/免费公开建房|首次免费|免费创建公开|可免费指定/.test(texts.join('')),false);

 // Purchase modal & error handling keep the ticket rule consistent across surfaces.
 app.modal='purchase';app.modalScroll=0;app.purchase={id:'pack-1',title:'雪山集',price:100,images:[low]};
 app.collection={wallet:{coins:200}};app.social={title:'好友',render(){}};app.previewPack=null;
 app.currentViewport=()=>({width:1280,height:720,top:0,bottom:0,dpr:1});
 app.cardImage=()=>{};app.button=(_x,_y,_w,label,fn)=>hits.push({label,fn});
 texts.length=0;app.drawModal();
 assert.ok(texts.join('').includes('开桌消耗 1 张建房券'));
 assert.equal(/可免费指定|免费公开建房/.test(texts.join('')),false);
});

test('launch handles CREATE_TICKET_REQUIRED by clearing attempt key, refreshing stale profile, and surfacing refill notice',async()=>{
 const notes=[],seenRequestIds=[];let nextId=0,refreshes=0;const app=Object.create(GameApp.prototype);
 Object.assign(app,{
  busy:false,attempts:new Map(),route:'gallery',
  offline:{active:false},
  client:{
   config:{capabilities:{createTickets:true}},
   profile:{level:15,supply:{create:1,energy:50}},
   async createRoom(body){seenRequestIds.push(body?.requestId);throw Object.assign(new Error('需要1张建房券'),{code:'CREATE_TICKET_REQUIRED'});},
   async ensureGuest(){},
   async refresh(){refreshes++;app.client.profile.supply.create=0;return app.client.profile;},
  },
  platform:{config:{id:'taptap'},randomId:()=>'req-'+(++nextId)},
  note:msg=>notes.push(msg),
  invalidate(){},
 });
 await GameApp.prototype.launch.call(app,{mode:'random',pieces:48,visibility:'public',direction:'all'});
 assert.equal(app.attempts.size,0,'expected attempts cleared, got notes='+JSON.stringify(notes));
 assert.equal(notes.at(-1),'需要 1 张建房券，可看广告补满或加入大厅已有房间');
 assert.equal(refreshes,1,'refreshes stale profile when 402 lacks inline profile');
 assert.equal(app.client.profile.supply.create,0);
 await GameApp.prototype.launch.call(app,{mode:'random',pieces:48,visibility:'public',direction:'all'});
 assert.deepEqual(seenRequestIds,['req-1','req-2'],'failed ticket check must clear cached requestId for next retry');
});

test('GameClient.createRoom updates ticket stock from inline profile or refreshes when omitted',async()=>{
 const room={id:'1'.repeat(32),visibility:'public',revision:0,serverTime:100,expiresAt:86400100,members:[],leases:{},startedAt:null,puzzle:{version:1,layout:'square',imageId:'img',cols:6,rows:8,seed:1,elapsed:0,groups:[]}};
 const store=new Map(),urls=[];
 let includeProfile=true,profileReads=0,changes=0;
 const client=new GameClient({
  config:{id:'taptap',apiBase:'https://api.test/h5',assetBase:'https://api.test/h5/assets',gameName:'拼图',adRewardEnabled:false,rewardedAdUnitId:''},
  storage:{get:k=>store.get(k)??null,set:(k,v)=>store.set(k,v),remove:k=>store.delete(k)},
  randomId:()=>'b'.repeat(32),
  async request({url}){
   urls.push(url);
   if(url.endsWith('/session'))return {status:200,headers:{},data:{token:'a'.repeat(64)}};
   if(url.endsWith('/api/rooms')){
    const ticket={token:'2'.repeat(32),playerId:'3'.repeat(32),room};
    return {status:201,headers:{},data:includeProfile?{...ticket,profile:{name:'我',level:15,xp:0,totalXp:0,xpToNext:100,energy:50,energyCap:60,giftProgress:0,supply:{energy:0,create:2},autoSupply:true,adEligible:true,ownedRooms:[]}}:ticket};
   }
   profileReads++;
   return {status:200,headers:{},data:{name:'我',level:15,xp:0,totalXp:0,xpToNext:100,energy:50,energyCap:60,giftProgress:0,supply:{energy:0,create:1},autoSupply:true,adEligible:true,ownedRooms:[]}};
  },
 });
 client.profile={name:'我',level:15,xp:0,totalXp:0,xpToNext:100,energy:50,energyCap:60,giftProgress:0,supply:{energy:0,create:3},autoSupply:true,adEligible:true,ownedRooms:[]};
 client.onChange=()=>{changes++;};

 await client.createRoom({mode:'random',pieces:48,visibility:'public'});
 assert.equal(client.profile.supply.create,2);
 assert.equal(profileReads,0,'inline profile updates stock without extra /api/mobile/profile request');
 assert.ok(changes>=1);

 includeProfile=false;
 await client.createRoom({mode:'random',pieces:48,visibility:'public'});
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(profileReads,1,'omitted profile falls back to refreshing /api/mobile/profile');
 assert.equal(client.profile.supply.create,1);
});

test('H5 DOM and canvas panel copy avoid legacy free-creation claims',()=>{
 const root=resolve(pathDirname(urlToPath(import.meta.url)),'..');
 const checkedFiles=['h5/main.tsx','h5/mobile-app.tsx','h5/mobile-collection.tsx','h5/mobile-status.tsx','mobile/app.ts','mobile/panels/collection-panel.ts','mobile/panels/tasks-supplies-panel.ts','mobile/panels/modals-panel.ts','mobile/panels/lobby-gallery-panel.ts'];
 for(const rel of checkedFiles){
  const text=readSourceFile(resolve(root,rel),'utf8');
  assert.equal(/免费公开建房|免费创建公开|可免费指定|随机公开房 · 免费|随机免费|首次免费选图|首次免费创建|已购图包也可免费创建/.test(text),false,rel+' still contains outdated free-creation copy');
 }
});
