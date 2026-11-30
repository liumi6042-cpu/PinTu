import type {Platform} from './ports';
import type {GameClient} from './client';

export type TuanziV2Summary={
 collected:number;
 total:number;
 developed:number;
 unread:number;
 pendingInboxCount?:number;
 guestThanksCount?:number;
 isAway:boolean;
 returnAt?:number|null;
 postcardAt?:number|null;
 loaded:boolean;
};

export type TuanziInboxItem={
 id:number;
 kind:'trip_boost'|'guest_thanks'|string;
 roomId:string;
 createdAt:number;
 mode?:string;
 boostMs?:number;
 tickets?:number;
 coins?:number;
 guestName?:string;
 cardId?:string;
 cardTitle?:string;
 roomTitle?:string;
 pieces?:number;
 arrivedNow?:boolean;
 message?:string;
};

export type TuanziMainPuzzleRequest={
 uid?:string;
 cardId?:string;
 photoId:string;
 title:string;
 imageSrc:string;
 thumbSrc?:string;
 pieces:number;
 returnScreen?:'mailbox'|'scrapbook'|'nook';
 alreadyDeveloped?:boolean;
};

export type TuanziGalleryPhotoRequest={
 photoId:string;
 cardId:string;
 title?:string;
 imageSrc?:string;
};

export type TuanziAdClaims={
 dayKey:string;
 counts:Record<string,number>;
 remaining:Record<string,number>;
 limits:Record<string,number>;
};

interface HostBridgeGlobal{
 assetBase:string;
 loadState:()=>Promise<{ok?:boolean;state?:unknown;coins?:number;serverNow?:number;adClaims?:TuanziAdClaims;pendingInbox?:TuanziInboxItem[];adEligible?:boolean;playerName?:string;owner?:string}>;
 saveState:(state:unknown)=>Promise<{ok?:boolean;coins?:number;serverNow?:number;adClaims?:TuanziAdClaims;unlockedImageIds?:string[]}>;
 claimInbox:(ids:number[])=>Promise<{ok?:boolean;claimedIds?:number[];pendingInbox?:TuanziInboxItem[];coins?:number;serverNow?:number}>;
 wallet:{
  read:()=>Promise<{ok?:boolean;coins?:number;serverNow?:number;owner?:string}>;
  apply:(source:string,delta:number)=>Promise<{ok?:boolean;coins?:number;delta?:number}>;
 };
 rewardedAd:{
  randomId:()=>string;
  watch:(adUnitId:string,placementId:string)=>Promise<'completed'|'closed'|'failed'|'unavailable'>;
  challenge:(placement:string,requestId:string,meta?:{cardUid?:string;baseCoins?:number})=>Promise<{ok?:boolean;placement?:string;requestId?:string;rewardToken:string;expiresAt:number;adClaims?:TuanziAdClaims;serverNow?:number}>;
  redeem:(payload:{placement:string;requestId:string;rewardToken:string;completed:boolean;baseCoins?:number;cardUid?:string})=>Promise<{ok?:boolean;placement?:string;redeemed?:boolean;extraCoins?:number;coins?:number;adClaims?:TuanziAdClaims;serverNow?:number}>;
  cancel:(payload:{placement:string;requestId:string;rewardToken:string})=>Promise<{ok?:boolean;adClaims?:TuanziAdClaims;serverNow?:number}>;
 };
 host:{
  close:()=>void;
  openPuzzle:(req:TuanziMainPuzzleRequest)=>void;
  openGalleryPhoto:(req:TuanziGalleryPhotoRequest)=>void;
  getPostcardProgress?:(cardId:string,pieces?:number)=>{placed:number;total:number}|null;
 };
 reportSummary:(summary:Partial<TuanziV2Summary>)=>void;
}

function resolvePackageBase():string{
 try{
  if(typeof document==='undefined')return '';
  const scripts=Array.prototype.slice.call(document.scripts||[]) as HTMLScriptElement[];
  const current=document.currentScript as HTMLScriptElement|null;
  let source=current&&current.src?current.src:'';
  if(!source){
   for(let i=scripts.length-1;i>=0;i--){
    if(scripts[i]&&scripts[i].src){source=scripts[i].src;break;}
   }
  }
  return source?new URL('./',source).href:document.baseURI;
 }catch{
  return typeof location!=='undefined'?location.href:'';
 }
}

