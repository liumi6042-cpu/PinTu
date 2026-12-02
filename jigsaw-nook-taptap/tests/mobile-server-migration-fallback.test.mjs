import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {createH5Gateway} from '../server/h5-gateway.mjs';
import {resolveSharedConfig} from '../scripts/build-mobile-shared.mjs';
import {legacyApiProblems} from '../scripts/legacy-api-check.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const bundle=await build({
 absWorkingDir:root,
 stdin:{contents:`
  import "./mobile/legacy-runtime";
  export {GameClient} from "./mobile/client";
  export {GameApp} from "./mobile/app";
  export {Stage} from "./mobile/ui";
  export {bundledArtworkPath} from "./mobile/bundled-artwork";
  export * from "./mobile/server-routes";
 `,resolveDir:root,loader:'ts'},
 bundle:true,write:false,format:'esm',platform:'node',target:'es2020',
});
const {
 GameClient,GameApp,Stage,bundledArtworkPath,
 ADMIN_ROUTE_OVERRIDE_KEY,CONNECTION_NOTICE_DISCONNECT_MS,
 isConnectivityFailure,storageApiScope,
}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));

const PRIMARY_API='https://jigsawnook.online/h5-mobile-v3';
const PRIMARY_ASSET='https://jigsawnook.online/h5-mobile-v3/assets';
const FALLBACK_API='https://pintu.ymxc.top:38671/h5-mobile-v3';
const FALLBACK_ASSET='https://pintu.ymxc.top:38671/h5-mobile-v3/assets';

function memStorage(initial={}){
 const map=new Map(Object.entries(initial));
 return {
  map,
  get:k=>map.has(k)?map.get(k):null,
  set:(k,v)=>map.set(k,String(v)),
  remove:k=>map.delete(k),
 };
}

function makeProfile(overrides={}){
 return {
  code:'634802072',name:'测试拼友',level:5,xp:10,xpToNext:100,
  energy:10,energyCap:10,
  supply:{energy:1,create:1},
  collection:{coins:100,fragments:20},
  ownedRooms:[],
  taptap:{bound:true,diagnostics:false},
  ...overrides,
 };
}

function makeTapPlatform({request,storage=memStorage(),development=false,id='taptap',fallbackApiBase=FALLBACK_API,fallbackAssetBase=FALLBACK_ASSET}={}){
 const texts=[];
 const config={
  id,gameName:'拼图小窝',
  apiBase:PRIMARY_API,assetBase:PRIMARY_ASSET,
  ...(fallbackApiBase?{fallbackApiBase,fallbackAssetBase}:{}),
  development,
 };
 const ctx=new Proxy({
  fillText:(text)=>texts.push(String(text)),
  measureText:text=>({width:String(text).length*7}),
  createLinearGradient:()=>({addColorStop(){}}),
  createRadialGradient:()=>({addColorStop(){}}),
 },{
  get:(t,k)=>k in t?t[k]:()=>{},
  set:(t,k,v)=>{t[k]=v;return true;},
 });
 const canvas={width:390,height:844,style:{},getContext:()=>ctx};
 const loginLines=[];
 return {
  texts,
  loginLines,
  storage,
  config,
  canvas,
  viewport:()=>({width:390,height:844,dpr:2,top:0,bottom:0}),
  createCanvas:()=>({width:1,height:1,getContext:()=>ctx}),
  createImage:()=>({naturalWidth:100,naturalHeight:100}),
  request,
  setServerRoute(route){config.apiBase=route.apiBase;config.assetBase=route.assetBase;},
  storageObj:storage,
  randomId:()=>'a'.repeat(32),
  frame:()=>1,
  cancelFrame(){},
  onInput:()=>()=>{},
  onResize:()=>()=>{},
  onHide:()=>()=>{},
  onShow:()=>()=>{},
  share:async()=>'cancelled',
  watchAd:async()=>'unavailable',
  prompt:async()=>null,
  alert(){},
  copyText:async()=>true,
  initialQuery:{},
  loginLog:{add:line=>loginLines.push(line),lines:()=>loginLines},
  tapTapIdentity:async()=>null,
 };
}

