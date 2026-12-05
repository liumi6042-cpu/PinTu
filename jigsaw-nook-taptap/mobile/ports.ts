import type {TapBattleManager} from './tap-preview';
import type {LoginLog} from './login-log';
import type {OfflineCatalog} from '../lib/offline-catalog-types';
export type PlatformId='web'|'taptap'|'wechat';
export type UiSize='auto'|'small'|'large'|'xlarge';
export type Viewport={width:number;height:number;dpr:number;top:number;bottom:number;menu?:{x:number;y:number;w:number;h:number}};
export type Point={id:number;x:number;y:number};
export type Input={
 type:'down'|'move'|'up'|'cancel'|'wheel'|'key';points:Point[];changed:Point[];
 /** Pointer device kind when known; touch enables finger drag offset while mouse/pen stay exact. */
 pointerKind?:'touch'|'mouse'|'pen';
 /** Desktop wheel distances in CSS pixels; changed[0] is the canvas-local anchor. */
 deltaX?:number;deltaY?:number;
 /** Middle-button or Space + left-button gesture: pan without acquiring a piece. */
 pan?:boolean;
 key?:string;keyDown?:boolean;repeat?:boolean;
};
export type HttpInput={url:string;method?:string;headers?:Record<string,string>;body?:unknown;timeout?:number};
export type HttpReply={status:number;data:any;headers:Record<string,string>};
export type SocketHandlers={open():void;message(data:string):void;close():void;error():void};
export type PlatformSocket={send(data:string):void;close():void};
/** Keep room credentials on the API host. This parser also works in native
 * Mini Game hosts without the browser URL constructor. */