/**
 * Hosts the full 「团子去旅行 2.0」 storybook world inside the main game (TapTap H5 / Shared Web)
 * with live shared-coin SQLite sync, TapTap rewarded ads, and 108/300-piece China postcard PuzzleBoard handoff.
 */
export class TuanziV2Controller{
 summary:TuanziV2Summary={collected:0,total:50,developed:0,unread:0,isAway:false,loaded:false};
 private overlay:HTMLDivElement|null=null;
 private releaseBack:(()=>void)|null=null;
 private summaryPromise:Promise<void>|null=null;
 private loadedOwner='';
 private serverClockOffset=0;

 constructor(
  private readonly platform:Platform,
  private readonly client:GameClient,
  private readonly hooks:{
   onChange:()=>void;
   onOpenMainPuzzle:(req:TuanziMainPuzzleRequest)=>void;
   onOpenGalleryPhoto?:(req:TuanziGalleryPhotoRequest)=>void;
   getPostcardProgress?:(cardId:string,pieces?:number)=>{placed:number;total:number}|null;
   onClose?:()=>void;
   onNote:(msg:string)=>void;
   watchRewardedAd:(placementId:string)=>Promise<'completed'|'closed'|'failed'|'unavailable'>;
  },
 ){}

 get available():boolean{
  if(typeof document==='undefined'||typeof window==='undefined')return false;
  if(this.platform.config.id==='wechat')return false;
  return this.client.config.capabilities.tuanziTravel!==false;
 }

 get isOpen():boolean{
  return this.overlay!==null;
 }

 clockNow():number{
  return Date.now()+this.serverClockOffset;
 }