test('server gateway exposes serverRole and validated preferredRoute on /healthz and /h5/config',async()=>{
 const makeServer=(extra={})=>createH5Gateway({
  allowedOrigins:['https://ma-h5-al.tapimg.com'],
  upstream:'http://127.0.0.1:9',
  mobileService:{mode:'mobile-v3-isolated',capabilities:{energy:true,ads:false,albumTarget:'mobile-shared'},contentStatus:()=>({contentReleaseId:'rel-1'}),handle:()=>({status:200,data:{}}),close(){}},
  ...extra,
 });
 const closeServer=server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections?.();});
 const staging=makeServer({serverRole:'staging',preferredApiBase:'http://evil.example.com/h5'});
 await new Promise(r=>staging.listen(0,'127.0.0.1',r));
 try{
  const port=staging.address().port;
  const h=await fetch(`http://127.0.0.1:${port}/healthz`,{headers:{Connection:'close'}}).then(r=>r.json());
  assert.equal(h.serverRole,'staging');
  const c=await fetch(`http://127.0.0.1:${port}/h5/config`,{headers:{Connection:'close'}}).then(r=>r.json());
  assert.equal(c.serverRole,'staging');
  assert.equal(c.preferredRoute,undefined,'non-HTTPS non-loopback preferredApiBase must be rejected');
 }finally{await closeServer(staging);}

 const prod=makeServer({preferredApiBase:FALLBACK_API});
 await new Promise(r=>prod.listen(0,'127.0.0.1',r));
 try{
  const port=prod.address().port;
  const h=await fetch(`http://127.0.0.1:${port}/healthz`,{headers:{Connection:'close'}}).then(r=>r.json());
  assert.equal(h.serverRole,'production');
  const c=await fetch(`http://127.0.0.1:${port}/h5/config`,{headers:{Connection:'close'}}).then(r=>r.json());
  assert.equal(c.serverRole,'production');
  assert.deepEqual(c.preferredRoute,{apiBase:FALLBACK_API,assetBase:FALLBACK_ASSET});
 }finally{await closeServer(prod);}
});

test('mobile-platforms.json configures fallback route for TapTap only and build validation enforces clean URLs',()=>{
 const configs=JSON.parse(readFileSync(new URL('../config/mobile-platforms.json',import.meta.url),'utf8'));
 assert.equal(configs.taptap.apiBase,PRIMARY_API);
 assert.equal(configs.taptap.fallbackApiBase,FALLBACK_API);
 assert.equal(configs.taptap.fallbackAssetBase,FALLBACK_ASSET);
 assert.equal(configs.wechat.fallbackApiBase,undefined);
 assert.equal(configs.web.fallbackApiBase,undefined);

 const resolved=resolveSharedConfig({...configs.taptap,development:false},{});
 assert.equal(resolved.apiBase,PRIMARY_API);
 assert.equal(resolved.fallbackApiBase,FALLBACK_API);
 assert.equal(resolved.fallbackAssetBase,FALLBACK_ASSET);
 assert.throws(()=>resolveSharedConfig({...configs.taptap,development:false},{JIGSAW_SHARED_FALLBACK_API_BASE:'http://pintu.ymxc.top:38671/h5-mobile-v3'}),/Invalid shared fallbackApiBase/);
});

test('anti-split-brain guard blocks automatic failover to staging server when primary is down',async()=>{
 const urls=[];
 const platform=makeTapPlatform({
  request:async({url})=>{
   urls.push(url);
   if(url.startsWith(PRIMARY_API))throw new Error('网络连接失败，请重试');
   if(url===FALLBACK_API+'/config')return {status:200,headers:{},data:{mobileMode:'mobile-v3-isolated',serverRole:'staging',capabilities:{energy:true,ads:false,albumTarget:'mobile-shared'}}};
   throw new Error('unexpected url '+url);
  },
 });
 const client=new GameClient(platform);
 await assert.rejects(()=>client.start(),/网络连接失败|游戏服务暂时无法连接/);
 assert.equal(client.activeRoute,'primary','must revert to primary and never split-brain onto staging');
 assert.equal(platform.config.apiBase,PRIMARY_API);
 assert.ok(urls.includes(FALLBACK_API+'/config'));
});

test('safe failover switches to fallback when primary fails and fallback reports production, preserving guest session token',async()=>{
 const guestToken='1'.repeat(64);
 const storage=memStorage({['jigsaw:h5-session:'+PRIMARY_API]:guestToken});
 const seenHeaders=[];
 const platform=makeTapPlatform({
  storage,
  request:async({url,headers})=>{
   if(url.startsWith(PRIMARY_API))return {status:503,headers:{},data:{error:'migrating'}};
   if(url===FALLBACK_API+'/config')return {status:200,headers:{},data:{mobileMode:'mobile-v3-isolated',serverRole:'production',capabilities:{energy:true,ads:false,albumTarget:'mobile-shared'}}};
   if(url===FALLBACK_API+'/api/mobile/profile'){
    seenHeaders.push(headers?.['X-Jigsaw-H5-Session']);
    return {status:200,headers:{},data:makeProfile()};
   }
   throw new Error('unexpected url '+url);
  },
 });
 const client=new GameClient(platform);
 await client.start();
 assert.equal(client.activeRoute,'fallback');
 assert.equal(client.activeServerRole,'production');
 assert.equal(platform.config.apiBase,FALLBACK_API);
 assert.equal(platform.config.assetBase,FALLBACK_ASSET);
 assert.equal(storageApiScope(platform.config),PRIMARY_API,'storage namespace remains anchored to primaryApiBase');
 assert.deepEqual(seenHeaders,[guestToken],'existing guest token is reused with zero data loss');
});