export function platformSocketUrl(url:string,config:Pick<PlatformConfig,'apiBase'|'development'>){
 const parse=(value:string)=>{const match=typeof value==='string'&&!/[\s\\]/.test(value)&&/^(https?|wss?):\/\/(\[[a-f0-9:]+\]|[a-z0-9.-]+)(?::([0-9]+))?(?:[/?][^#\s]*)?$/i.exec(value);if(!match)throw Error('实时连接地址无效');const protocol=match[1].toLowerCase(),hostname=match[2].toLowerCase(),port=match[3]?Number(match[3]):protocol==='https'||protocol==='wss'?443:80;if(!Number.isInteger(port)||port<1||port>65535)throw Error('实时连接端口无效');return{protocol,hostname,port};};
 const target=parse(url),api=parse(config.apiBase);
 if(target.protocol!=='wss'&&!(target.protocol==='ws'&&config.development&&['127.0.0.1','localhost','[::1]'].includes(target.hostname)))throw Error('实时连接必须使用 WSS');
 if(!['http','https'].includes(api.protocol)||target.hostname!==api.hostname||target.port!==api.port)throw Error('实时连接必须使用当前服务器');
 return url;
}
/** singleLine uses the same in-game dialog as multiline, with an optional hint line under the title. */
export type TextPromptOptions={multiline?:boolean;singleLine?:boolean;maxLength?:number;hint?:string;placeholder?:string;confirmLabel?:string};
export type PickedImageSource={url:string;size?:number;mimeType?:string;name?:string;dispose?:()=>void};
export type NativeSocialStatus={state:'idle'|'loading'|'ready'|'unavailable'|'failed';error?:{kind:'plugin-unavailable'|'plugin-load-failed'|'invalid-plugin'|'initialization-error'|'initialization-timeout'|'opening-error'|'opening-timeout';code?:number}};
export type NativeSocialOpenResult='opened'|'unsupported'|'unavailable'|'failed';
export type TapTapIdentity={code:string;nickname?:string;/** The host has no nickname API (TapTap PC): bind with the login code only. */nicknameUnavailable?:boolean};
/** Hidden preparation and an optional official native private-chat entry. */
export type NativeSocial={prepare():Promise<NativeSocialStatus>;status():NativeSocialStatus;openPrivate?():Promise<NativeSocialOpenResult>;openFriends?():Promise<NativeSocialOpenResult>};
export type WebLinks={account?:string;security?:string;membership?:string;uploads?:string;legacyLobby?:string;legacyRoom?:string;largePuzzles?:string;terms?:string;privacy?:string;feedback?:string};
export type AdPlacementKey='supply_energy'|'supply_create_ticket'|'room_hint'|'room_underlay'|'daily_ad_reward'|'unlock_album_image';
export type TelemetryAttemptStart={levelId?:string;levelNo?:number;mode:string;pieces:number;randomId:()=>string};
export type TelemetryBridge={
 readonly adEnabled:boolean;
 readonly initError?:string|null;
 init(profile:unknown,options?:{appVersion?:string}):void;
 prepareAd(unit:string):void;
 watchRewardedAd(placementKey:AdPlacementKey,unit:string,payload?:Record<string,unknown>):Promise<'completed'|'closed'|'failed'|'unavailable'>;
 startAttempt(attempt:TelemetryAttemptStart):void;
 endAttempt(result:'win'|'quit'):void;
 milestone(type:'new_user'|'global',point:string):void;
 close():void;
};
export type GamePropelConfig={baseUrl:string;gameKey:string;experimentIntegrationVersion?:number};
export type PlatformConfig={id:PlatformId;gameName:string;apiBase:string;assetBase:string;primaryApiBase?:string;primaryAssetBase?:string;fallbackApiBase?:string;fallbackAssetBase?:string;appId?:string;appVersion?:string;rewardedAdUnitId?:string;gameBase?:string;uiBase?:string;bundledArtwork?:Readonly<Record<string,string>>;offlineCatalog?:OfflineCatalog;identityMode?:'guest-device'|'web-cookie'|'taptap';webLinks?:WebLinks;development?:boolean;nativeSocialEnabled?:boolean;buildVersion?:string;tapAuthorizationTest?:boolean;previewTestRoom?:{id:string;inviteCode:string};gamePropel?:GamePropelConfig};
export type Platform={
 config:PlatformConfig;
 /** Switch active API/asset endpoint between primary and configured fallback, resetting transport probe state. */
 setServerRoute?(route:{apiBase:string;assetBase:string}):void;
 canvas:HTMLCanvasElement;
 viewport():Viewport;
 /** Capsule bounds in the same logical coordinates as viewport and input. */
 /** Browser hosts: user text-size preference; the viewport follows it at once. */
 uiSize?():UiSize;
 setUiSize?(size:UiSize):void;
 createImage():HTMLImageElement;
 /** Host-managed public image loading; cancellation suppresses pending callbacks. */
 setImageSource?(image:HTMLImageElement,src:string):()=>void;
 createCanvas():HTMLCanvasElement;
 /** Materialize a static Canvas once, without retaining its drawing commands. */
 snapshotCanvas?(canvas:HTMLCanvasElement):Promise<{image:CanvasImageSource;close():void}>;
 request(input:HttpInput):Promise<HttpReply>;
 networkDiagnostics?():{http:'browser'|'native'|'undecided'};
 openSocket?(url:string,handlers:SocketHandlers):PlatformSocket;
 /** Only used after an authenticated, explicitly selected TapTap test-room admission. */
 onlineBattleManager?():TapBattleManager|undefined;
 onlineBattleDiagnostics?():{managerAvailable:boolean;tapSDKVersion?:string;clientVersion?:string};
 storage:{get(key:string):string|null;set(key:string,value:string):void;remove(key:string):void;getSession?(key:string):string|null;setSession?(key:string,value:string):void};
 /** Formal Web uses its existing account/guest cookie, never an H5 identity. */
 restoreWebIdentity?():Promise<void>;
 openUrl?(url:string):void;
 setOrientation?(value:'portrait'|'landscape'):Promise<void>;
 /** First-entry choice is available only on a mobile host with native rotation. */
 orientationChoiceAvailable?():boolean;
 /** TapTap PC host: the window keeps the upload orientation and cannot rotate; it only changes when the player resizes it. */
 tapPcHost?():boolean;
 /** Phone first launch (no saved choice): the portrait request made at startup; the picker opens once it settles. */
 startupOrientation?:Promise<void>;
 fullscreen?:{available():boolean;active():boolean;toggle():Promise<boolean>};
 randomId():string;
 frame(fn:(time:number)=>void):number;
 cancelFrame(id:number):void;
 onInput(fn:(input:Input)=>boolean|void):()=>void;
 /** Temporarily consume the host back action while a reader is open. */
 onBack?(handler:()=>boolean):()=>void;
 inputDiagnostics?():{pointerMoves:number;touchMoves:number;mode:'pointer'|'touch'};
 setTouchInputMode?(enabled:boolean):void;
 onResize(fn:()=>void):()=>void;
 onHide(fn:()=>void):()=>void;
 onShow(fn:(query:Record<string,string>)=>void):()=>void;
 share(input:{title:string;roomId?:string;inviteCode?:string;query?:Record<string,string>}):Promise<'opened'|'shared'|'copied'|'cancelled'|'unavailable'>;
 shareDiagnostics?():string;
 /** End an unresolved native share wait; cancellation never reports a successful share. */
 cancelShare?():void;
 adDiagnostics?():string;
 /** Short player-facing reason for the last failed ad (errCode meaning or timeout); empty when none. */
 adFailure?():string;
 /** Create the rewarded ad for this slot once and preload it, so a later watchAd can show at once. */
 prepareAd?(unit:string):void;
 watchAd(unit:string):Promise<'completed'|'closed'|'failed'|'unavailable'>;
 createTelemetry?:()=>TelemetryBridge;
 prompt(title:string,value?:string,options?:TextPromptOptions):Promise<string|null>;
 /** Select a local picture from the device album / file picker; null when cancelled. */
 pickImage?():Promise<PickedImageSource|null>;
 alert(message:string):void;
 /** Copy a short text (player ID, invitation code); false when the host cannot. */
 copyText?(text:string):Promise<boolean>;
 loadFont?(url:string):Promise<string|null>;
 playSound?(url:string):void;
 audio?:{setLevels(levels:AudioLevels):void;setMusic(selection:string|readonly string[]|null):void;unlock():void;dispose():void};
 initialQuery:Record<string,string>;
 nativeSocial?:NativeSocial;
 /** Resolve the TapTap identity before binding; cold-start recovery is bounded. */
 tapTapIdentity?(options?:{forceAuthorization?:boolean}):Promise<TapTapIdentity|null>;
 tapIdentityDiagnostics?():string;
 tapAuthorizationPending?():boolean;
 onIdentityChange?(fn:()=>void):()=>void;
 /** Only creates a native button; login starts after its explicit approval. */
 prepareTapConsent?(accept:()=>void,fail:(error:unknown)=>void):void;
 setIdentityButtonVisible?(visible:boolean):void;
 cancelIdentity?():void;
 /** The Canvas caught a tap meant for the transparent native button: rebuild it at the current layout. */
 retryTapAuthorizationButton?():boolean|void;
 /** Startup login trail shown in the login dialog and settings. */
 loginLog?:LoginLog;
 /** One-line layout/host snapshot for the login trail; no user data. */
 tapAuthorizationDebug?():string;
 /** The host cannot provide a TapTap nickname (PC client); login binds with the login code only. */
 tapNicknameUnavailable?():boolean;
};
export type Rect={x:number;y:number;w:number;h:number};
export type AudioLevels={music:number;effects:number};
export type Route='lobby'|'chapter'|'gallery'|'room'|'tasks'|'friends'|'supplies'|'collection'|'help'|'privacy'|'terms';