 resolveAssetUrl(relPath:string):string{
  if(!relPath)return '';
  if(/^https?:\/\//i.test(relPath))return relPath;
  const clean=relPath.replace(/^\.\//,'').replace(/^\/+/,'');
  const pcMatch=/^(?:tuanzi-v2\/)?assets\/postcards\/((?:thumbs\/)?[a-z0-9-]+\.webp)$/.exec(clean);
  if(pcMatch&&pcMatch[1]!=='cn-hangzhou.webp'&&pcMatch[1].indexOf('thumbs/')!==0){
   return this.platform.config.assetBase.replace(/\/$/,'')+'/tuanzi-v2/postcards/'+pcMatch[1];
  }
  const base=resolvePackageBase();
  const prefixed=clean.indexOf('tuanzi-v2/')===0?clean:'tuanzi-v2/'+clean;
  try{return new URL(prefixed,base).href;}catch{return '/'+prefixed;}
 }

 entryUrl(screen?:string,cardUid?:string):string{
  const base=resolvePackageBase();
  const query='?embed=1'+(screen?'&screen='+encodeURIComponent(screen):'')+(cardUid?'&cardUid='+encodeURIComponent(cardUid):'');
  try{return new URL('tuanzi-v2/index.html'+query,base).href;}catch{return '/tuanzi-v2/index.html'+query;}
 }

 async refreshSummary(ownerKey:string,force=false):Promise<void>{
  if(!this.available)return;
  if(this.summaryPromise){
   await this.summaryPromise;
   if(!force)return;
  }
  if(!force&&this.summary.loaded&&this.loadedOwner===ownerKey)return;
  const run=(async()=>{
   try{
    const data=await this.client.json<{ok?:boolean;state?:any;coins?:number;serverNow?:number;pendingInbox?:TuanziInboxItem[]}>('/api/mobile/tuanzi-v2/state');
    if(typeof data?.serverNow==='number'&&Number.isFinite(data.serverNow))this.serverClockOffset=data.serverNow-Date.now();
    this.loadedOwner=ownerKey;
    const inbox=Array.isArray(data?.pendingInbox)?data.pendingInbox:[];
    const pendingInboxCount=inbox.length;
    let guestThanksCount=0;
    for(const item of inbox)if(item&&item.kind==='guest_thanks')guestThanksCount++;
    if(data&&data.state&&Array.isArray(data.state.postcards)){
     const cards=data.state.postcards as Array<{templateId?:string;read?:boolean;developed?:boolean}>;
     const chinaSet=new Set<string>();
     const devSet=new Set<string>();
     let unread=0;
     for(const c of cards){
      if(c&&!c.read)unread++;
      if(c&&typeof c.templateId==='string'&&c.templateId.indexOf('cn-')===0){
       chinaSet.add(c.templateId);
       if(c.developed)devSet.add(c.templateId);
      }
     }
     const letters=Array.isArray(data.state.letters)?data.state.letters as Array<{read?:boolean}>:[];
     for(const l of letters)if(l&&!l.read)unread++;
     const trip=data.state.status==='away'&&data.state.trip?data.state.trip:null;
     const serverNow=typeof data.serverNow==='number'?data.serverNow:Date.now();
     const arrivedPending=Boolean(trip&&typeof trip.postcardAt==='number'&&serverNow>=trip.postcardAt&&!trip.cardSent);
     const returnAt=trip&&typeof trip.returnAt==='number'?trip.returnAt:null;
     const postcardAt=trip&&typeof trip.postcardAt==='number'?trip.postcardAt:null;
     this.summary={collected:chinaSet.size,total:50,developed:devSet.size,unread:unread+(arrivedPending?1:0)+pendingInboxCount,pendingInboxCount,guestThanksCount,isAway:Boolean(trip),returnAt,postcardAt,loaded:true};
    }else{
     this.summary={collected:0,total:50,developed:0,unread:pendingInboxCount,pendingInboxCount,guestThanksCount,isAway:false,returnAt:null,postcardAt:null,loaded:true};
    }
    this.hooks.onChange();
   }catch{
    // Silently keep default summary if server hasn't upgraded yet.
   }finally{
    if(this.summaryPromise===run)this.summaryPromise=null;
   }
  })();
  this.summaryPromise=run;
  await run;
 }

 open(screen?:string,cardUid?:string):boolean{
  if(!this.available||this.overlay)return false;
  const hostWindow=window as unknown as {__JIGSAW_TUANZI_BRIDGE__?:HostBridgeGlobal};
  hostWindow.__JIGSAW_TUANZI_BRIDGE__={
   assetBase:this.platform.config.assetBase.replace(/\/$/,''),
   loadState:async()=>{
    const data=await this.client.json<{ok?:boolean;state?:unknown;coins?:number;serverNow?:number;adClaims?:TuanziAdClaims;pendingInbox?:TuanziInboxItem[];adEligible?:boolean;playerName?:string}>('/api/mobile/tuanzi-v2/state');
    if(typeof data?.serverNow==='number'&&Number.isFinite(data.serverNow))this.serverClockOffset=data.serverNow-Date.now();
    return {...data,owner:this.client.profile?.code||'player'};
   },
   saveState:async(state:unknown)=>{
    const data=await this.client.post<{ok?:boolean;coins?:number;serverNow?:number;adClaims?:TuanziAdClaims;unlockedImageIds?:string[]}>('/api/mobile/tuanzi-v2/sync',{state});
    if(typeof data?.serverNow==='number'&&Number.isFinite(data.serverNow))this.serverClockOffset=data.serverNow-Date.now();
    return data;
   },
   claimInbox:async(ids:number[])=>{
    const data=await this.client.post<{ok?:boolean;claimedIds?:number[];pendingInbox?:TuanziInboxItem[];coins?:number;serverNow?:number}>('/api/mobile/tuanzi-v2/inbox/claim',{ids});
    if(typeof data?.serverNow==='number'&&Number.isFinite(data.serverNow))this.serverClockOffset=data.serverNow-Date.now();
    const rest=Array.isArray(data?.pendingInbox)?data.pendingInbox:[];
    let guestThanksCount=0;
    for(const item of rest)if(item&&item.kind==='guest_thanks')guestThanksCount++;
    this.summary={...this.summary,pendingInboxCount:rest.length,guestThanksCount};
    void this.client.refresh().catch(()=>{});
    this.hooks.onChange();
    return data;
   },
   wallet:{
    read:async()=>{
     const data=await this.client.json<{ok?:boolean;coins?:number;serverNow?:number}>('/api/mobile/tuanzi-v2/state');
     if(typeof data?.serverNow==='number'&&Number.isFinite(data.serverNow))this.serverClockOffset=data.serverNow-Date.now();
     return {ok:true,coins:data.coins,serverNow:data.serverNow,owner:this.client.profile?.code||'player'};
    },
    apply:async(source:string,delta:number)=>{
     const data=await this.client.post<{ok?:boolean;coins?:number;delta?:number}>('/api/mobile/tuanzi-v2/wallet',{source,delta});
     this.hooks.onChange();
     return data;
    },
   },
   rewardedAd:{
    randomId:()=>this.platform.randomId(),
    watch:async(_adUnitId:string,placementId:string)=>await this.hooks.watchRewardedAd(placementId),
    challenge:async(placement:string,requestId:string,meta?:{cardUid?:string;baseCoins?:number})=>{
     const reqId=requestId||this.platform.randomId();
     const data=await this.client.post<{ok?:boolean;placement?:string;requestId?:string;rewardToken:string;expiresAt:number;adClaims?:TuanziAdClaims;serverNow?:number}>('/api/mobile/tuanzi-v2/ad/challenge',{placement,requestId:reqId,...(meta?.cardUid?{cardUid:meta.cardUid}:{})},5000);
     if(typeof data?.serverNow==='number'&&Number.isFinite(data.serverNow))this.serverClockOffset=data.serverNow-Date.now();
     return data;
    },
    redeem:async(payload:{placement:string;requestId:string;rewardToken:string;completed:boolean;baseCoins?:number;cardUid?:string})=>{
     const data=await this.client.post<{ok?:boolean;placement?:string;redeemed?:boolean;extraCoins?:number;coins?:number;adClaims?:TuanziAdClaims;serverNow?:number}>('/api/mobile/tuanzi-v2/ad/redeem',payload);
     if(typeof data?.serverNow==='number'&&Number.isFinite(data.serverNow))this.serverClockOffset=data.serverNow-Date.now();
     if((data?.extraCoins??0)>0)void this.client.refresh().catch(()=>{});
     this.hooks.onChange();
     return data;
    },
    cancel:async(payload:{placement:string;requestId:string;rewardToken:string})=>{
     return await this.client.post<{ok?:boolean;adClaims?:TuanziAdClaims;serverNow?:number}>('/api/mobile/tuanzi-v2/ad/cancel',payload);
    },
   },
   host:{
    close:()=>this.close(),
    openPuzzle:(req:TuanziMainPuzzleRequest)=>{
     this.close();
     this.hooks.onOpenMainPuzzle(req);
    },
    openGalleryPhoto:(req:TuanziGalleryPhotoRequest)=>{
     this.close();
     this.hooks.onOpenGalleryPhoto?.(req);
    },
    getPostcardProgress:(cardId:string,pieces?:number)=>this.hooks.getPostcardProgress?.(cardId,pieces)??null,
   },
   reportSummary:(partial:Partial<TuanziV2Summary>)=>{
    this.summary={...this.summary,...partial,loaded:true};
    this.hooks.onChange();
   },
  };

  const container=document.createElement('div');
  container.id='tuanzi-v2-overlay';
  container.setAttribute('role','dialog');
  container.setAttribute('aria-label','团子的小窝 · 华夏行记');
  container.style.cssText='position:fixed;inset:0;z-index:9999;background:#1c120c;display:flex;align-items:center;justify-content:center;touch-action:auto;';

  const frame=document.createElement('iframe');
  frame.src=this.entryUrl(screen,cardUid);
  frame.title='团子去旅行 2.0';
  frame.setAttribute('allow','autoplay');
  frame.style.cssText='width:100%;height:100%;border:0;display:block;background:#1c120c;';
  container.appendChild(frame);
  document.body.appendChild(container);
  this.overlay=container;

  if(this.platform.onBack){
   try{
    this.releaseBack=this.platform.onBack(()=>{
     this.close();
     return true;
    });
   }catch{}
  }
  this.hooks.onChange();
  return true;
 }

 close(){
  if(this.releaseBack){
   try{this.releaseBack();}catch{}
   this.releaseBack=null;
  }
  if(this.overlay){
   this.overlay.remove();
   this.overlay=null;
  }
  void this.client.refresh().catch(()=>{});
  this.hooks.onClose?.();
  this.hooks.onChange();
 }

 destroy(){
  this.close();
  try{
   const hostWindow=window as unknown as {__JIGSAW_TUANZI_BRIDGE__?:HostBridgeGlobal};
   if(hostWindow.__JIGSAW_TUANZI_BRIDGE__)delete hostWindow.__JIGSAW_TUANZI_BRIDGE__;
  }catch{}
 }
}