test('server-directed preferredRoute upgrades only to built-in fallback when production-ready and ignores untrusted hosts',async()=>{
 const calls=[];
 const platform=makeTapPlatform({
  storage:memStorage({['jigsaw:h5-session:'+PRIMARY_API]:'2'.repeat(64)}),
  request:async({url})=>{
   calls.push(url);
   if(url===PRIMARY_API+'/config')return {status:200,headers:{},data:{mobileMode:'mobile-v3-isolated',serverRole:'production',preferredRoute:{apiBase:FALLBACK_API,assetBase:FALLBACK_ASSET},capabilities:{energy:true,ads:false,albumTarget:'mobile-shared'}}};
   if(url===FALLBACK_API+'/config')return {status:200,headers:{},data:{mobileMode:'mobile-v3-isolated',serverRole:'production',capabilities:{energy:true,ads:false,albumTarget:'mobile-shared'}}};
   if(url===FALLBACK_API+'/api/mobile/profile')return {status:200,headers:{},data:makeProfile()};
   throw new Error('unexpected url '+url);
  },
 });
 const client=new GameClient(platform);
 await client.start();
 assert.equal(client.activeRoute,'fallback');
 assert.ok(calls.includes(PRIMARY_API+'/config')&&calls.includes(FALLBACK_API+'/api/mobile/profile'));

 // Untrusted preferredRoute must be ignored completely.
 const badCalls=[];
 const safePlatform=makeTapPlatform({
  storage:memStorage({['jigsaw:h5-session:'+PRIMARY_API]:'3'.repeat(64)}),
  request:async({url})=>{
   badCalls.push(url);
   if(url===PRIMARY_API+'/config')return {status:200,headers:{},data:{mobileMode:'mobile-v3-isolated',serverRole:'production',preferredRoute:{apiBase:'https://evil.example.com/h5-mobile-v3'},capabilities:{energy:true,ads:false,albumTarget:'mobile-shared'}}};
   if(url===PRIMARY_API+'/api/mobile/profile')return {status:200,headers:{},data:makeProfile()};
   throw new Error('unexpected url '+url);
  },
 });
 const safeClient=new GameClient(safePlatform);
 await safeClient.start();
 assert.equal(safeClient.activeRoute,'primary');
 assert.ok(!badCalls.some(u=>u.includes('evil.example.com')));
});

