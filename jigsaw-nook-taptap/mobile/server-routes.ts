import type {HttpReply,Platform,PlatformConfig} from './ports';

export type ServerRouteKind='primary'|'fallback';
export type ServerRole='production'|'staging'|'unknown';
export type ServerRouteEndpoint={apiBase:string;assetBase:string};
export type ServerRouteConfig={primary:ServerRouteEndpoint;fallback:ServerRouteEndpoint|null};

export const ADMIN_ROUTE_OVERRIDE_KEY='jigsaw:admin-server-route:v1';
/** Show the full disconnect/migration modal after sustained room disconnect, not brief network blips. */
export const CONNECTION_NOTICE_DISCONNECT_MS=12000;

export function normalizeEndpointUrl(value:string):string{
 return value.trim().replace(/\/+$/,'');
}

/**
 * Keep guest sessions, room tickets, and preferences keyed to the primary API base
 * so switching between primary and fallback/migrated routes preserves 100% of local data.
 */
export function storageApiScope(config:Pick<PlatformConfig,'apiBase'|'primaryApiBase'>):string{
 return normalizeEndpointUrl(config.primaryApiBase||config.apiBase);
}

export function configuredRoutes(config:Pick<PlatformConfig,'apiBase'|'assetBase'|'primaryApiBase'|'primaryAssetBase'|'fallbackApiBase'|'fallbackAssetBase'>):ServerRouteConfig{
 const primaryApiBase=normalizeEndpointUrl(config.primaryApiBase||config.apiBase);
 const primaryAssetBase=normalizeEndpointUrl(config.primaryAssetBase||config.assetBase||primaryApiBase+'/assets');
 const fallbackApi=typeof config.fallbackApiBase==='string'&&config.fallbackApiBase.trim()?normalizeEndpointUrl(config.fallbackApiBase):'';
 const fallbackAsset=fallbackApi?normalizeEndpointUrl(typeof config.fallbackAssetBase==='string'&&config.fallbackAssetBase.trim()?config.fallbackAssetBase:fallbackApi+'/assets'):'';
 const fallback=fallbackApi&&fallbackApi!==primaryApiBase?{apiBase:fallbackApi,assetBase:fallbackAsset}:null;
 return {primary:{apiBase:primaryApiBase,assetBase:primaryAssetBase},fallback};
}

export function activeRouteKind(config:Pick<PlatformConfig,'apiBase'|'assetBase'|'primaryApiBase'|'primaryAssetBase'|'fallbackApiBase'|'fallbackAssetBase'>):ServerRouteKind{
 const routes=configuredRoutes(config);
 return routes.fallback&&normalizeEndpointUrl(config.apiBase)===routes.fallback.apiBase?'fallback':'primary';
}

export function readAdminRouteOverride(storage:Pick<Platform['storage'],'get'>):ServerRouteKind|null{
 try{
  const value=storage.get(ADMIN_ROUTE_OVERRIDE_KEY);
  return value==='fallback'||value==='primary'?value:null;
 }catch{return null;}
}

export function writeAdminRouteOverride(storage:Pick<Platform['storage'],'set'|'remove'>,target:ServerRouteKind|null){
 try{
  if(target==='fallback')storage.set(ADMIN_ROUTE_OVERRIDE_KEY,'fallback');
  else storage.remove(ADMIN_ROUTE_OVERRIDE_KEY);
 }catch{}
}

export function parseServerRole(data:unknown):ServerRole{
 const role=(data as {serverRole?:unknown}|null|undefined)?.serverRole;
 return role==='production'||role==='staging'?role:'unknown';
}

/** Strict anti-split-brain guard: normal players only auto-switch to a server explicitly marked production. */
export function isProductionRouteConfig(reply:Pick<HttpReply,'status'|'data'>|null|undefined,expectedMode:string):boolean{
 return !!reply&&reply.status===200&&reply.data?.mobileMode===expectedMode&&reply.data?.serverRole==='production';
}

/** Manual admin route test allows verifying both staging and production deployments on real TapTap devices. */
export function isUsableRouteConfig(reply:Pick<HttpReply,'status'|'data'>|null|undefined,expectedMode:string):boolean{
 return !!reply&&reply.status===200&&reply.data?.mobileMode===expectedMode;
}

/** Server-directed migration may only target the built-in trusted fallback route, never an arbitrary host. */
export function matchesConfiguredFallback(preferredApiBase:unknown,fallbackApiBase:string|null|undefined):boolean{
 if(typeof preferredApiBase!=='string'||!preferredApiBase.trim()||!fallbackApiBase)return false;
 return normalizeEndpointUrl(preferredApiBase)===normalizeEndpointUrl(fallbackApiBase);
}

export function routeHostLabel(apiBase:string):string{
 const match=/^[a-z]+:\/\/([^/?#]+)/i.exec(apiBase.trim());
 return match?match[1]:apiBase;
}

const BUSINESS_ERROR_CODES=new Set([
 'PACK_LOCKED',
 'LEGACY_ROOM_REQUIRED',
 'TAPTAP_IDENTITY_REQUIRED',
 'TAPTAP_NICKNAME_REQUIRED',
 'TAPTAP_ACCOUNT_CONFLICT',
 'IDENTITY_REQUIRED',
 'ROOM_LEFT',
]);

export function isConnectivityFailure(error:unknown):boolean{
 if(!error)return false;
 const detail=error as {status?:unknown;code?:unknown;message?:unknown};
 if(typeof detail.code==='string'&&BUSINESS_ERROR_CODES.has(detail.code))return false;
 if(typeof detail.status==='number'){
  if(detail.status>=400&&detail.status<500)return false;
  if(detail.status===0||detail.status>=500)return true;
 }
 const text=error instanceof Error?error.message:typeof detail.message==='string'?detail.message:typeof error==='string'?error:'';
 return /(?:网络连接失败|连接超时|游戏服务暂时无法连接|暂时无法建立玩家连接|暂时无法连接|连接暂时中断|游戏连接检查未通过|独立手机版服务尚未连接|Failed to fetch|NetworkError|Load failed|timed?\s*out|abort|ECONNREFUSED|ENOTFOUND|502|503|504)/i.test(text);
}

export function connectionNoticeCopy(options:{communityGroupVisible:boolean;qqGroup:string;inRoom:boolean}):{title:string;body:string}{
 const title=options.inRoom?'服务器连接中断':'服务器暂时无法连接';
 const tail=options.communityGroupVisible
  ?`如持续无法连接，欢迎加入玩家交流 QQ 群 ${options.qqGroup} 或前往 TapTap 论坛查看最新公告与反馈。`
  :'如持续无法连接，请稍后再试。';
 const body=`今日服务器可能正在进行迁移维护，或当前网络出现临时异常。\n\n已确认的拼图进度都会安全保留。请稍等片刻点击「重新连接」；${tail}`;
 return {title,body};
}