test('admin route switch allows testing staging route, isolates staging session token, and stays hidden from normal players',async()=>{
 const prodToken='4'.repeat(64);
 const stagingToken='5'.repeat(64);
 const storage=memStorage({['jigsaw:h5-session:'+PRIMARY_API]:prodToken});
 const platform=makeTapPlatform({
  storage,
  development:false,
  request:async({url,method})=>{
   if(url===PRIMARY_API+'/config')return {status:200,headers:{},data:{mobileMode:'mobile-v3-isolated',serverRole:'production',capabilities:{energy:true,ads:false,albumTarget:'mobile-shared'}}};
   if(url===PRIMARY_API+'/api/mobile/profile')return {status:200,headers:{},data:makeProfile({taptap:{bound:true,diagnostics:true}})};
   if(url===FALLBACK_API+'/config')return {status:200,headers:{},data:{mobileMode:'mobile-v3-isolated',serverRole:'staging',capabilities:{energy:true,ads:false,albumTarget:'mobile-shared'}}};
   if(url===FALLBACK_API+'/session'&&method==='POST')return {status:201,headers:{},data:{token:stagingToken}};
   if(url===FALLBACK_API+'/api/mobile/profile')return {status:200,headers:{},data:makeProfile({taptap:{bound:true,diagnostics:true}})};
   throw new Error('unexpected url '+url);
  },
 });
 const client=new GameClient(platform);
 await client.start();
 const stage=new Stage(platform);
 const app=new GameApp(platform,client,stage);
 assert.equal(app.serverRouteSwitchAvailable,true,'admin account sees server route switch');

 // Switch to staging fallback.
 const res=await client.switchServerRoute('fallback');
 assert.equal(res.route,'fallback');
 assert.equal(res.serverRole,'staging');
 assert.equal(storage.get(ADMIN_ROUTE_OVERRIDE_KEY),'fallback');
 assert.equal(storage.get('jigsaw:h5-session:'+PRIMARY_API),prodToken,'production session token stays untouched');
 assert.equal(storage.get('jigsaw:h5-session:staging:'+PRIMARY_API),stagingToken,'staging uses isolated session slot');

 // Bundled artwork still resolves on fallback origin.
 const localArt=bundledArtworkPath(FALLBACK_ASSET+'/puzzles/demo-thumbnail-0123456789ab.webp',{...platform.config,bundledArtwork:{'/puzzles/demo-thumbnail-0123456789ab.webp':'assets/puzzles/demo-thumbnail-0123456789ab.webp'}});
 assert.equal(localArt,'assets/puzzles/demo-thumbnail-0123456789ab.webp');

 // Normal player (non-admin, production build) does NOT see route switch.
 const normalPlatform=makeTapPlatform({
  development:false,
  storage:memStorage({['jigsaw:h5-session:'+PRIMARY_API]:prodToken}),
  request:async({url})=>{
   if(url===PRIMARY_API+'/config')return {status:200,headers:{},data:{mobileMode:'mobile-v3-isolated',serverRole:'production',capabilities:{energy:true,ads:false,albumTarget:'mobile-shared'}}};
   if(url===PRIMARY_API+'/api/mobile/profile')return {status:200,headers:{},data:makeProfile({taptap:{bound:true,diagnostics:false}})};
   throw new Error('unexpected url '+url);
  },
 });
 const normalClient=new GameClient(normalPlatform);
 await normalClient.start();
 const normalApp=new GameApp(normalPlatform,normalClient,new Stage(normalPlatform));
 assert.equal(normalApp.serverRouteSwitchAvailable,false,'normal players must not see admin route switcher');
 app.destroy();
 normalApp.destroy();
});

test('startup failure and sustained room disconnect display friendly migration notice modal with QQ group on TapTap',async()=>{
 const platform=makeTapPlatform({
  request:async()=>{throw new Error('网络连接失败，请重试');},
 });
 const client=new GameClient(platform);
 const stage=new Stage(platform);
 const app=new GameApp(platform,client,stage);
 try{
  app.privacyAccepted=true;
  await app.start();
  platform.texts.length=0;
  app.draw();
  const joined=platform.texts.join('\n');
  assert.match(joined,/服务器暂时无法连接/);
  assert.match(joined,/迁移维护/);
  assert.match(joined,/397229653/);
  assert.match(joined,/TapTap 论坛/);
  assert.match(joined,/重新连接/);

  // Business errors do not classify as connectivity failures; network/5xx errors do.
  assert.equal(isConnectivityFailure(Object.assign(new Error('金币不足'),{status:400})),false);
  assert.equal(isConnectivityFailure(Object.assign(new Error('房间已满'),{status:409})),false);
  assert.equal(isConnectivityFailure(Object.assign(new Error('服务不可用'),{status:503})),true);
  assert.equal(isConnectivityFailure(new Error('网络连接失败，请重试')),true);

  // Sustained room disconnect opens connectionNotice modal and auto-closes upon reconnect.
  app.ready=true;
  app.startupError='';
  app.route='room';
  app.room={connected:false,localPlay:false,message:'连接已断开',ticket:{room:{id:'a'.repeat(32)},token:'b'.repeat(32),playerId:'p1'},snapshot:{puzzle:{cols:4,rows:4,groups:[]},members:[]},state:{cols:4,rows:4,groups:[]},retryNow(){},leave(){}};
  app.roomDisconnectedSince=Date.now()-CONNECTION_NOTICE_DISCONNECT_MS-500;
  app.tickVisibleTime();
  assert.equal(app.modal,'connectionNotice');
  platform.texts.length=0;
  app.drawModal();
  const modalText=platform.texts.join('\n');
  assert.match(modalText,/服务器连接中断/);
  assert.match(modalText,/迁移维护/);
  assert.match(modalText,/397229653/);

  // Auto-dismiss when connection comes back.
  app.room.connected=true;
  app.tickVisibleTime();
  assert.equal(app.modal,null);
 }finally{
  app.destroy();
 }
});

test('bundled mobile route and migration code contains no legacy-incompatible WebView APIs',()=>{
 assert.deepEqual(legacyApiProblems(bundle.outputFiles[0].text),[]);
});
