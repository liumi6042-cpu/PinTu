import { boardFor,normalizePuzzle,worldFor,piecesFor,pathFor,moveGroup,raiseGroup,visibleGroup,neighbors,snapTolerance,type PuzzleState,type Group } from '../lib/puzzle-engine';
import { pictureCrop,drawPiecePicture } from '../lib/puzzle-picture';
import { newMobileConnections,MobileContributionGate,MOBILE_REDUCED_GLOW_MS,type MobileConnectionGlow,type MobileContributionReceipt } from '../lib/connection-feedback';
import {cursorWorld,cursorScreen,type CursorPoint,type SharedCursor} from '../lib/room-cursors';
import type { RoomTable,RoomPieceOwner,RoomDecoration } from '../lib/room-client';
import type { Platform,Input,Point,Rect } from './ports';
import {boardThemeColors,landscapeRoomColors,type ThemeId} from './theme';
import {roomRoundPath} from './room-chrome';
import {gestureFrameSample,type GestureFrame} from '../lib/puzzle-gesture-cache';
import {MergeHolderLog,detectTeamMerges} from '../lib/team-merge';
import {fadePixels,seededTilts,readWindSave,writeWindSave,windStorageKey,dropJoinsShadow,safeDropOffset,type BoardVariant} from './story-variants';
import {computeDragOffsetScreen,DRAG_OFFSET_RAMP_MS,OFF_DRAG_OFFSET,type DragOffsetConfig} from './drag-offset';
import {DEFAULT_TRAY_FLOAT_SIZE,DEFAULT_TRAY_SWIPE,flipTrayHand,flipTrayLandscapeMode,normalizeTrayFloatSize,type TrayHand,type TrayLandscapeMode} from './tray-preferences';
export type {TrayHand,TrayLandscapeMode} from './tray-preferences';

type Command={op:'M'|'L'|'C'|'Z';args:number[]};
type Owner=RoomPieceOwner;
/** sx/sy is the finger's screen point at grab; live turns on once the finger passes DRAG_SLOP or another finger moves the camera. */
type Drag={id:number;pointer:number;x:number;y:number;dx:number;dy:number;serial:number;sx:number;sy:number;live:boolean;at:number;lastInputAt:number;local?:boolean;touch:boolean;fromTray:boolean;offsetStartAt:number;offsetDone:boolean;ox:number;oy:number};
const DRAG_IDLE_MS=15000;
type Pan={pointer:number;x:number;y:number;cx:number;cy:number};
type Pinch={a:number;b:number;distance:number;zoom:number;worldX:number;worldY:number;held:boolean};
/** The large reference view: z multiplies the fitted size, x/y move its centre in screen pixels. */
type PreviewView={z:number;x:number;y:number};
type PreviewTouch={points:Map<number,Point>;start:Map<number,Point>;view:PreviewView;moved:boolean};
/** The corner map: frame and inner are screen rects; inner shows the table from world x/y at scale. */
type MinimapLayout={frame:Rect;inner:Rect;x:number;y:number;scale:number};
const MINIMAP_MARK_MS=60000,MINIMAP_REDRAW_MS=300;
const PREVIEW_MAX_ZOOM=8,PREVIEW_DOUBLE_TAP_MS=320;
const CANVAS_SNAP_FEEDBACK_MS=720;
/** The locate glow pulses four times, then fades out. */
const LOCATE_MS=3600,LOCATE_PULSE_MS=900;
// setTimeout overflows past ~24.8 days and fires at once; lasting tool grants expire far later than that.
const MAX_TIMER_MS=2147483647;
// Hints pulse (continuous frames) for their first 30 s only; a lasting hint then stays drawn without animating.
const HINT_PULSE_MS=30000;
type SnapFlash={anchor:number;ids:number[];local:boolean;color?:string;startedAt:number;until:number;reduced:boolean;xp?:number};
/** 默契拼合: hearts and sparkles in both players' colours at the seam two players just joined. */
type TeamBurst={a:number;b:number;colors:[string,string];names:string;startedAt:number;until:number;reduced:boolean};
const TEAM_BURST_MS=1500,TEAM_REDUCED_MS=600,SELF_HOLDER='\u0000self';
type ImagePreparation=Readonly<{phase:'loading'|'preparing'|'ready';completed:number;total:number}>;
type DragSurface={canvas:HTMLCanvasElement;key:string;baseKey:string;groupsHash:string;staticOwnersKey:string;excluded:Set<number>;bakedLooseIds:Set<number>;width:number;height:number};
type GestureSurface=GestureFrame&{canvas:HTMLCanvasElement;key:string;sx:number;sy:number};
type PaperSurface={canvas:HTMLCanvasElement;key:string;bytes:number;image?:CanvasImageSource;close?:()=>void};
type PlacedSurface={canvas:HTMLCanvasElement;serial:number;ids:Set<number>;scratch?:HTMLCanvasElement};
type TraySurface={canvas:HTMLCanvasElement;key:string;pending:boolean};
type PreviewThumbCache={canvas:HTMLCanvasElement;key:string};
type TrayTileBudget={count:number;start:number;deferred:boolean;deferOnly:boolean};
const DRAG_SURFACE_BYTES=24*1024*1024;
const TRAY_SURFACE_BYTES=6*1024*1024;
/** Per-frame time budget (ms) for baking new HD tray tiles so tray open/paging stays smooth on mobile WebViews. */
export const TRAY_TILE_BAKE_MS=8;
/** Minimum source-picture pixel area that justifies keeping idleSurface active for placed artwork with <12 loose groups. */
const IDLE_HEAVY_PLACED_PIXELS=2_000_000;
/** Max loose groups kept excluded on a reused static surface before compacting back into the cache. */
const WARM_SURFACE_EXCLUDED_MAX=8;
/** Piece atlas memory/texture ceilings: match native picture density without exceeding mobile GPU limits. */
export const ATLAS_PIXEL_BUDGET=7_500_000,ATLAS_MAX_SIDE=4096,ATLAS_MAX_SCALE=4,ATLAS_MIN_TARGET_SCALE=1.5;
/** Placed-layer memory/texture ceilings: keep assembled artwork at native resolution up to ~2K+. */
export const PLACED_LAYER_MAX_PIXELS=5_000_000,PLACED_LAYER_MAX_SIDE=2560;
/** High-zoom crisp piece rendering thresholds; cap live moving groups and crowded low-zoom tables to preserve 60fps. */
const CRISP_ZOOM_RATIO=1.1,CRISP_NATIVE_RATIO=1.05,CRISP_LIVE_GROUP_MAX=24,CRISP_CROWD_MAX=48,CRISP_CROWD_ZOOM_RATIO=1.5;
/** Screen distance a held finger travels before the piece follows it, so a press or a shifted grip never nudges a piece. */
export const DRAG_SLOP=8;
/** A second finger this soon after the first lands on a piece, before the piece moved, starts a pinch: the piece stays put. */
export const PINCH_GRACE_MS=250;
/** A finger held still this long, or one that landed this close to the board's left, right or bottom edge and has not
 * moved, is a grip (a thumb or palm holding the phone). It does not turn the next touch into a pinch. */
export const GRIP_MS=350,GRIP_EDGE_PX=16;
/** A held group grows by at most this fraction, and at most DRAG_LIFT_PX at its far edge, around the finger. */
const DRAG_LIFT_SCALE=.08,DRAG_LIFT_PX=6;
/** A finger covers the piece it drops, so a release within DROP_ASSIST of a piece from the board spot or a
 * matching neighbour is aligned exactly before the drop is sent. The server keeps its own tolerance,
 * and an exact offset always passes it. */
const DROP_ASSIST=.375;
/** Legacy collapsed strip constant kept for compatibility; drag-out now keeps the full tray height as the return zone. */
export const TRAY_STRIP_PX=28;
/** A finger held still this long on a tray cell lifts its group: any movement after that pulls it out, and lifting the finger does nothing. */
export const TRAY_LIFT_MS=300;
/** Tray grid: a portrait page is 5 x 4 (more columns only on wide screens), a landscape row is cut into cells about
 * as wide as a portrait one. Cells are at most square (pieces are), rows never under TRAY_ROW_MIN, and the tray takes at
 * most TRAY_HEIGHT_PORTRAIT / TRAY_HEIGHT_LANDSCAPE of the table's height. */
export const TRAY_COLUMNS_PORTRAIT=5,TRAY_ROWS_PORTRAIT=4,TRAY_CELL_LANDSCAPE=58,TRAY_ROW_MIN=36,TRAY_HEIGHT_PORTRAIT=.38,TRAY_HEIGHT_LANDSCAPE=.325;
/** Horizontal drag inside the tray past this distance flips pages without pulling a piece out. */
export const TRAY_SWIPE_PX=28;
/** Compact landscape tray: transparent floating header band paired with symmetrical card top/bottom padding. */
export const TRAY_HEAD_LANDSCAPE=26,TRAY_FOOT_LANDSCAPE=4,TRAY_CELL_MIN_W=40,TRAY_CELL_GAP=4;
/** Floating adjustable landscape tray box dimensions. */
export const TRAY_FLOAT_HEAD_PX=28,TRAY_FLOAT_FOOT_PX=26,TRAY_FLOAT_PAD_PX=4,TRAY_FLOAT_MIN_W=224;
/** Tray header and symmetrical card padding. Pager and swap controls reach above the tray so touch targets stay >= 44 pt tall. */
/** A landscape tray sits this close to the bottom of the table (portrait keeps 75 pt for its bottom bar). */
export const TRAY_LANDSCAPE_BOTTOM=6;
export const TRAY_HEAD_PX=36,TRAY_FOOT_PX=6,TRAY_ROW_POKE=2,TRAY_PAGER_REACH=12;
/** A tray piece, tabs included, fills its cell (the cells keep a 5 pt gap between them). */
export const TRAY_PIECE_FILL=1;
/** A tray piece is never drawn larger than this many screen pixels per pixel of the picture, so it stays sharp:
 * in 300+ piece rooms the picture, not the cell, sets the size. */
export const TRAY_SOURCE_ZOOM=1.15;
/** Rooms of about 300 pieces and up: a tray piece (tabs included) is raised to TRAY_MIN_PIECE_PT when the sharpness cap would
 * leave it smaller (low-resolution pictures on dense phones), up to TRAY_FLOOR_ZOOM_MAX screen px per picture px. */
export const TRAY_MIN_PIECE_PT=53,TRAY_BIG_ROOM_PIECES=250,TRAY_FLOOR_ZOOM_MAX=2.6;
/** The margin around a piece that holds its tabs (.23 deep), rim and contact shadow, as a share of the smaller piece side. */
export const TRAY_TAB_MARGIN=.27;
/** Tray pictures kept for redraws: about three pages, and never more than TRAY_TILE_BYTES of pixels (RGBA). */
export const TRAY_TILE_CACHE=60,TRAY_TILE_BYTES=8*1024*1024;
/** With the tray open on a landscape phone the 原图 thumbnail moves up beside the corner tool toggle, this far from the right edge. */
const THUMB_TOGGLE_PX=50;
/** A 32-bit hash of text (FNV-1a with a murmur finaliser): the tray's shuffle key. Math.imul only, for old WebViews. */
export function trayHash(text:string){
 let h=0x811c9dc5;for(let i=0;i<text.length;i++){h^=text.charCodeAt(i);h=Math.imul(h,0x01000193);}
 h^=h>>>16;h=Math.imul(h,0x85ebca6b);h^=h>>>13;h=Math.imul(h,0xc2b2ae35);h^=h>>>16;return h>>>0;
}
/** A drop still unanswered after this long no longer holds back the stranded-piece check. */
const STRANDED_PENDING_MS=10000;
/** 回忆变奏关: a faded piece regains its colour over FADE_IN_MS; one press of the rotate button turns a piece in TURN_MS. */
export const FADE_IN_MS=800,TURN_MS=200;
/** The round 「旋转」 button: radius, and its gap from the piece's corner. */
export const ROTATE_BUTTON_R=23;
const ROTATE_BUTTON_GAP=4,SETTLE_RETRY_MS=700,SETTLE_TRIES=8;
const reducedMotion=()=>typeof globalThis.matchMedia==='function'&&globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Adds a piece outline turned by `degrees` about the centre (cx,cy) of its cell at (x,y). */
function appendTurnedPath(ctx:CanvasRenderingContext2D,commands:Command[],x:number,y:number,degrees:number,cx:number,cy:number){
 if(!degrees){appendPuzzlePath(ctx,commands,x,y);return;}
 const a=degrees*Math.PI/180,cos=Math.cos(a),sin=Math.sin(a),px=(u:number,v:number)=>x+cx+(u-cx)*cos-(v-cy)*sin,py=(u:number,v:number)=>y+cy+(u-cx)*sin+(v-cy)*cos;
 for(const {op,args:a}of commands){if(op==='M')ctx.moveTo(px(a[0],a[1]),py(a[0],a[1]));else if(op==='L')ctx.lineTo(px(a[0],a[1]),py(a[0],a[1]));else if(op==='C')ctx.bezierCurveTo(px(a[0],a[1]),py(a[0],a[1]),px(a[2],a[3]),py(a[2],a[3]),px(a[4],a[5]),py(a[4],a[5]));else ctx.closePath();}
}
/** The nearest offset within reach that the server's drop would snap or join to, or null. */
export function dropAssistOffset(state:PuzzleState,id:number,reach:number,blocked:ReadonlySet<number>=new Set()):{dx:number;dy:number}|null{
 const active=state.groups.find(g=>g.id===id);if(!active||active.locked)return null;
 const owner=new Map<number,Group>();for(const group of state.groups)for(const piece of group.pieces)owner.set(piece,group);
 let best:{dx:number;dy:number}|null=null,nearest=reach;
 const consider=(dx:number,dy:number)=>{const distance=Math.hypot(dx-active.dx,dy-active.dy);if(distance<=nearest){nearest=distance;best={dx,dy};}};
 consider(0,0);
 for(const piece of active.pieces)for(const neighbor of neighbors(piece,state.cols,state.rows)){const target=owner.get(neighbor);if(target&&target!==active&&!blocked.has(target.id))consider(target.dx,target.dy);}
 return best;
}
const PAPER_SURFACE_BYTES=12*1024*1024;
const hashF64=new Float64Array(1),hashU32=new Uint32Array(hashF64.buffer);
export const CURSOR_SMOOTHING_MS=50;
const inside=(p:Point,r:Rect)=>p.x>=r.x&&p.y>=r.y&&p.x<=r.x+r.w&&p.y<=r.y+r.h;
const cloneGroups=(groups:Group[])=>groups.map(g=>({...g,pieces:[...g.pieces]}));

/** Resolve a grant against device progress. Only a new grant may fill vacancies;
 * subsequent snapshots remove unavailable pieces without spending another hint. */
export function selectHintPieceIds(state:Pick<PuzzleState,'cols'|'rows'|'groups'>,ids:readonly number[],owners:Readonly<Record<string,Owner>>={},options:{count?:number;topUp?:boolean}={}):number[]{
 const count=Math.min(3,Math.max(0,Math.floor(options.count??ids.length))),groups=new Map<number,Group>(),selected:number[]=[];
 for(const group of state.groups)for(const id of group.pieces)groups.set(id,group);
 const available=(id:number)=>{const group=groups.get(id);return Number.isInteger(id)&&id>=0&&id<state.cols*state.rows&&group&&!group.locked&&!owners[group.id];};
 for(const id of ids)if(selected.length<count&&available(id)&&!selected.includes(id))selected.push(id);
 if(options.topUp!==false&&selected.length<count){
  const candidates=state.groups.filter(g=>!g.locked&&!owners[g.id]&&g.pieces.length).sort((a,b)=>a.pieces.length-b.pieces.length);
  for(const group of candidates){if(selected.length>=count)break;if(group.pieces.some(id=>selected.includes(id)))continue;const id=group.pieces[0];if(available(id))selected.push(id);}
 }
 return selected;
}

/** The shared engine emits only these four SVG commands. Interpret the commands
 * directly so the same geometry works without a browser Path2D constructor. */
export function parsePuzzlePath(source:string):Command[]{
 const tokens=source.match(/[MLCZ]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g)||[];
 const result:Command[]=[];let i=0;
 while(i<tokens.length){const op=tokens[i++] as Command['op'],count=op==='C'?6:op==='M'||op==='L'?2:op==='Z'?0:-1;if(count<0||i+count>tokens.length)throw Error('Invalid puzzle geometry');const args=tokens.slice(i,i+count).map(Number);if(args.some(n=>!Number.isFinite(n)))throw Error('Invalid puzzle geometry');result.push({op,args});i+=count;}
 return result;
}
export function tracePuzzlePath(ctx:CanvasRenderingContext2D,commands:Command[]){
 ctx.beginPath();appendPuzzlePath(ctx,commands,0,0);
}
/** Add one piece outline at (x,y) to the current path, so many pieces share one clip. */
function appendPuzzlePath(ctx:CanvasRenderingContext2D,commands:Command[],x:number,y:number){
 for(const {op,args:a}of commands){if(op==='M')ctx.moveTo(x+a[0],y+a[1]);else if(op==='L')ctx.lineTo(x+a[0],y+a[1]);else if(op==='C')ctx.bezierCurveTo(x+a[0],y+a[1],x+a[2],y+a[3],x+a[4],y+a[5]);else ctx.closePath();}
}
function flattenPath(commands:Command[]){
 const points:{x:number;y:number}[]=[];let x=0,y=0;
 for(const {op,args:a}of commands){if(op==='M'||op==='L'){x=a[0];y=a[1];points.push({x,y});}else if(op==='C'){const sx=x,sy=y;for(let n=1;n<=10;n++){const t=n/10,u=1-t;points.push({x:u*u*u*sx+3*u*u*t*a[0]+3*u*t*t*a[2]+t*t*t*a[4],y:u*u*u*sy+3*u*u*t*a[1]+3*u*t*t*a[3]+t*t*t*a[5]});}x=a[4];y=a[5];}}
 return points;
}
function inPolygon(points:{x:number;y:number}[],x:number,y:number){let result=false;for(let i=0,j=points.length-1;i<points.length;j=i++){const a=points[i],b=points[j];if((a.y>y)!==(b.y>y)&&x<(b.x-a.x)*(y-a.y)/(b.y-a.y)+a.x)result=!result;}return result;}

/** One actual puzzle surface for browser/TapTap and WeChat. The RoomClient is
 * the only authority for drops, merges, stamina and rewards. */
export class PuzzleBoard implements RoomTable {
 readonly platform:Platform;readonly state:PuzzleState;readonly board:ReturnType<typeof boardFor>;
 network:RoomTable['network']=null;networkReady=false;
 camera={x:0,y:0,z:1};rect:Rect={x:0,y:0,w:0,h:0};
 completionReveal=0;completionSweep:number|null=null;
 pictureScreenRect():Rect{const r=this.rect,c=this.camera,b=this.board;return {x:r.x+c.x+b.x*c.z,y:r.y+c.y+b.y*c.z,w:b.width*c.z,h:b.height*c.z};}
 notice='';onNotice:((message:string)=>void)|null=null;soundUrl='';teammateSoundEnabled=true;
 get remoteCursorCount(){return this.cursors.size;}
 previewTopInset=6;
 /** Thumbnail top when a floating control sits in the top-right corner; null keeps previewTopInset. */
 previewThumbInset:number|null=null;
 /** Points kept free at the board's right edge for the 原图 thumbnail (a landscape column of the tool toggle and 锁定). */
 previewThumbShift=0;
 /** Corner map of the whole table while zoomed in. Opt-in under 更多; phones only. */
 minimapEnabled=false;
 /** Room kept under the corner map when an open tray limits its height (the landscape gift button sits there). */
 minimapBelowReserve=0;
 /** Room kept above an open tray below the 原图 thumbnail (e.g. tablet landscape ⊞/锁定 sitting above the tray). */
 previewBottomReserve=0;
 /** Points kept free below an open tray for bottom room controls (任务, 锁定, ⊞, 缩放); null falls back to compact vs portrait. */
 trayBottomInset:number|null=null;
 selfDecoration:RoomDecoration|null=null;drawDecoration:((value:RoomDecoration,rect:Rect)=>void)|null=null;
 /** Touch finger-clearance offset while dragging loose pieces; defaults off so desktop/tests stay exact. */
 dragOffset:DragOffsetConfig={...OFF_DRAG_OFFSET};
 /** Tray pager side preference: right puts pagination on the right thumb edge; left mirrors them. */
 trayHand:TrayHand='right';
 onTrayHandChange:((hand:TrayHand)=>void)|null=null;
 /** Landscape tray layout: fixed bottom dock by default, or free-floating adjustable box. */
 trayLandscapeMode:TrayLandscapeMode='dock';
 onTrayLandscapeModeChange:((mode:TrayLandscapeMode)=>void)|null=null;
 /** Normalized floating box size in [0, 1]. */
 trayFloatSize=DEFAULT_TRAY_FLOAT_SIZE;
 onTrayFloatSizeChange:((size:number)=>void)|null=null;
 /** Player-dragged floating tray top-left offset relative to this.rect; null keeps bottom-right corner. */
 trayFloatPos:{x:number;y:number}|null=null;
 /** Allow horizontal swipes inside the tray to flip pages; when false, drags pull pieces out and only ‹ / 下页 turn pages. */
 traySwipeEnabled=DEFAULT_TRAY_SWIPE;
 onTraySwipeChange:((enabled:boolean)=>void)|null=null;
 /** Hide loose unplaced desktop pieces while the tray is open (except focused, dragged, owned, or hinted pieces). */
 trayHidesLoose=true;
 get trayFloating(){return this.tray&&this.rect.w>this.rect.h&&this.trayLandscapeMode==='float';}
 onCursor:((point:CursorPoint|null)=>void)|null=null;
 private pieces;private paths:Command[][];private polygons:{x:number;y:number}[][]|null=null;private hit:CanvasRenderingContext2D;
 private picture:HTMLCanvasElement;private atlas:HTMLCanvasElement|null=null;
 private tile={w:0,h:0,pad:0,columns:0,scale:1.5};private imageSerial=0;private ready=false;private cancelImage:(()=>void)|null=null;
 private preparation:ImagePreparation={phase:'loading',completed:0,total:0};
 private owners:Record<string,Owner>={};private pointers=new Map<number,Point>();
 private cursors=new Map<string,{value:SharedCursor;x:number;y:number}>();private remoteOffsets=new Map<number,{x:number;y:number}>();private ownPoint:CursorPoint|null=null;private frameAt:number|null=null;
 private tray=false;private focusedPiece:number|null=null;
 /** Piece IDs pulled out onto the table while trayHidesLoose is active; they stay on the table until placed or dragged back into the tray return zone. */
 private trayPulled=new Set<number>();private trayPulledVersion=0;
 /** The tray lists groups in a shuffled order that is fixed per room (players placed them one by one in solved order).
  * A group's place comes from its smallest piece, so a merge only moves the merged group. trayKey is the room id. */
 trayKey='';
 private trayOrder:{groups:Group[];length:number;edges:boolean;key:string;pulled:number;hides:boolean;list:Group[];rank:Map<Group,number>}|null=null;
 /** The group the current tray page starts with (rank, smallest piece); placing groups before it keeps the page in place. */
 private trayAnchor:{rank:number;min:number}|null=null;
 private trayTiles=new Map<string,HTMLCanvasElement>();
 /** The pixel density of the last tray drawing (0 before the first): sizes landscape cells to the capped pieces. */
 private trayDensity=0;private trayTileBytes=0;
 /** The tray draw each picture was last used in: pictures on screen now are never dropped, even past the byte budget. */
 private trayTileUsed=new Map<string,number>();private trayDraws=0;
 private trayTilesPending=false;
 private traySurface:TraySurface|null=null;
 private traySurfaceBuilds=0;
 private previewThumbCache:PreviewThumbCache|null=null;
 private trayTouch:{id:number;x:number;y:number;action:(()=>void)|null;group?:number;swiping?:boolean;turned?:boolean;dragBox?:boolean;boxOx?:number;boxOy?:number;slider?:boolean;sliderBase?:number;sliderSpan?:number;lift?:ReturnType<typeof setTimeout>|null;lifted?:boolean}|null=null;
 /** A group pulled out of the tray: the finger holding it and the spot it came from. */
 private trayDrag:{id:number;pointer:number;ox:number;oy:number}|null=null;
 private drag:Drag|null=null;private dragIdleTimer:ReturnType<typeof setTimeout>|null=null;private pan:Pan|null=null;private pinch:Pinch|null=null;private serial=0;
 /** Where and when each board finger landed, and whether it has travelled DRAG_SLOP; gripping fingers are left out of gestures until they lift. */
 private touchStarts=new Map<number,{x:number;y:number;at:number;moved:boolean}>();private gripping=new Set<number>();
 /** A finger on the 原图 thumbnail opens the large view on tap and drags the thumbnail inside the room on move. */
 private thumbTouch:{id:number;x:number;y:number;ox:number;oy:number;moved:boolean}|null=null;
 /** Player-dragged top-left of the 原图 thumbnail relative to this.rect; null keeps the default corner. */
 private previewPos:{x:number;y:number}|null=null;
 /** When locked, one finger on empty table no longer moves the view; a second finger still pans and zooms. */
 viewLocked=false;
 private lockedTouch:{id:number;x:number;y:number}|null=null;private lockTold=false;
 private previewLarge=false;private previewView:PreviewView={z:1,x:0,y:0};private previewTouch:PreviewTouch|null=null;private previewThumb:Rect|null=null;private previewTap:{at:number;x:number;y:number}|null=null;
 private minimap:MinimapLayout|null=null;private minimapTouch:number|null=null;private minimapWorld:{x0:number;y0:number;x1:number;y1:number}|null=null;
 private minimapCache:{canvas:HTMLCanvasElement;key:string;at:number}|null=null;private minimapTimer:ReturnType<typeof setTimeout>|null=null;private locatedMarks:{ids:number[];until:number}|null=null;
 private edges=false;private backing=false;private preview=false;private hintIds:number[]=[];private hintUntil=0;private hintPulseUntil=0;private hintGrant:string|number|null=null;private underlayUntil=0;
 private flashes:SnapFlash[]=[];private locateStartedAt=0;private locateUntil=0;private frame=0;private destroyed=false;private feedbackHidden=false;
 private contributions=new MobileContributionGate();private pendingDrops=new Map<number,number>();private pendingDropAt=new Map<number,number>();private strandedResynced=new Set<number>();
 private mergeLog=new MergeHolderLog();private teamBursts:TeamBurst[]=[];
 /** 回忆变奏关 (story levels only, see story-variants.ts). fade: grayAtlas, and when each piece regained its colour.
  * wind: quarter turns of tilted pieces (piece id → 1-3), running turn animations in degrees, and groups kept
  * where the player put them while the room still has them at bx/by: a tilted piece never reaches the room
  * until it is upright, so no server drop or solo batch replay can join or place it. */
 private variant:BoardVariant|null=null;private grayAtlas:HTMLCanvasElement|null=null;private colorAt=new Map<number,number>();
 private rot=new Map<number,number>();private turning=new Map<number,{from:number;to:number;at:number}>();
 private kept=new Map<number,{dx:number;dy:number;bx:number;by:number}>();private roomOffsets=new Map<number,{dx:number;dy:number}>();
 private selected:number|null=null;private rotateRect:{x:number;y:number;r:number}|null=null;private rotateTouch:number|null=null;
 private settleTimers=new Map<number,ReturnType<typeof setTimeout>>();private settleTries=new Map<number,number>();
 /** The local player's name and room colour for 默契拼合; chimeUrl plays once per burst. */
 selfPlayer:{name:string;color:string}|null=null;chimeUrl='';
 private removeHide:()=>void;private removeShow:()=>void;private timer:ReturnType<typeof setTimeout>|null=null;private strandedTimer:ReturnType<typeof setTimeout>|null=null;private strandedTries=new Map<number,number>();
 private invalidate:()=>void;
 private currentTheme:ThemeId='light';
 private dotPatterns=new WeakMap<CanvasRenderingContext2D,{theme:ThemeId;value:CanvasPattern|null}>();
 private dragSurface:DragSurface|null=null;
 private gestureSurface:GestureSurface|null=null;
 private idleSurface:DragSurface|null=null;
 private warmSurface:DragSurface|null=null;
 private surfaceBuffer:HTMLCanvasElement|null=null;
 private surfaceBuilds=0;private surfaceAllocations=0;
 private paperSurface:PaperSurface|null=null;
 private placedSurface:PlacedSurface|null=null;
 paperCacheEnabled=true;
 phoneLandscapeRoom=false;
 gestureCacheEnabled=true;
 setGestureCacheEnabled(value:boolean){this.gestureCacheEnabled=value;this.cancelInput(true);if(!value)this.releaseSurfaceBuffer();}
 constructor(platform:Platform,state:PuzzleState,invalidate:()=>void){
  this.platform=platform;this.state=normalizePuzzle(state);this.invalidate=invalidate;this.board=boardFor(state.cols,state.rows);
  this.pieces=piecesFor(state.cols,state.rows,state.seed);this.paths=this.pieces.map(p=>parsePuzzlePath(pathFor(p,state.cols,state.rows)));
  this.preparation={phase:'loading',completed:0,total:this.pieces.length};
  this.picture=platform.createCanvas();const hit=platform.createCanvas();hit.width=1;hit.height=1;const context=hit.getContext('2d');if(!context)throw Error('当前设备的拼图画布暂不可用');this.hit=context;
  if(typeof this.hit.isPointInPath!=='function')this.polygons=this.paths.map(flattenPath);
  this.removeHide=platform.onHide(()=>{this.feedbackHidden=true;this.flashes=[];this.teamBursts=[];this.locateUntil=0;this.trayTilesPending=false;if(this.frame)this.platform.cancelFrame(this.frame);this.frame=0;this.frameAt=null;this.cancelInput(true);this.releaseSurfaceBuffer();this.releasePaperSurface();this.releaseTrayTiles();this.releaseTraySurface();this.releasePreviewThumb();this.changed();});
  this.removeShow=platform.onShow?.(()=>{this.feedbackHidden=false;this.frameAt=null;this.changed();this.animateFeedback();})??(()=>{});
 }
 get theme(){return this.currentTheme;}
 get backgroundPanning(){return !!this.pan&&!this.drag&&!this.pinch;}
 /** One finger on empty table, whether or not the view lock stops it from panning. */
 get backgroundTouch(){return (!!this.pan||!!this.lockedTouch)&&!this.drag&&!this.pinch;}
 performanceDetails(){return {gesture:this.pinch?'缩放':this.pan?'移动背景':this.drag?'拖动碎片':'静止',cache:!!(this.dragSurface||this.gestureSurface||this.idleSurface),pieces:this.pieces.length,pointers:this.pointers.size,builds:this.surfaceBuilds,allocations:this.surfaceAllocations,bufferBytes:this.surfaceBuffer?this.surfaceBuffer.width*this.surfaceBuffer.height*4:0};}
 /** Picture & atlas resolution metrics for clarity inspection in large-piece rooms. */
 clarityDetails(){
  if(!this.ready)return null;
  const cols=this.state.cols,rows=this.state.rows,pw=this.picture.width,ph=this.picture.height;
  const w=this.board.width/cols,h=this.board.height/rows;
  const nativeScale=Math.min(pw/this.board.width,ph/this.board.height);
  return {
   pictureWidth:pw,pictureHeight:ph,cols,rows,pieces:cols*rows,
   piecePixelsX:Math.round(pw/cols),piecePixelsY:Math.round(ph/rows),
   atlasWidth:this.atlas?.width??0,atlasHeight:this.atlas?.height??0,
   atlasPiecePx:Math.round(Math.min(w,h)*this.tile.scale),
   nativeScale:Number(nativeScale.toFixed(2)),
   atlasScale:Number(this.tile.scale.toFixed(2)),
   crispZoomReady:nativeScale>this.tile.scale*CRISP_NATIVE_RATIO,
  };
 }
 get imagePreparation():ImagePreparation{return this.preparation;}
 setTheme(theme:ThemeId){if(this.currentTheme===theme)return;this.currentTheme=theme;this.releasePaperSurface();this.changed();}
 get edgeOnly(){return this.edges;}set edgeOnly(value:boolean){this.cancelInput(true);this.edges=value;this.changed();}
 get trayOpen(){return this.tray;}
 set trayOpen(value:boolean){if(this.tray===value)return;this.cancelInput(true);this.tray=value;if(!value){this.focusedPiece=null;this.trayTilesPending=false;this.releaseTraySurface();}if(this.trayPulled.size){this.trayPulled.clear();this.trayPulledVersion++;}this.releaseSurfaceBuffer();this.minimapCache=null;this.changed();}
 get underlay(){return this.backing||this.underlayUntil>Date.now();}set underlay(value:boolean){this.backing=value;if(!value)this.underlayUntil=0;this.changed();}
 get showPreview(){return this.preview;}set showPreview(value:boolean){this.preview=value;if(!value){this.previewLarge=false;this.releasePreviewThumb();}this.changed();}
 get previewZoomed(){return this.previewLarge;}
 /** The corner map's screen rect from the last draw, or null while it is hidden. */
 get minimapFrame(){return this.minimap?.frame??null;}
 openPreviewZoom(){if(!this.ready)return false;this.cancelInput(true);this.previewLarge=true;this.previewView={z:1,x:0,y:0};this.previewTap=null;this.changed();return true;}
 closePreviewZoom(){if(!this.previewLarge)return;this.previewLarge=false;this.previewTouch=null;this.previewTap=null;this.changed();}
 private changed(){if(!this.destroyed)this.invalidate();}
 private tell(message:string){this.notice=message;this.onNotice?.(message);this.changed();}
 async setImage(src:string){
  if(this.destroyed)return;
  this.cancelImage?.();const serial=++this.imageSerial,image=this.platform.createImage();
  let cancelled=false,cancelStep:(()=>void)|null=null,picture:HTMLCanvasElement|null=null,committed=false;
  const cancellation=()=>Object.assign(Error('已切换拼图图片'),{code:'IMAGE_LOAD_CANCELLED'});
  const checkCurrent=()=>{if(cancelled||this.destroyed||serial!==this.imageSerial)throw cancellation();};
  const cancel=()=>{cancelled=true;cancelStep?.();};this.cancelImage=cancel;
  this.releaseSurfaceBuffer();this.releasePlacedSurface();this.releaseTraySurface();this.releasePreviewThumb();this.trayTilesPending=false;this.ready=false;if(this.atlas)this.atlas.width=this.atlas.height=1;this.atlas=null;this.releaseGrayAtlas();this.preparation={phase:'loading',completed:0,total:this.pieces.length};this.cancelInput(true);
  // Timers yield to input/paint without depending on a visible RAF. A hidden
  // host may throttle timers, but show does not need to restart a lost frame.
  const yieldPreparation=()=>new Promise<void>((resolve,reject)=>{
   checkCurrent();const timer=setTimeout(()=>{cancelStep=null;resolve();},0);
   cancelStep=()=>{clearTimeout(timer);cancelStep=null;reject(cancellation());};
  });
  try{
   checkCurrent();await new Promise<void>((resolve,reject)=>{
   let done=false,cancelSource:(()=>void)|undefined;
   const finish=(error?:Error)=>{if(done)return;done=true;clearTimeout(timer);cancelSource?.();image.onload=null;image.onerror=null;cancelStep=null;if(error)reject(error);else resolve();};
   const timer=setTimeout(()=>finish(Error('图片加载超时，请重试')),20000);
   cancelStep=()=>finish(cancellation());
   image.onload=()=>finish();image.onerror=()=>finish(Error('图片暂时无法加载，请重试'));
   try{
    if(this.platform.config.id!=='wechat')image.crossOrigin='anonymous';
    if(this.platform.setImageSource){cancelSource=this.platform.setImageSource(image,src);if(done)cancelSource();}
    else image.src=src;
   }catch{finish(Error('图片暂时无法加载，请重试'));}
   });
   checkCurrent();const width=image.naturalWidth||image.width,height=image.naturalHeight||image.height;
   if(!width||!height)throw Error('拼图图片没有有效尺寸');
   const crop=pictureCrop(width,height,this.board.width,this.board.height);
   picture=this.platform.createCanvas();picture.width=Math.max(1,Math.round(crop.width));picture.height=Math.max(1,Math.round(crop.height));
   picture.getContext('2d')!.drawImage(image,crop.x,crop.y,crop.width,crop.height,0,0,picture.width,picture.height);
   this.preparation={phase:'preparing',completed:0,total:this.pieces.length};this.changed();await yieldPreparation();checkCurrent();
   const prepared=await this.makeAtlas(picture,checkCurrent,yieldPreparation);checkCurrent();
   const gray=this.variant?.kind==='fade'?await this.makeGrayAtlas(prepared.atlas,checkCurrent,yieldPreparation):null;checkCurrent();
   const previous=this.picture;this.releaseTrayTiles();this.picture=picture;this.atlas=prepared.atlas;this.grayAtlas=gray;this.tile=prepared.tile;this.ready=true;committed=true;
   previous.width=previous.height=1;this.preparation={phase:'ready',completed:this.pieces.length,total:this.pieces.length};this.changed();
  }finally{
   if(this.cancelImage===cancel)this.cancelImage=null;
   if(picture&&!committed)picture.width=picture.height=1;
  }
 }
 private async makeAtlas(picture:HTMLCanvasElement,checkCurrent:()=>void,yieldPreparation:()=>Promise<void>){
  // Match the original mobile paper finish: a soft contact shadow and fine
  // inner edge, without adding the heavy bevel that was removed from B2.
  const w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,unit=Math.min(w,h),edge=Math.max(.45,Math.min(1.25,unit*.012)),blur=Math.max(2,Math.min(5,unit*.055)),offsetY=Math.max(1,Math.min(3,unit*.028));
  const pad=unit*.26+1+Math.ceil(blur*3+offsetY+edge*2),columns=Math.ceil(Math.sqrt(this.pieces.length)),atlasRows=Math.ceil(this.pieces.length/columns);
  const maxTileW=Math.max(1,Math.floor(ATLAS_MAX_SIDE/columns)),maxTileH=Math.max(1,Math.floor(ATLAS_MAX_SIDE/atlasRows));
  const nativeScale=Math.max(picture.width/this.board.width,picture.height/this.board.height);
  const budgetScale=Math.sqrt(ATLAS_PIXEL_BUDGET/(this.pieces.length*(w+2*pad)*(h+2*pad)));
  const textureScale=Math.min(maxTileW/(w+2*pad),maxTileH/(h+2*pad))*(1-1e-9);
  const scale=Math.min(ATLAS_MAX_SCALE,Math.max(ATLAS_MIN_TARGET_SCALE,nativeScale),budgetScale,textureScale);
  const tileW=Math.min(maxTileW,Math.max(1,Math.ceil((w+2*pad)*scale))),tileH=Math.min(maxTileH,Math.max(1,Math.ceil((h+2*pad)*scale)));
  const atlas=this.platform.createCanvas();atlas.width=tileW*columns;atlas.height=tileH*atlasRows;const c=atlas.getContext('2d')!;
  c.imageSmoothingEnabled=true;c.imageSmoothingQuality='high';
  try{let completed=0;
  while(completed<this.pieces.length){
   checkCurrent();const started=Date.now();let batch=0;
   do{const piece=this.pieces[completed];
   c.save();c.translate((piece.id%columns)*tileW,Math.floor(piece.id/columns)*tileH);c.beginPath();c.rect(0,0,tileW,tileH);c.clip();c.scale(scale,scale);c.translate(pad,pad);this.paintPiece(c,piece.id,picture,scale);c.restore();
   completed++;batch++;
   }while(completed<this.pieces.length&&batch<16&&Date.now()-started<6);
   checkCurrent();this.preparation={phase:'preparing',completed,total:this.pieces.length};this.changed();
   if(completed<this.pieces.length)await yieldPreparation();
  }
  checkCurrent();return{atlas,tile:{w:tileW,h:tileH,pad,columns,scale}};
  }catch(error){atlas.width=atlas.height=1;throw error;}
 }
 /** Paints one piece's clipped picture and inner paper rim without the drop shadow.
  * Used by paintPiece and by high-zoom crisp overpaint over the pre-baked atlas shadow. */
 private paintPieceBody(c:CanvasRenderingContext2D,id:number,picture:HTMLCanvasElement,highQuality=false,trace=true){
  const w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,unit=Math.min(w,h),edge=Math.max(.45,Math.min(1.25,unit*.012));
  if(trace)tracePuzzlePath(c,this.paths[id]);
  c.save();c.clip();
  if(highQuality){c.imageSmoothingEnabled=true;c.imageSmoothingQuality='high';}
  drawPiecePicture(c,picture,this.pieces[id],this.state.cols,this.state.rows,this.board.width,this.board.height);c.lineJoin='round';c.strokeStyle='#855348bd';c.lineWidth=edge*2.4;c.stroke();
  const light=c.createLinearGradient(0,-h*.2,w*.35,h*1.15);if(typeof light?.addColorStop==='function'){light.addColorStop(0,'#fffbe8e8');light.addColorStop(.3,'#fff8dec2');light.addColorStop(.58,'#fff8de32');light.addColorStop(1,'#77513f4d');c.strokeStyle=light;}else c.strokeStyle='#fff8dec2';c.lineWidth=edge*1.2;c.stroke();c.restore();
 }
 /** Paints one piece with its paper finish (contact shadow, picture, inner edge) on a context already scaled by `scale`
  * and moved to the piece's corner. The atlas and the tray pictures share it. */
 private paintPiece(c:CanvasRenderingContext2D,id:number,picture:HTMLCanvasElement,scale:number){
  const w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,unit=Math.min(w,h),blur=Math.max(2,Math.min(5,unit*.055)),offsetX=Math.max(.35,Math.min(1,unit*.01)),offsetY=Math.max(1,Math.min(3,unit*.028));
  tracePuzzlePath(c,this.paths[id]);
  c.save();c.fillStyle='#b89573';c.shadowColor='#5a321f80';c.shadowBlur=blur*scale;c.shadowOffsetX=offsetX*scale;c.shadowOffsetY=offsetY*scale;c.fill();c.restore();
  this.paintPieceBody(c,id,picture,false,false);
 }
 private trayClock(){return typeof performance!=='undefined'&&typeof performance.now==='function'?performance.now():Date.now();}
 /** A tray picture of one piece with its tabs, `width` device pixels wide, painted from the full picture. Atlas tiles of
  * big puzzles are small, and the tray enlarged them into a blur. Kept per size; the oldest are dropped first. */
 private trayTile(id:number,width:number,budget?:TrayTileBudget){
  // Most recently drawn last, so the page on screen is never what gets dropped.
  const key=id+':'+width,cached=this.trayTiles.get(key);this.trayTileUsed.set(key,this.trayDraws);if(cached){this.trayTiles.delete(key);this.trayTiles.set(key,cached);return cached;}if(!this.ready)return null;
  if(budget?.deferOnly)return null;
  if(budget&&budget.count>0&&this.trayClock()-budget.start>=TRAY_TILE_BAKE_MS){budget.deferred=true;return null;}
  if(budget)budget.count++;
  const w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,m=Math.min(w,h)*TRAY_TAB_MARGIN,k=width/(w+2*m),canvas=this.platform.createCanvas();
  canvas.width=Math.max(1,width);canvas.height=Math.max(1,Math.round((h+2*m)*k));const c=canvas.getContext('2d');if(!c)return null;
  c.imageSmoothingEnabled=true;c.imageSmoothingQuality='high';c.scale(k,k);c.translate(m,m);this.paintPiece(c,id,this.picture,k);
  this.trayTiles.set(key,canvas);this.trayTileBytes+=canvas.width*canvas.height*4;
  while(this.trayTiles.size>1&&(this.trayTiles.size>TRAY_TILE_CACHE||this.trayTileBytes>TRAY_TILE_BYTES)){const oldest=this.trayTiles.keys().next().value as string;if(this.trayTileUsed.get(oldest)===this.trayDraws)break;const tile=this.trayTiles.get(oldest);if(tile){this.trayTileBytes-=tile.width*tile.height*4;tile.width=tile.height=1;}this.trayTiles.delete(oldest);this.trayTileUsed.delete(oldest);}
  return canvas;
 }
 private releaseTrayTiles(){for(const tile of this.trayTiles.values())tile.width=tile.height=1;this.trayTiles.clear();this.trayTileUsed.clear();this.trayTileBytes=0;}
 private releaseTraySurface(){if(this.traySurface){this.traySurface.canvas.width=this.traySurface.canvas.height=1;this.traySurface=null;}}
 private releasePreviewThumb(){if(this.previewThumbCache){this.previewThumbCache.canvas.width=this.previewThumbCache.canvas.height=1;this.previewThumbCache=null;}}
 /** Cache the tiny corner 原图 thumbnail at exact backing pixels so 60fps cursor frames avoid downsampling 2K+ pictures. */
 private cachedPreviewThumb(ctx:CanvasRenderingContext2D,width:number,height:number):HTMLCanvasElement|null{
  if(!this.ready||typeof ctx.getTransform!=='function'||typeof ctx.setTransform!=='function')return null;
  const t=ctx.getTransform();
  if(!t||t.b!==0||t.c!==0||!Number.isFinite(t.a)||!Number.isFinite(t.d)||t.a<=0||t.d<=0)return null;
  const cw=Math.max(1,Math.min(1024,Math.round(width*t.a))),ch=Math.max(1,Math.min(1024,Math.round(height*t.d)));
  if(this.picture.width*this.picture.height<=cw*ch*2)return null;
  const key=`${this.imageSerial}|${cw}x${ch}`;
  if(this.previewThumbCache?.key===key)return this.previewThumbCache.canvas;
  try{
   const canvas=this.previewThumbCache?.canvas??this.platform.createCanvas();
   if(canvas.width!==cw)canvas.width=cw;
   if(canvas.height!==ch)canvas.height=ch;
   const c=canvas.getContext('2d');if(!c)return null;
   c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,cw,ch);
   c.imageSmoothingEnabled=true;c.imageSmoothingQuality='high';
   c.drawImage(this.picture,0,0,cw,ch);
   this.previewThumbCache={canvas,key};return canvas;
  }catch{this.releasePreviewThumb();return null;}
 }
 /** The faded copy of the piece atlas, made once in bands of pixels so a low-end phone keeps answering (no ctx.filter:
  * older Android WebViews ignore it). Null when the pixels cannot be read: the level then plays in colour. */
 private async makeGrayAtlas(atlas:HTMLCanvasElement,checkCurrent:()=>void,yieldPreparation:()=>Promise<void>){
  let gray:HTMLCanvasElement|null=null;
  try{
   gray=this.platform.createCanvas();gray.width=atlas.width;gray.height=atlas.height;const c=gray.getContext('2d');
   if(!c||typeof c.getImageData!=='function'||typeof c.putImageData!=='function')throw Error('No pixel access');
   c.drawImage(atlas,0,0);const band=Math.max(1,Math.floor(262144/Math.max(1,gray.width)));
   for(let y=0;y<gray.height;y+=band){
    checkCurrent();const rows=Math.min(band,gray.height-y),image=c.getImageData(0,y,gray.width,rows);if(!image||!image.data)throw Error('No pixel access');
    fadePixels(image.data);c.putImageData(image,0,y);if(y+band<gray.height)await yieldPreparation();
   }
   return gray;
  }catch(error){if(gray)gray.width=gray.height=1;if((error as {code?:string})?.code==='IMAGE_LOAD_CANCELLED')throw error;return null;}
 }
 private releaseGrayAtlas(){if(this.grayAtlas)this.grayAtlas.width=this.grayAtlas.height=1;this.grayAtlas=null;}
 /** Reuse the image already decoded for this puzzle, including its actual crop.
  * Completion must not depend on a second network request or image decode. */
 get comicPicture(){return !this.destroyed&&this.ready?this.picture:null;}
 drawCompletedPicture(ctx:CanvasRenderingContext2D,rect:Rect){
  if(this.destroyed||!this.ready||rect.w<=0||rect.h<=0)return false;
  const scale=Math.min(rect.w/this.board.width,rect.h/this.board.height),width=this.board.width*scale,height=this.board.height*scale;
  ctx.save();ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(this.picture,rect.x+(rect.w-width)/2,rect.y+(rect.h-height)/2,width,height);ctx.restore();return true;
 }
 setRect(rect:Rect){
  if(rect.w<1||rect.h<1)return;const old=this.rect;if(old.x===rect.x&&old.y===rect.y&&old.w===rect.w&&old.h===rect.h)return;this.rect={...rect};
  this.releaseSurfaceBuffer();this.releasePaperSurface();
  if(!old.w||!old.h)this.fit();else{this.camera.x+=(rect.w-old.w)/2;this.camera.y+=(rect.h-old.h)/2;this.changed();}
 }
 fit(completed=false,insets:{top?:number;right?:number;bottom?:number;left?:number}={}){this.cancelInput(true);const complete=completed||this.state.groups.every(g=>g.locked),bounds=complete?this.board:worldFor(this.state),left=Math.max(0,insets.left??0),top=Math.max(0,insets.top??0),width=Math.max(1,this.rect.w-left-Math.max(0,insets.right??0)),height=Math.max(1,this.rect.h-top-Math.max(0,insets.bottom??72)),z=Math.min(width/bounds.width,height/bounds.height)*(complete?.76:.94);this.camera={x:left+(width-bounds.width*z)/2-bounds.x*z,y:top+(height-bounds.height*z)/2-bounds.y*z,z:Math.max(.08,z)};this.changed();}
 /** Start with the complete target and scattered pieces visible. The previous
  * density-first crop could put half the target outside a phone's viewport.
  * Only the camera changes; pinch and the optional tray still provide close-up play. */
 openMobileView(insets:{bottom?:number}={}){
  if(!this.rect.w||!this.rect.h)return;this.cancelInput(true);
  const bottom=Math.max(0,insets.bottom??72),availableHeight=Math.max(1,this.rect.h-bottom);
  if(this.state.groups.every(g=>g.locked)){this.fit(true,{bottom});return;}
  const w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,pad=Math.max(Math.min(w,h)*.27,this.tile.pad);
  let left=this.board.x,right=this.board.x+this.board.width,top=this.board.y,bottomEdge=this.board.y+this.board.height;
  for(const group of this.state.groups)for(const id of group.pieces){const piece=this.pieces[id],x=this.board.x+piece.col*w+group.dx,y=this.board.y+piece.row*h+group.dy;left=Math.min(left,x-pad);right=Math.max(right,x+w+pad);top=Math.min(top,y-pad);bottomEdge=Math.max(bottomEdge,y+h+pad);}
  const margin=Math.min(12,this.rect.w*.05,availableHeight*.05),width=right-left,height=bottomEdge-top,z=Math.max(.001,Math.min(5,(this.rect.w-2*margin)/width,(availableHeight-2*margin)/height));
  this.camera={x:(this.rect.w-width*z)/2-left*z,y:(availableHeight-height*z)/2-top*z,z};this.changed();
 }
 focusMobilePiece(pieceId:number,bottomInset=this.tray&&!this.trayFloating?this.rect.y+this.rect.h-this.viewBottom():this.tray?12:72){
  const group=this.state.groups.find(g=>!g.locked&&g.pieces.includes(pieceId)),piece=this.pieces[pieceId];if(!group||!piece)return false;
  const w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,z=Math.min(5,Math.max(this.camera.z,54/Math.min(w,h)));
  this.focusedPiece=pieceId;
  let screenX=this.rect.w/2,screenY=Math.max(48,this.rect.h-bottomInset)/2;
  if(this.trayFloating){
   const box=this.trayLayout(true).r,rx=box.x-this.rect.x,ry=box.y-this.rect.y,pad=16;
   if(screenX>=rx-pad&&screenX<=rx+box.w+pad&&screenY>=ry-pad&&screenY<=ry+box.h+pad){
    const topClear=Math.max(8,this.previewTopInset),above=ry-topClear,below=this.rect.h-8-(ry+box.h),left=rx-8,right=this.rect.w-8-(rx+box.w);
    const best=Math.max(above,below,left,right);
    if(best===left&&left>=48)screenX=8+left/2;
    else if(best===right&&right>=48)screenX=rx+box.w+right/2;
    else if(best===above&&above>=48)screenY=topClear+above/2;
    else if(below>=48)screenY=ry+box.h+below/2;
   }
  }
  this.camera={x:screenX-(this.board.x+(piece.col+.5)*w+group.dx)*z,y:screenY-(this.board.y+(piece.row+.5)*h+group.dy)*z,z};
  this.releaseSurfaceBuffer();this.minimapCache=null;this.changed();return true;
 }
 zoom(factor:number){if(!Number.isFinite(factor)||factor<=0)return;const center={x:this.rect.w/2,y:this.rect.h/2};this.zoomAt(center,Math.min(5,Math.max(.08,this.camera.z*factor)));this.changed();}
 private zoomAt(center:{x:number;y:number},z:number){const wx=(center.x-this.camera.x)/this.camera.z,wy=(center.y-this.camera.y)/this.camera.z;this.camera={x:center.x-wx*z,y:center.y-wy*z,z};}
 private local(p:Point){return{x:p.x-this.rect.x,y:p.y-this.rect.y};}
 private world(p:Point){const v=this.local(p);return{x:(v.x-this.camera.x)/this.camera.z,y:(v.y-this.camera.y)/this.camera.z};}
 screenToWorld(point:CursorPoint){return cursorWorld(point,{left:this.rect.x,top:this.rect.y,width:this.rect.w,height:this.rect.h},this.camera,worldFor(this.state));}
 worldToScreen(point:CursorPoint){const result=cursorScreen(point,this.camera);return{x:result.x+this.rect.x,y:result.y+this.rect.y};}
 setCursors(cursors:SharedCursor[]){
  if(this.destroyed)return;const present=new Set<string>();let changed=false;
  for(const cursor of cursors){
   if(!Number.isFinite(cursor.x)||!Number.isFinite(cursor.y)||!Number.isFinite(cursor.updatedAt)||typeof cursor.playerId!=='string')continue;
   present.add(cursor.playerId);const previous=this.cursors.get(cursor.playerId),old=previous?.value,a=old?.decoration,b=cursor.decoration;
   if(!old||old.x!==cursor.x||old.y!==cursor.y||old.name!==cursor.name||old.color!==cursor.color||(old.badge??null)!==(cursor.badge??null)||(old.cursorStyle??null)!==(cursor.cursorStyle??null)||(old.level??0)!==(cursor.level??0)||a?.id!==b?.id||a?.title!==b?.title||a?.artKey!==b?.artKey||a?.color!==b?.color||a?.kind!==b?.kind)changed=true;
   if(previous){previous.value=cursor;if(Math.hypot(previous.x-cursor.x,previous.y-cursor.y)<=.08){previous.x=cursor.x;previous.y=cursor.y;}}else this.cursors.set(cursor.playerId,{value:cursor,x:cursor.x,y:cursor.y});
  }
  for(const id of this.cursors.keys())if(!present.has(id)){this.cursors.delete(id);changed=true;}
  if(changed){this.changed();this.animateFeedback();}
 }
 private publishCursor(point:Point|null){
  // Keep the last valid room position until this board is destroyed. Pointer
  // cancellation only releases a drag; it does not mean the player left.
  const world=point?this.screenToWorld(point):null;if(!world||!point)return;
  this.ownPoint=this.world(point);this.onCursor?.(world);
 }
 /** Turns this table into a 回忆变奏关. Call before the room attaches: a wind room restores its tilts and kept
  * positions from the device (or seeds them from the room id), and drops what no longer fits the room's state. */
 setVariant(variant:BoardVariant|null){
  this.variant=variant;this.rot.clear();this.turning.clear();this.colorAt.clear();this.kept.clear();this.selected=null;this.clearSettles();
  for(const group of this.state.groups)if(!this.roomOffsets.has(group.id))this.roomOffsets.set(group.id,{dx:group.dx,dy:group.dy});
  if(variant?.kind==='wind'){
   const singles=this.state.groups.filter(g=>!g.locked&&g.pieces.length===1);let save=null;
   try{save=readWindSave(this.platform.storage?.get(windStorageKey(variant.roomId))??null);}catch{}
   if(save){for(const group of singles){const id=group.pieces[0],q=save.rot.get(id),keep=save.pos.get(group.id);if(q)this.rot.set(id,q);if(keep&&this.sameOffset(group,keep.bx,keep.by)){this.kept.set(group.id,keep);group.dx=keep.dx;group.dy=keep.dy;}}}
   else if(!this.state.groups.every(g=>g.locked))seededTilts(variant.roomId,singles.map(g=>g.pieces[0]),variant.share).forEach((q,id)=>this.rot.set(id,q));
   this.saveWind();
  }
  if(variant?.kind!=='fade')this.releaseGrayAtlas();
  else if(this.ready&&this.atlas&&!this.grayAtlas){
   // Set after the picture was prepared: fade it now, in the same bands.
   const serial=this.imageSerial,cancelled=()=>{if(serial!==this.imageSerial||this.destroyed||this.variant!==variant)throw Object.assign(Error('已切换拼图图片'),{code:'IMAGE_LOAD_CANCELLED'});};
   void this.makeGrayAtlas(this.atlas,cancelled,()=>new Promise<void>(resolve=>setTimeout(resolve,0))).then(gray=>{if(!gray)return;if(serial===this.imageSerial&&!this.destroyed&&this.variant===variant){this.grayAtlas=gray;this.changed();}else gray.width=gray.height=1;}).catch(()=>{});
  }
  this.releaseGestureSurface();this.releaseDragSurface();this.releaseIdleSurface();this.changed();
 }
 /** Another player joined: the level carries on as a normal one. Every piece turns upright, and pieces kept
  * where the player put them are dropped there for the room. */
 suspendVariant(){
  const variant=this.variant;if(!variant)return;
  if(this.drag?.local)this.cancelInput(true);
  this.variant=null;this.rot.clear();this.turning.clear();this.colorAt.clear();this.selected=null;this.rotateRect=null;this.rotateTouch=null;this.releaseGrayAtlas();
  if(variant.kind==='wind'){this.saveWindTo(variant.roomId);for(const id of this.kept.keys())this.queueSettle(id,0);}
  this.releaseGestureSurface();this.releaseDragSurface();this.releaseIdleSurface();this.changed();
 }
 get variantKind(){return this.variant?.kind??null;}
 private sameOffset(group:{dx:number;dy:number},dx:number,dy:number){return Math.abs(group.dx-dx)<.01&&Math.abs(group.dy-dy)<.01;}
 private saveWind(){if(this.variant?.kind==='wind')this.saveWindTo(this.variant.roomId);}
 private saveWindTo(roomId:string){
  const key=windStorageKey(roomId);
  try{if(this.state.groups.every(g=>g.locked))this.platform.storage?.remove(key);else this.platform.storage?.set(key,writeWindSave({rot:this.rot,pos:this.kept}));}catch{}
 }
 /** Quarter turns of a piece lying alone, else 0: a joined or placed piece is always upright. */
 private turnsOf(group:Group){return this.variant?.kind==='wind'&&!group.locked&&group.pieces.length===1?this.rot.get(group.pieces[0])??0:0;}
 private tilted(group:Group){return this.turnsOf(group)!==0;}
 private rotatable(group:Group|undefined):group is Group{return !!group&&this.variant?.kind==='wind'&&!group.locked&&group.pieces.length===1&&!this.owners[group.id];}
 /** The drawn angle of a piece in degrees, following a running turn. */
 private angleOf(id:number,now:number){
  const turn=this.turning.get(id);
  if(turn){const k=(now-turn.at)/TURN_MS;if(k<1)return turn.from+(turn.to-turn.from)*(1-(1-k)*(1-k));this.turning.delete(id);}
  return (this.rot.get(id)??0)*90;
 }
 /** 1 = drawn grey, 0 = in colour, between = regaining its colour. */
 private fadeOf(group:Group,id:number,now:number){
  if(this.variant?.kind!=='fade'||!this.grayAtlas)return 0;
  if(!group.locked&&group.pieces.length===1)return 1;
  const at=this.colorAt.get(id);if(at===undefined)return 0;
  const k=(now-at)/FADE_IN_MS;if(k>=1){this.colorAt.delete(id);return 0;}return 1-Math.max(0,k);
 }
 private variantAnimating(now:number){
  for(const turn of this.turning.values())if(now-turn.at<TURN_MS)return true;
  for(const at of this.colorAt.values())if(now-at<FADE_IN_MS)return true;
  return false;
 }
 /** What the cached surfaces must notice: tilts and the selection. */
 private variantKey(){if(!this.variant)return '';let key=this.variant.kind+(this.grayAtlas?'g':'')+':'+this.selected;this.rot.forEach((q,id)=>{key+=','+id+'='+q;});return key;}
 /** Groups the room has somewhere other than where they are drawn, at the room's own offsets, for the drop check. */
 private shadowOffsets(except?:number){
  const result=new Map<number,{dx:number;dy:number}>();
  for(const group of this.state.groups){if(group.id===except||group.locked)continue;const keep=this.kept.get(group.id);if(keep)result.set(group.id,{dx:keep.bx,dy:keep.by});else if(this.tilted(group))result.set(group.id,this.roomOffsets.get(group.id)??{dx:group.dx,dy:group.dy});}
  return result;
 }
 /** A tilted group stays where the player put it; the room keeps its own offset until the piece is upright. */
 private keepLocal(group:Group){
  const room=this.roomOffsets.get(group.id)??{dx:group.dx,dy:group.dy},old=this.kept.get(group.id),bx=old?old.bx:room.dx,by=old?old.by:room.dy;
  if(this.sameOffset(group,bx,by))this.kept.delete(group.id);else this.kept.set(group.id,{dx:group.dx,dy:group.dy,bx,by});
  this.saveWind();this.changed();
 }
 /** One press of 「旋转」 (or Space): the selected piece turns a quarter clockwise; once upright it is dropped where it lies. */
 rotateSelected(){const group=this.selected===null?undefined:this.state.groups.find(g=>g.id===this.selected);return this.rotateGroup(group);}
 private rotateGroup(group:Group|undefined){
  if(!this.rotatable(group)||this.drag?.id===group.id)return false;
  const id=group.pieces[0],q=this.rot.get(id)??0,next=(q+1)%4,now=Date.now();
  let from=this.angleOf(id,now);if(q===0&&from>180)from-=360;
  if(!reducedMotion())this.turning.set(id,{from,to:q*90+90,at:now});else this.turning.delete(id);
  if(next)this.rot.set(id,next);else this.rot.delete(id);
  this.saveWind();if(!next)this.queueSettle(group.id,TURN_MS+20);
  this.releaseGestureSurface();this.releaseDragSurface();this.changed();this.animateFeedback();return true;
 }
 /** Turns a tilted piece straight upright (the hint does this before pointing at it). */
 private uprightPiece(id:number){
  const group=this.state.groups.find(g=>g.pieces.length===1&&g.pieces[0]===id);if(!group||!this.tilted(group))return;
  const now=Date.now(),from=this.angleOf(id,now);if(!reducedMotion())this.turning.set(id,{from,to:360,at:now});
  this.rot.delete(id);this.saveWind();this.queueSettle(group.id,TURN_MS+20);
 }
 private clearSettles(){for(const timer of this.settleTimers.values())clearTimeout(timer);this.settleTimers.clear();this.settleTries.clear();}
 private queueSettle(id:number,delay:number){
  const old=this.settleTimers.get(id);if(old)clearTimeout(old);
  this.settleTimers.set(id,setTimeout(()=>{this.settleTimers.delete(id);void this.settleUpright(id);},delay));
 }
 /** An upright single piece just turned (or drawn where the room does not have it yet) is dropped where it lies, so
  * it can join and lock. Busy (another drop or drag being confirmed): it tries again shortly, a few times. */
 private async settleUpright(id:number){
  const group=this.state.groups.find(g=>g.id===id),network=this.network;
  if(this.destroyed||!group||group.locked||this.tilted(group)||this.drag?.id===id)return;
  const retry=()=>{const tries=(this.settleTries.get(id)??0)+1;this.settleTries.set(id,tries);if(tries<SETTLE_TRIES)this.queueSettle(id,SETTLE_RETRY_MS);};
  if(!network||!this.networkReady||!this.ready||this.owners[id]||network.canAcquire?.(id)===false){retry();return;}
  let held=false;
  try{held=await network.acquire(id);}catch{held=false;}
  if(!held){retry();return;}
  const now=this.state.groups.find(g=>g.id===id);
  if(this.destroyed||this.network!==network||!now||now.locked||this.tilted(now)||this.drag?.id===id){network.release(id);return;}
  this.settleTries.delete(id);this.commitDrop(now,{serial:++this.serial,live:true});this.changed();
 }
 private groupAt(p:Point){
  const world=this.world(p),w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,pad=Math.min(w,h)*.27;
  for(let i=this.state.groups.length-1;i>=0;i--){const group=this.state.groups[i];if(group.locked||!this.groupVisible(group))continue;
   for(const id of group.pieces){const piece=this.pieces[id];let x=world.x-this.board.x-piece.col*w-group.dx,y=world.y-this.board.y-piece.row*h-group.dy;
    // A turned piece is tested in its own upright frame.
    const angle=group.pieces.length===1?this.angleOf(id,Date.now()):0;if(angle){const a=-angle*Math.PI/180,u=x-w/2,v=y-h/2;x=w/2+u*Math.cos(a)-v*Math.sin(a);y=h/2+u*Math.sin(a)+v*Math.cos(a);}
    if(x < -pad||x>w+pad||y < -pad||y>h+pad)continue;if(this.polygons){if(inPolygon(this.polygons[id],x,y))return group;}else{tracePuzzlePath(this.hit,this.paths[id]);if(this.hit.isPointInPath(x,y))return group;}
   }
  }
  return null;
 }
 input(input:Input):boolean{
  if(this.destroyed||!this.rect.w)return false;
  if(input.type==='key'){
   if(input.key==='Escape'&&input.keyDown&&this.previewLarge){this.closePreviewZoom();return true;}
   if(input.key==='Escape'&&input.keyDown&&(this.pointers.size||this.trayTouch||this.thumbTouch)){this.cancelInput(true);return true;}
   // Space turns the selected piece (R is already 整理).
   if(input.key===' '&&input.keyDown&&this.variant?.kind==='wind'&&this.selected!==null&&!this.previewLarge){if(!input.repeat)this.rotateSelected();return true;}
   return false;
  }
  // Recover a lost lift from the next pointer list, including an ID reused for a new touch.
  const held=this.drag?.pointer;
  if(held!==undefined){
   const changed=input.changed.some(p=>p.id===held),present=input.points.some(p=>p.id===held);
   if(input.type==='cancel'||input.type==='down'&&(changed||!present)||input.type==='up'&&!changed&&!present){
    this.cancelInput(true);if(input.type!=='down')return true;
   }
  }
  if(input.type==='down')this.pruneStalePointers(input);
  if(input.type==='up')for(const p of input.changed){this.gripping.delete(p.id);if(!this.pointers.has(p.id))this.touchStarts.delete(p.id);}
  if(this.previewInput(input))return true;
  if(this.minimapTouch!==null&&this.minimapInput(input))return true;
  if(this.rotateTouch!==null&&this.rotateInput(input))return true;
  if(input.type==='wheel'){
   const p=input.changed[0],delta=input.deltaY??0;if(!p||!inside(p,this.rect)||!Number.isFinite(delta)||delta===0)return false;
   // A wheel gesture cannot move the camera underneath an acquired piece.
   if(this.pointers.size||this.trayTouch)return true;
   if(this.tray&&this.hitTraySurface(p,this.trayLayout(),false))return true;
   this.zoomAt(this.local(p),Math.min(5,Math.max(.08,this.camera.z*Math.exp(-Math.max(-1000,Math.min(1000,delta))*.0018))));this.publishCursor(p);this.changed();return true;
  }
  if(input.pan&&input.type==='down'&&this.tray&&input.changed.some(p=>this.hitTraySurface(p)))return true;
  if(this.trayInput(input)){this.publishCursor(null);return true;}
  if(this.minimapInput(input))return true;
  if(this.rotateInput(input))return true;
  if(input.type==='cancel'){const active=!!this.pointers.size;this.cancelInput(true);return active;}
  if(input.type==='down'){
   const trayShield=this.tray&&!this.activeTrayReturn()?this.trayLayout():null;
   const blockedByTray=(p:Point)=>!!trayShield&&this.hitTraySurface(p,trayShield);
   const now=Date.now(),added=input.changed.filter(p=>inside(p,this.rect)&&!blockedByTray(p)&&!this.pointers.has(p.id)&&!this.gripping.has(p.id));
   if(!added.length&&trayShield&&input.changed.some(blockedByTray))return true;
   for(const p of added){this.pointers.set(p.id,p);this.touchStarts.set(p.id,{x:p.x,y:p.y,at:now,moved:false});}
   if(!this.pointers.size)return false;
   if(this.drag&&this.pointers.has(this.drag.pointer)){
    // While a piece is held, one more finger pans; a third finger turns that pan into a pinch. Further fingers are ignored.
    const others=[...this.pointers.values()].filter(p=>p.id!==this.drag!.pointer);
    // Two fingers landing together mean zoom, even when the first one happened to land on a piece.
    if(others.length===1&&!this.drag.live&&now-this.drag.at<=PINCH_GRACE_MS){this.beginPinch();return true;}
    if(others.length&&!this.drag.live){this.drag.live=true;this.drag.offsetStartAt=now;if(!this.drag.offsetDone)this.animateFeedback();}
    if(others.length>=2){if(!this.pinch){this.pan=null;this.pinch=this.pinchBetween(others[0],others[1],true);}}
    else if(!this.pan||this.pan.pointer===this.drag.pointer){const p=added.find(p=>p.id!==this.drag!.pointer);if(p){const v=this.local(p);this.pan={pointer:p.id,x:v.x,y:v.y,cx:this.camera.x,cy:this.camera.y};}}
    this.publishCursor(this.dragCursorPoint(this.pointers.get(this.drag.pointer)??null));this.changed();return true;
   }
   if(this.pointers.size>=2){
    // A still thumb or palm already on the table must not turn this touch into a pinch: set it aside until it lifts.
    const grip=this.pointers.size===2&&added.length===1?[...this.pointers.keys()].find(id=>id!==added[0].id&&this.gripFinger(id,now)):undefined;
    if(grip===undefined){this.beginPinch();return true;}
    this.pointers.delete(grip);this.gripping.add(grip);this.pan=null;this.lockedTouch=null;
   }
   const p=[...this.pointers.values()][0],world=this.world(p),locked=this.viewLocked&&!input.pan,group=input.pan?null:this.groupAt(p)??(locked?this.groupNear(p):null);
   this.publishCursor(p);
   if(group&&this.ready&&this.network&&this.networkReady){
    const refusal=this.holdRefusal(group);if(refusal){this.tell(refusal);return true;}
    this.startDrag(group,p,world,now,false,this.isTouchPointer(input),false);
   }else if(locked)this.lockedTouch={id:p.id,x:p.x,y:p.y};
   else{const v=this.local(p);this.pan={pointer:p.id,x:v.x,y:v.y,cx:this.camera.x,cy:this.camera.y};}
   this.changed();return true;
  }
  if(!this.pointers.size){if(input.type==='move'){const p=input.changed[0]??input.points[0];this.publishCursor(p&&inside(p,this.rect)?p:null);this.changed();}return false;}
  if(input.type==='move'){
   const now=Date.now();
   for(const p of input.points)if(this.pointers.has(p.id)){this.pointers.set(p.id,p);if(this.drag?.pointer===p.id)this.drag.lastInputAt=now;const s=this.touchStarts.get(p.id);if(s&&!s.moved&&Math.hypot(p.x-s.x,p.y-s.y)>=DRAG_SLOP)s.moved=true;}
   // The first swipe on a locked table explains why the view stays put.
   const held=this.lockedTouch&&this.pointers.get(this.lockedTouch.id);if(held&&!this.lockTold&&Math.hypot(held.x-this.lockedTouch!.x,held.y-this.lockedTouch!.y)>=DRAG_SLOP*2){this.lockTold=true;this.tell('画面已锁定：双指可移动和缩放，点锁可解开');}
   const a=this.pinch&&this.pointers.get(this.pinch.a),b=this.pinch&&this.pointers.get(this.pinch.b);
   if(this.pinch&&a&&b){const center={x:(a.x+b.x)/2-this.rect.x,y:(a.y+b.y)/2-this.rect.y},z=Math.min(5,Math.max(.08,this.pinch.zoom*Math.hypot(a.x-b.x,a.y-b.y)/this.pinch.distance));this.camera={x:center.x-this.pinch.worldX*z,y:center.y-this.pinch.worldY*z,z};}
   else if(this.pan){const p=this.pointers.get(this.pan.pointer);if(p){const v=this.local(p);this.camera.x=this.pan.cx+v.x-this.pan.x;this.camera.y=this.pan.cy+v.y-this.pan.y;}}
   // The held piece follows its finger (plus optional touch clearance offset) after camera moves.
   if(this.drag){const p=this.pointers.get(this.drag.pointer);if(p&&!this.drag.live&&Math.hypot(p.x-this.drag.sx,p.y-this.drag.sy)>=DRAG_SLOP){this.drag.live=true;this.drag.offsetStartAt=now;if(!this.drag.offsetDone)this.animateFeedback();}if(p&&this.drag.live)this.applyDragPosition(now);}
   if(this.drag)this.publishCursor(this.dragCursorPoint(this.pointers.get(this.drag.pointer)??null));else if(this.pointers.size===1)this.publishCursor([...this.pointers.values()][0]);else this.publishCursor(null);this.changed();return true;
  }
  if(input.type==='up'){
   if(!input.changed.some(p=>this.pointers.has(p.id))&&input.points.length>0)return true;
   let dropCursor:Point|null=null;
   if(this.drag&&input.changed.some(p=>p.id===this.drag!.pointer)){
    const drag=this.drag,group=this.state.groups.find(g=>g.id===drag.id),ret=this.activeTrayReturn(),lift=input.changed.find(p=>p.id===drag.pointer)!;
    dropCursor=this.dragCursorPoint(lift);
    // Let go inside (or swiped below for docked tray) the return zone: stow back into the tray without drop assist.
    const back=!!ret&&ret.id===drag.id&&this.inTrayReturnZone(lift);
    if(!group||group.locked)this.endDrag();
    else{
     this.trayDrag=null;this.clearDrag();
     if(back){this.stowToTray(group);dropCursor=lift;moveGroup(this.state,group.id,ret!.ox,ret!.oy);this.commitDrop(group,{serial:drag.serial,live:false,local:drag.local});}
     else{if(drag.live)this.stageOnTable(group);this.commitDrop(group,drag);}
    }
    this.releaseDragSurface();
   }
   // A tap on empty table puts the selected piece down (its 「旋转」 button goes away).
   if(this.selected!==null&&!this.pinch&&input.changed.some(p=>(this.pan?.pointer===p.id||this.lockedTouch?.id===p.id)&&this.touchStarts.get(p.id)?.moved===false))this.selected=null;
   const heldPinch=!!this.pinch?.held;for(const p of input.changed){this.pointers.delete(p.id);this.touchStarts.delete(p.id);}this.pan=null;this.pinch=null;this.lockedTouch=null;
   // A pinch begun while holding keeps zooming on two remaining fingers; otherwise one remaining finger pans.
   if(this.pointers.size){const others=[...this.pointers.values()].filter(p=>p.id!==this.drag?.pointer),p=others[0];if(heldPinch&&others.length>=2)this.pinch=this.pinchBetween(others[0],others[1],!!this.drag);else if(p){const v=this.local(p);this.pan={pointer:p.id,x:v.x,y:v.y,cx:this.camera.x,cy:this.camera.y};}}else this.releaseGestureSurface();
   // A release outside the board retains the last valid room position.
   const point=this.drag?this.dragCursorPoint(this.pointers.get(this.drag.pointer)??null):this.pointers.size===1?[...this.pointers.values()][0]:this.pointers.size===0?(dropCursor??input.changed[0]):null;
   this.publishCursor(point&&inside(point,this.rect)?point:null);this.changed();return true;
  }
  return false;
 }
 /** Why this group cannot be picked up right now, or null when it can. */
 private holdRefusal(group:Group){
  if(this.owners[group.id])return `${this.owners[group.id].name} 正在移动这组拼块`;
  if(!this.tilted(group)&&this.network?.canAcquire?.(group.id)===false)return '正在同步拼块位置，请稍候';
  return null;
 }
 private isTouchPointer(input:Input){
  if(input.pointerKind==='touch')return true;
  if(input.pointerKind==='mouse'||input.pointerKind==='pen')return false;
  return this.platform.config?.id!=='web'&&this.platform.tapPcHost?.()!==true;
 }
 private dragScreenOffset(drag:Drag,p:Point,now:number){
  if(!drag.touch||this.dragOffset.direction==='off')return {x:0,y:0};
  const group=this.state.groups.find(g=>g.id===drag.id);if(!group)return {x:0,y:0};
  const t=drag.fromTray?1:Math.max(0,Math.min(1,(now-drag.offsetStartAt)/DRAG_OFFSET_RAMP_MS));
  if(t>=1)drag.offsetDone=true;
  const ramp=1-(1-t)**3;
  return computeDragOffsetScreen(this.dragOffset,{pieceCount:group.pieces.length,pointer:p,bounds:this.rect,ramp});
 }
 private applyDragPosition(now:number){
  const drag=this.drag;if(!drag||!drag.live)return false;
  const p=this.pointers.get(drag.pointer);if(!p)return false;
  const offset=this.dragScreenOffset(drag,p,now);
  drag.ox=offset.x;drag.oy=offset.y;
  const v=this.world({id:p.id,x:p.x+offset.x,y:p.y+offset.y}),dx=drag.dx+v.x-drag.x,dy=drag.dy+v.y-drag.y;
  moveGroup(this.state,drag.id,dx,dy);
  if(!drag.local)this.network?.move(drag.id,dx,dy);
  return true;
 }
 private dragCursorPoint(p:Point|null){
  if(!p||!this.drag||!this.drag.live||(!this.drag.ox&&!this.drag.oy))return p;
  return {id:p.id,x:p.x+this.drag.ox,y:p.y+this.drag.oy};
 }
 /** Holds a group under finger p and asks the room for it. A refused claim puts it back where the room has it. */
 private startDrag(group:Group,p:Point,world:{x:number;y:number},now:number,live:boolean,touch=false,fromTray=false,initialOffset:{x:number;y:number}={x:0,y:0}){
  // A tilted piece moves on this device only: the room hears of it once it is upright.
  const network=this.network!,serial=++this.serial,local=this.tilted(group),offsetDone=fromTray||!touch||this.dragOffset.direction==='off'||group.pieces.length>=7;
  this.drag={id:group.id,pointer:p.id,x:world.x,y:world.y,dx:group.dx,dy:group.dy,serial,sx:p.x,sy:p.y,live,at:now,lastInputAt:now,local,touch,fromTray,offsetStartAt:now,offsetDone,ox:initialOffset.x,oy:initialOffset.y};raiseGroup(this.state,group.id);
  this.watchDragInput();
  if(this.variant?.kind==='wind'&&group.pieces.length===1)this.selected=group.id;
  const settle=this.settleTimers.get(group.id);if(settle){clearTimeout(settle);this.settleTimers.delete(group.id);}
  if(local)return;
  this.mergeLog.hold(group.id,{player:SELF_HOLDER,name:this.selfPlayer?.name??'我',color:this.selfPlayer?.color??'#f08aa6'});
  void network.acquire(group.id).then(ok=>{if(!ok&&this.drag?.serial===serial){this.cancelNetworkDrag(group.id);this.tell('这组拼块没能确认，已恢复服务器位置');}}).catch(()=>{if(this.drag?.serial===serial)this.cancelNetworkDrag(group.id);});
 }
 /** A tray cell dragged past DRAG_SLOP: the group leaves its spot and is held with the cell's piece centred under the finger (plus touch offset). */
 private beginTrayDrag(id:number,p:Point,touch=false){
  const group=this.state.groups.find(g=>g.id===id&&!g.locked);
  if(!group){this.tell('这块刚被拼好，请选择其他碎片');return;}
  if(!this.ready||!this.network||!this.networkReady)return;
  const refusal=this.holdRefusal(group);if(refusal){this.tell(refusal);return;}
  const piece=this.pieces[group.pieces[0]],w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,now=Date.now();
  const offset=touch&&this.dragOffset.direction!=='off'?computeDragOffsetScreen(this.dragOffset,{pieceCount:group.pieces.length,pointer:p,bounds:this.rect,ramp:1}):{x:0,y:0};
  const world=this.world({id:p.id,x:p.x+offset.x,y:p.y+offset.y});
  const dx=world.x-this.board.x-(piece.col+.5)*w,dy=world.y-this.board.y-(piece.row+.5)*h;
  this.trayDrag={id:group.id,pointer:p.id,ox:group.dx,oy:group.dy};this.pointers.set(p.id,p);this.touchStarts.set(p.id,{x:p.x,y:p.y,at:now,moved:true});
  moveGroup(this.state,group.id,dx,dy);this.startDrag(group,p,world,now,true,touch,true,offset);if(!this.drag?.local)this.network.move(group.id,dx,dy);this.publishCursor(this.dragCursorPoint(p));
 }
 private beginPinch(){
  this.releaseDragSurface();
  this.endDrag();this.pan=null;this.lockedTouch=null;
  const[a,b]=[...this.pointers.values()];this.pinch=this.pinchBetween(a,b,false);this.publishCursor(null);this.changed();
 }
 private pinchBetween(a:Point,b:Point,held:boolean):Pinch{const world=this.world({id:-1,x:(a.x+b.x)/2,y:(a.y+b.y)/2});return{a:a.id,b:b.id,distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),zoom:this.camera.z,worldX:world.x,worldY:world.y,held};}
 private watchDragInput(){
  const drag=this.drag;if(!drag)return;
  const remaining=DRAG_IDLE_MS-(Date.now()-drag.lastInputAt);
  if(remaining<=0){this.cancelInput(true);return;}
  this.dragIdleTimer=setTimeout(()=>{this.dragIdleTimer=null;this.watchDragInput();},remaining);
 }
 private clearDrag(){
  this.drag=null;
  if(this.dragIdleTimer!==null)clearTimeout(this.dragIdleTimer);
  this.dragIdleTimer=null;
 }
 /** Ends the held group. A moved group is dropped where it lies: when the WebView cancels the touch
  * instead of reporting the lift (or a modal, resize or pinch ends it), the piece must not stay drawn
  * on its spot while the room never hears of it. An unmoved group is only released. */
 private endDrag(){const drag=this.drag;if(!drag)return;this.clearDrag();this.trayDrag=null;++this.serial;this.mergeLog.release(drag.id,Date.now());const group=this.state.groups.find(g=>g.id===drag.id);if(drag.live&&group&&!group.locked&&!this.destroyed){this.stageOnTable(group);this.commitDrop(group,drag);}else if(!drag.local){this.network?.release(drag.id);this.queueStrandedCheck();}}
 private commitDrop(group:Group,drag:{serial:number;live:boolean;local?:boolean}){
  if(drag.live&&this.focusedPiece!==null&&group.pieces.includes(this.focusedPiece))this.focusedPiece=null;
  // A tilted piece stays where it was put, on this device only.
  if(drag.local||this.tilted(group)){this.keepLocal(group);if(!this.tilted(group))this.queueSettle(group.id,0);return;}
  const network=this.network;if(!network)return;this.mergeLog.release(group.id,Date.now());if(drag.live)this.assistDrop(group);
  // The room must never join a group to a piece it holds somewhere else (a tilted one): such a drop is moved
  // just out of reach. With no such spot nearby nothing is sent, and the group waits on this device.
  const shadows=this.shadowOffsets(group.id);
  if(shadows.size){
   const safe=safeDropOffset(this.state,group.id,group.dx,group.dy,shadows,new Set(Object.keys(this.owners).map(Number)));
   if(!safe){network.release(group.id);this.keepLocal(group);this.queueSettle(group.id,SETTLE_RETRY_MS);return;}
   if(!this.sameOffset(group,safe.dx,safe.dy)){moveGroup(this.state,group.id,safe.dx,safe.dy);this.tell('歪着的碎片要先转正才能拼上');}
  }
  if(this.kept.delete(group.id))this.saveWind();
  this.pendingDrops.set(group.id,drag.serial);this.pendingDropAt.set(group.id,Date.now());
  void network.drop(group.id,group.dx,group.dy).catch(()=>{}).finally(()=>{if(this.pendingDrops.get(group.id)===drag.serial){this.pendingDrops.delete(group.id);this.pendingDropAt.delete(group.id);}this.queueStrandedCheck();});
 }
 /** A loose group left within snap reach of its spot looks placed but never counts (its drop was lost
  * or ignored on the way). Once things are quiet it is dropped on its spot again, at most twice. */
 private queueStrandedCheck(delay=1200){if(this.strandedTimer||this.destroyed)return;this.strandedTimer=setTimeout(()=>{this.strandedTimer=null;void this.settleStranded();},delay);}
 private async settleStranded(){
  const network=this.network;if(this.destroyed||!network||!this.networkReady)return;
  // A drop whose reply never comes must not hold the check back for good.
  const now=Date.now();if(this.drag||[...this.pendingDrops.keys()].some(id=>now-(this.pendingDropAt.get(id)??now)<STRANDED_PENDING_MS)){this.queueStrandedCheck();return;}
  const reach=snapTolerance(this.state),stranded=this.state.groups.filter(g=>!g.locked&&!this.owners[g.id]&&!this.kept.has(g.id)&&!this.tilted(g)&&Math.hypot(g.dx,g.dy)<=reach);
  // Dropped on its spot twice and still not placed: draw the room's own position, so the table never
  // shows a placement the room did not accept (it looked finished at 0 / 12).
  if(stranded.some(g=>(this.strandedTries.get(g.id)??0)>=2&&!this.strandedResynced.has(g.id))){for(const g of stranded)this.strandedResynced.add(g.id);network.resync?.();return;}
  // Collect them all first: the room's reply to the first drop redraws the others from its own state.
  const ids=stranded.filter(g=>(this.strandedTries.get(g.id)??0)<2).map(g=>g.id);let deferred=false;
  for(const id of ids){
   if(this.destroyed||this.drag||this.network!==network)return;
   if(network.canAcquire?.(id)===false){deferred=true;continue;}
   if(dropJoinsShadow(this.state,id,0,0,this.shadowOffsets(id),new Set(Object.keys(this.owners).map(Number))))continue;
   this.strandedTries.set(id,(this.strandedTries.get(id)??0)+1);
   const serial=++this.serial;this.pendingDrops.set(id,serial);this.pendingDropAt.set(id,Date.now());
   try{if(await network.acquire(id)&&!this.destroyed){moveGroup(this.state,id,0,0);this.changed();await network.drop(id,0,0);}else network.release(id);}
   catch{}finally{if(this.pendingDrops.get(id)===serial){this.pendingDrops.delete(id);this.pendingDropAt.delete(id);}}
  }
  // Busy now (a reconnect, a save in progress): look again shortly instead of only after the next drop.
  if(deferred)this.queueStrandedCheck(2400);
 }
 private cancelInput(release:boolean){if(release)this.endDrag();this.rotateTouch=null;this.minimapTouch=null;this.releaseDragSurface();this.releaseGestureSurface();this.clearDrag();this.pan=null;this.pinch=null;this.lockedTouch=null;this.previewTouch=null;this.endTrayTouch();this.trayDrag=null;this.thumbTouch=null;this.pointers.clear();this.touchStarts.clear();this.gripping.clear();this.publishCursor(null);++this.serial;this.changed();}
 cancelNetworkDrag(id?:number,reason?:string){if(id!==undefined&&this.drag?.id!==id)return false;const drag=this.drag,tray=this.trayDrag;
  // A tilted piece held on this device only is not the room's to cancel: it stays where it is.
  if(drag?.local){const group=this.state.groups.find(g=>g.id===drag.id);if(group)this.keepLocal(group);}
  // A group pulled out of the tray springs back to its spot; the room's next state confirms it.
  else if(tray&&tray.id===drag?.id)moveGroup(this.state,tray.id,tray.ox,tray.oy);
  this.trayDrag=null;if(drag){this.mergeLog.release(drag.id,Date.now());this.pointers.delete(drag.pointer);this.touchStarts.delete(drag.pointer);this.pinch=null;}this.releaseDragSurface();this.releaseGestureSurface();if(!drag||this.pan?.pointer===drag.pointer)this.pan=null;this.clearDrag();++this.serial;if(reason)this.tell(reason);this.changed();return !!drag;}
 syncRemote(next:PuzzleState,owners:Record<string,Owner>,protectedIds:ReadonlySet<number>,showFeedback=true){
  const localDrag=this.drag?.local?this.drag.id:null,prevOwners=this.owners;
  const previous=new Map<number,Group>();
  for(const g of this.state.groups)previous.set(g.id,g);
  let sameTopology=next.groups.length===this.state.groups.length;
  if(sameTopology){
   for(const incoming of next.groups){
    const old=previous.get(incoming.id);
    if(!old||old.locked!==incoming.locked||old.pieces.length!==incoming.pieces.length){sameTopology=false;break;}
    for(let i=0;i<incoming.pieces.length;i++)if(old.pieces[i]!==incoming.pieces[i]){sameTopology=false;break;}
    if(!sameTopology)break;
   }
  }
  if(sameTopology){
   let keptChanged=false,moved=false;
   const prevRemoteSize=this.remoteOffsets.size,nextRemote=new Map<number,{x:number;y:number}>();
   for(const incoming of next.groups){
    const old=previous.get(incoming.id)!,prevDx=old.dx,prevDy=old.dy;
    const roomOff=this.roomOffsets.get(incoming.id);
    if(roomOff){roomOff.dx=incoming.dx;roomOff.dy=incoming.dy;}else this.roomOffsets.set(incoming.id,{dx:incoming.dx,dy:incoming.dy});
    if(!old.locked&&!(protectedIds.has(old.id)||old.id===localDrag)){
     let nextDx=incoming.dx,nextDy=incoming.dy;
     const keep=this.kept.get(old.id);
     if(keep){if(old.pieces.length===1&&this.sameOffset(incoming,keep.bx,keep.by)){nextDx=keep.dx;nextDy=keep.dy;}else{this.kept.delete(old.id);keptChanged=true;}}
     if(old.dx!==nextDx||old.dy!==nextDy){old.dx=nextDx;old.dy=nextDy;moved=true;}
    }
    if(owners[old.id]&&!old.locked&&!protectedIds.has(old.id)&&old.id!==localDrag){
     if(this.feedbackHidden)nextRemote.set(old.id,{x:old.dx,y:old.dy});
     else{
      const prevSmooth=this.remoteOffsets.get(old.id),sx=prevSmooth?prevSmooth.x:prevDx,sy=prevSmooth?prevSmooth.y:prevDy;
      nextRemote.set(old.id,Math.hypot(sx-old.dx,sy-old.dy)<=.08?{x:old.dx,y:old.dy}:{x:sx,y:sy});
     }
    }
   }
   for(const id of protectedIds)raiseGroup(this.state,id);
   if(this.drag&&!this.drag.local)raiseGroup(this.state,this.drag.id);
   if(localDrag!==null)raiseGroup(this.state,localDrag);
   this.state.elapsed=next.elapsed;this.owners=owners;this.remoteOffsets=nextRemote;
   if(keptChanged)this.saveWind();
   const focusCleared=this.pruneFocus();
   const pulledCleared=this.pruneTrayPulled();
   this.pruneHints();
   this.mergeLog.syncRemote(owners,Date.now(),SELF_HOLDER);
   const ownersChanged=this.ownersDiffer(prevOwners,owners);
   if(moved||ownersChanged||keptChanged||focusCleared||pulledCleared||nextRemote.size>0||prevRemoteSize>0||this.flashes.length>0||this.teamBursts.length>0){this.changed();this.animateFeedback();}
   if(!this.strandedTimer){const reach=snapTolerance(this.state);if(this.state.groups.some(g=>!g.locked&&!owners[g.id]&&Math.hypot(g.dx,g.dy)<=reach))this.queueStrandedCheck();}
   return;
  }
  const before=cloneGroups(this.state.groups);let keptChanged=false;
  this.roomOffsets=new Map(next.groups.map(g=>[g.id,{dx:g.dx,dy:g.dy}]));
  this.state.groups=next.groups.map(incoming=>{const old=previous.get(incoming.id),group={...incoming,pieces:[...incoming.pieces]};if(old&&!group.locked&&(protectedIds.has(group.id)||group.id===localDrag)){group.dx=old.dx;group.dy=old.dy;}
   else{
    // A kept piece is drawn where the player put it while the room still has it where it was; once the room
    // moves it (整理) or it is no longer a loose single piece, the room's state wins.
    const keep=this.kept.get(group.id);if(keep){if(!group.locked&&group.pieces.length===1&&this.sameOffset(group,keep.bx,keep.by)){group.dx=keep.dx;group.dy=keep.dy;}else{this.kept.delete(group.id);keptChanged=true;}}
   }return group;});
  for(const id of protectedIds)raiseGroup(this.state,id);if(this.drag&&!this.drag.local)raiseGroup(this.state,this.drag.id);if(localDrag!==null)raiseGroup(this.state,localDrag);this.state.elapsed=next.elapsed;this.owners=owners;
  const nextRemote=new Map<number,{x:number;y:number}>();
  for(const group of this.state.groups){
   if(!owners[group.id]||group.locked||protectedIds.has(group.id)||group.id===localDrag)continue;
   if(this.feedbackHidden){nextRemote.set(group.id,{x:group.dx,y:group.dy});continue;}
   const prevSmooth=this.remoteOffsets.get(group.id),old=previous.get(group.id);
   const sx=prevSmooth?prevSmooth.x:old?old.dx:group.dx,sy=prevSmooth?prevSmooth.y:old?old.dy:group.dy;
   nextRemote.set(group.id,Math.hypot(sx-group.dx,sy-group.dy)<=.08?{x:group.dx,y:group.dy}:{x:sx,y:sy});
  }
  this.remoteOffsets=nextRemote;
  this.syncVariant(before,showFeedback&&!this.feedbackHidden,keptChanged);
  this.pruneFocus(before);
  this.pruneTrayPulled();
  this.pruneHints();
  if(this.drag&&!this.drag.local){const held=this.state.groups.find(g=>g.id===this.drag!.id);if(!held||held.locked)this.cancelNetworkDrag(this.drag.id);}
  if(showFeedback&&!this.feedbackHidden){
   const localIds=new Set([...protectedIds,...this.pendingDrops.keys()]);
   const findPeerColor=(glow:MobileConnectionGlow)=>{
    if(glow.source==='local')return undefined;
    const candidates=new Set<number>([glow.anchor,...glow.outlineIds]);
    for(const g of before)if(g.pieces.some(id=>candidates.has(id))){candidates.add(g.id);const o=prevOwners[g.id];if(o?.color)return o.color;}
    for(const id of candidates){const o=prevOwners[id];if(o?.color)return o.color;const held=this.mergeLog.holders.get(id);if(held&&held.player!==SELF_HOLDER&&held.color)return held.color;}
    return undefined;
   };
   for(const glow of newMobileConnections(before,this.state,localIds))this.addFlash(glow,findPeerColor(glow));
  }
  // Judge a merge by who held its parts before this snapshot, then take the snapshot's holds.
  const now=Date.now(),merges=detectTeamMerges(before,this.state,this.mergeLog.holders,now);this.mergeLog.syncRemote(owners,now,SELF_HOLDER);
  if(merges.length&&showFeedback&&!this.feedbackHidden)this.addTeamBursts(merges.map(m=>({a:m.a,b:m.b,colors:[m.holders[0].color,m.holders[1].color],names:`${m.holders[0].name} × ${m.holders[1].name}`})),now);
  this.changed();this.animateFeedback();
  // A room state that arrives with a loose group on its spot (opened again, or redrawn after a lost drop) is checked too.
  const reach=snapTolerance(this.state);if(this.state.groups.some(g=>!g.locked&&Math.hypot(g.dx,g.dy)<=reach))this.queueStrandedCheck();
 }
 private ownersDiffer(a:Record<string,Owner>,b:Record<string,Owner>){
  const keysA=Object.keys(a),keysB=Object.keys(b);if(keysA.length!==keysB.length)return true;
  for(const k of keysA){const x=a[k],y=b[k];if(!y||x.playerId!==y.playerId||x.name!==y.name||x.color!==y.color||x.level!==y.level||x.decoration?.id!==y.decoration?.id)return true;}
  return false;
 }
 /** Joined or placed pieces regain their colour (fade) or lose any tilt (wind); a finished room forgets its tilts. */
 private syncVariant(before:Group[],feedback:boolean,changed:boolean){
  if(!this.variant)return;const now=Date.now();
  if(this.variant.kind==='fade'){
   const loose=new Set<number>();for(const group of before)if(!group.locked&&group.pieces.length===1)loose.add(group.pieces[0]);
   for(const group of this.state.groups)if(group.locked||group.pieces.length>1)for(const id of group.pieces)if(loose.has(id))this.colorAt.set(id,feedback&&!reducedMotion()?now:now-FADE_IN_MS);
   return;
  }
  for(const group of this.state.groups)if(group.locked||group.pieces.length>1)for(const id of group.pieces)if(this.rot.delete(id)){this.turning.delete(id);changed=true;}
  if(changed||this.state.groups.every(g=>g.locked))this.saveWind();
 }
 private addTeamBursts(merges:{a:number;b:number;colors:[string,string];names:string}[],now:number){
  const reduced=typeof globalThis.matchMedia==='function'&&globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
  this.teamBursts=this.teamBursts.filter(burst=>burst.until>now);
  for(const merge of merges){while(this.teamBursts.length>=2)this.teamBursts.shift();this.teamBursts.push({...merge,startedAt:now,until:now+(reduced?TEAM_REDUCED_MS:TEAM_BURST_MS),reduced});}
  if(this.chimeUrl)try{this.platform.playSound?.(this.chimeUrl);}catch{}
 }
 private addFlash(glow:MobileConnectionGlow,color?:string){
  const now=Date.now(),reduced=typeof globalThis.matchMedia==='function'&&globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
  this.flashes=this.flashes.filter(flash=>flash.until>now);while(this.flashes.length>=3)this.flashes.shift();
  const flash:SnapFlash={anchor:glow.anchor,ids:glow.outlineIds,local:glow.source==='local',...(color?{color}:{}),startedAt:now,until:now+(reduced?MOBILE_REDUCED_GLOW_MS:CANVAS_SNAP_FEEDBACK_MS),reduced};this.flashes.push(flash);return flash;
 }
 /** A local acknowledgement can follow a poll of the same merge. Promote that
  * burst, but display XP only once and only from the authoritative receipt. */
 confirmMobileContribution(receipt:MobileContributionReceipt){
  if(this.destroyed||!this.pieces[receipt?.groupId]||!this.contributions.claim(receipt)||this.feedbackHidden)return;
  const group=this.state.groups.find(g=>g.id===receipt.groupId||g.pieces.includes(receipt.groupId));if(!group)return;
  const now=Date.now();let flash=[...this.flashes].reverse().find(f=>f.until>now&&group.pieces.includes(f.anchor));
  if(!flash)flash=this.addFlash({anchor:receipt.groupId,seams:[],outlineIds:[receipt.groupId],source:'local'});
  flash.local=true;flash.xp=receipt.creditedXp;flash.startedAt=now;flash.until=now+(flash.reduced?MOBILE_REDUCED_GLOW_MS:CANVAS_SNAP_FEEDBACK_MS);this.changed();this.animateFeedback();
 }
 playConnectionSound(source:'local'|'teammate'='local'){if(source==='teammate'&&!this.teammateSoundEnabled)return;if(this.soundUrl)this.platform.playSound?.(this.soundUrl);}
 setHints(ids:number[],until:number,grantId:string|number=until){
  const active=Number.isFinite(until)&&until>Date.now(),activated=active&&this.hintGrant!==grantId;
  if(!active){this.hintIds=[];this.hintGrant=null;this.hintUntil=0;}
  else{this.hintIds=activated?selectHintPieceIds(this.state,ids,this.owners):selectHintPieceIds(this.state,this.hintIds,this.owners,{topUp:false});this.hintGrant=grantId;this.hintUntil=until;if(activated)this.hintPulseUntil=Math.min(until,Date.now()+HINT_PULSE_MS);
   // A hinted piece lying tilted turns upright first, so the hint points at a piece that can go there.
   if(activated)for(const id of this.hintIds)if(this.drag?.id!==id)this.uprightPiece(id);}
  this.scheduleExpiry();this.changed();this.animateFeedback();return activated;
 }
 private pruneFocus(before?:readonly Group[]){
  const id=this.focusedPiece;if(id===null)return false;
  const group=this.state.groups.find(g=>g.pieces.includes(id));
  if(!group||group.locked){this.focusedPiece=null;return true;}
  if(before){
   const prev=before.find(g=>g.pieces.includes(id));
   if(prev&&group.pieces.length>prev.pieces.length){this.focusedPiece=null;return true;}
  }
  return false;
 }
 private pruneHints(){if(this.hintIds.length)this.hintIds=this.hintUntil>Date.now()?selectHintPieceIds(this.state,this.hintIds,this.owners,{topUp:false}):[];}
 private stageOnTable(group:Group){
  if(!this.tray||!this.trayHidesLoose||group.locked)return;
  let added=false;
  for(const id of group.pieces)if(!this.trayPulled.has(id)){this.trayPulled.add(id);added=true;}
  if(added){this.trayPulledVersion++;this.minimapCache=null;}
 }
 private stowToTray(group:Group){
  let removed=false;
  for(const id of group.pieces)if(this.trayPulled.delete(id))removed=true;
  if(this.focusedPiece!==null&&group.pieces.includes(this.focusedPiece))this.focusedPiece=null;
  if(this.selected===group.id)this.selected=null;
  if(removed){this.trayPulledVersion++;this.minimapCache=null;}
 }
 private pruneTrayPulled(){
  if(!this.trayPulled?.size)return false;
  let removed=false;
  for(const group of this.state.groups)if(group.locked)for(const id of group.pieces)if(this.trayPulled.delete(id))removed=true;
  if(removed){this.trayPulledVersion++;this.minimapCache=null;}
  return removed;
 }
 private trayPulledKey(){return this.trayPulled?.size?[...this.trayPulled].sort((a,b)=>a-b).join(','):'';}
 private groupStagedOnTable(group:Group){return (this.trayPulled?.size??0)>0&&group.pieces.some(id=>this.trayPulled.has(id));}
 /** Active return-to-tray drop zone: true while pulling a piece out of the tray OR dragging a tabletop piece while the tray hides loose pieces. */
 private activeTrayReturn():{id:number;pointer:number;ox:number;oy:number}|null{
  if(!this.tray||!this.drag)return null;
  if(this.trayDrag&&this.trayDrag.id===this.drag.id)return this.trayDrag;
  if(this.trayHidesLoose&&this.drag.live)return {id:this.drag.id,pointer:this.drag.pointer,ox:this.drag.dx,oy:this.drag.dy};
  return null;
 }
 private looseHiddenInTray(group:Group,now=Date.now()){
  if(!this.tray||!this.trayHidesLoose||group.locked)return false;
  if(this.drag?.id===group.id||this.owners[group.id])return false;
  if(this.groupStagedOnTable(group))return false;
  if(this.selected===group.id&&this.rotatable(group))return false;
  if(this.focusedPiece!==null&&group.pieces.includes(this.focusedPiece))return false;
  if(this.hintUntil>now&&group.pieces.some(id=>this.hintIds.includes(id)))return false;
  return true;
 }
 private groupVisible(group:Group,now=Date.now()){if(this.looseHiddenInTray(group,now))return false;return visibleGroup(group,this.pieces,this.edges)||(this.hintUntil>now&&group.pieces.some(id=>this.hintIds.includes(id)));}
 /** True while a hint still points at an unplaced piece (lasting hints end this way instead of by time). */
 get hintsShowing(){this.pruneHints();return this.hintUntil>Date.now()&&this.hintIds.length>0;}
 setUnderlay(until:number){this.underlayUntil=until;this.scheduleExpiry();this.changed();}
 /** Highlighting only: reward/advertising eligibility is handled by the caller. */
 hint(ids?:number[],duration=30000){this.setHints(ids??selectHintPieceIds(this.state,[],this.owners,{count:3}),Date.now()+duration);}
 /** Show both ends of every hint, leaving an already visible camera untouched. */
 locateHints(insets:{top?:number;right?:number;bottom?:number;left?:number}={}){
  this.pruneHints();if(!this.hintIds.length||!this.rect.w||!this.rect.h)return false;
  const w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,pad=Math.min(w,h)*.27,cam=this.camera;
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity,cxMin=Infinity,cyMin=Infinity,cxMax=-Infinity,cyMax=-Infinity;
  for(const id of this.hintIds){const group=this.state.groups.find(g=>g.pieces.includes(id))!,piece=this.pieces[id],x=this.board.x+piece.col*w,y=this.board.y+piece.row*h;
   for(const [dx,dy]of [[0,0],[group.dx,group.dy]]){left=Math.min(left,x+dx-pad);top=Math.min(top,y+dy-pad);right=Math.max(right,x+dx+w+pad);bottom=Math.max(bottom,y+dy+h+pad);cxMin=Math.min(cxMin,x+dx+w/2);cyMin=Math.min(cyMin,y+dy+h/2);cxMax=Math.max(cxMax,x+dx+w/2);cyMax=Math.max(cyMax,y+dy+h/2);}
  }
  const trayBottom=this.tray&&!this.trayFloating?this.rect.y+this.rect.h-this.trayLayout().r.y:0,l=Math.max(0,insets.left??0),t=Math.max(0,insets.top??0),vw=Math.max(1,this.rect.w-l-Math.max(0,insets.right??0)),vh=Math.max(1,this.rect.h-t-Math.max(trayBottom,insets.bottom??0)),margin=Math.min(14,vw*.1,vh*.1);
  // Check the actual outline/badge extents, not the optional framing margin.
  // A tiny tolerance prevents another camera change at a fitted boundary.
  if(Math.min(cam.x+left*cam.z-2,cam.x+cxMin*cam.z-11)>=l-.01&&Math.min(cam.y+top*cam.z-2,cam.y+cyMin*cam.z-11)>=t-.01&&Math.max(cam.x+right*cam.z+2,cam.x+cxMax*cam.z+11)<=l+vw+.01&&Math.max(cam.y+bottom*cam.z+2,cam.y+cyMax*cam.z+11)<=t+vh+.01)return false;
  this.cancelInput(true);const z=Math.max(.001,Math.min(cam.z,(vw-2*margin)/(right-left),(vh-2*margin)/(bottom-top)));
  this.camera={x:l+vw/2-(left+right)/2*z,y:t+vh/2-(top+bottom)/2*z,z};this.changed();return true;
 }
 /** Rings every loose piece for a few seconds, including pieces lying on the placed
  * picture. The camera moves only when some of them are outside the given view: it
  * centres on them and zooms out just enough. Returns the number of pieces marked. */
 locateLoose(insets:{top?:number;right?:number;bottom?:number;left?:number}={}){
  const groups=this.state.groups.filter(g=>!g.locked&&g.pieces.length&&visibleGroup(g,this.pieces,this.edges));
  if(!groups.length){this.locateUntil=0;this.locatedMarks=null;this.changed();return 0;}
  this.locatedMarks={ids:groups.map(group=>group.pieces[0]),until:Date.now()+MINIMAP_MARK_MS};
  const w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,pad=Math.min(w,h)*.27,cam=this.camera;let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity,count=0;
  for(const group of groups)for(const id of group.pieces){const p=this.pieces[id],x=this.board.x+p.col*w+group.dx,y=this.board.y+p.row*h+group.dy;left=Math.min(left,x-pad);top=Math.min(top,y-pad);right=Math.max(right,x+w+pad);bottom=Math.max(bottom,y+h+pad);count++;}
  const l=Math.max(0,insets.left??0),t=Math.max(0,insets.top??0),vw=Math.max(1,this.rect.w-l-Math.max(0,insets.right??0)),vh=Math.max(1,this.rect.h-t-Math.max(0,insets.bottom??0,this.rect.y+this.rect.h-this.viewBottom()));
  if(cam.x+left*cam.z<l||cam.y+top*cam.z<t||cam.x+right*cam.z>l+vw||cam.y+bottom*cam.z>t+vh){
   this.cancelInput(true);const bw=right-left,bh=bottom-top,z=Math.max(.08,Math.min(cam.z,vw*.94/bw,vh*.94/bh));
   this.camera={x:l+vw/2-(left+bw/2)*z,y:t+vh/2-(top+bh/2)*z,z};
  }
  const now=Date.now();this.locateStartedAt=now;this.locateUntil=now+LOCATE_MS;this.changed();this.animateFeedback();return count;
 }
 get locating(){return this.locateUntil>Date.now();}
 find(){const group=this.state.groups.find(g=>!g.locked&&!this.owners[g.id]&&visibleGroup(g,this.pieces,this.edges));return group?this.focusMobilePiece(group.pieces[0]):false;}
 /** The tray and its controls (close/hand/prev/next are relative to r). Right-hand mode places pager buttons at the
  * far right edge and close + swap on the left; left-hand mode mirrors them. Drag-out keeps the full tray area as an
  * easy-to-hit translucent return-to-origin zone. */
 private trayLayout(_full=false){
  const rect=this.rect,compact=rect.w>rect.h,floating=compact&&this.trayLandscapeMode==='float',bottom=this.trayBottomInset??(compact?TRAY_LANDSCAPE_BOTTOM:75);
  const s=normalizeTrayFloatSize(this.trayFloatSize),capped=compact?this.trayCappedExtent():Infinity;
  let w:number,top:number,foot:number,padTop:number,padBottom:number,columns:number,rows:number,cellW:number,cellH:number,tall:number,height:number,rx:number,ry:number;
  if(floating){
   const minW=Math.min(Math.max(120,rect.w-16),TRAY_FLOAT_MIN_W),maxW=Math.max(minW,Math.min(rect.w-24,Math.round(rect.w*.56)));
   w=Math.max(1,Math.round(minW+s*(maxW-minW)));
   top=TRAY_FLOAT_HEAD_PX;foot=TRAY_FLOAT_FOOT_PX;padTop=TRAY_FLOAT_PAD_PX;padBottom=TRAY_FLOAT_PAD_PX;const chrome=top+foot+padTop+padBottom;
   const topClear=Math.max(6,this.previewTopInset),maxAvailH=Math.max(120,rect.h-topClear-TRAY_LANDSCAPE_BOTTOM-4);
   const minRoom=Math.min(Math.max(TRAY_ROW_MIN*2,78),Math.max(36,maxAvailH-chrome)),maxRoom=Math.max(minRoom,Math.min(maxAvailH-chrome,Math.max(110,Math.round(rect.h*.44))));
   const room=Math.max(1,Math.round(minRoom+s*(maxRoom-minRoom))),inner=Math.max(1,w-14),cellTarget=Math.min(54+s*10,Math.max(TRAY_CELL_MIN_W,capped+TRAY_CELL_GAP));
   columns=Math.max(2,Math.min(12,Math.floor(inner/cellTarget)));cellW=inner/columns;
   const maxRows=rect.h>=520&&s>=.68?3:2;
   rows=Math.max(1,Math.min(maxRows,Math.floor(room/TRAY_ROW_MIN)));
   cellH=Math.max(1,Math.min(room/rows,Math.max(TRAY_ROW_MIN,Math.min(cellW,capped+TRAY_CELL_GAP+s*12))));
   tall=chrome+rows*cellH;height=tall;
   const clamped=this.trayFloatPos?this.clampTrayFloatPos(rect.x+this.trayFloatPos.x,rect.y+this.trayFloatPos.y,w,height):this.clampTrayFloatPos(rect.x+rect.w-w-8,rect.y+rect.h-height-TRAY_LANDSCAPE_BOTTOM,w,height);
   rx=clamped.x;ry=clamped.y;
  }else{
   w=Math.max(1,rect.w-10);top=compact?TRAY_HEAD_LANDSCAPE:TRAY_HEAD_PX;foot=0;
   padTop=compact?TRAY_FOOT_LANDSCAPE:TRAY_FOOT_PX;padBottom=padTop;
   const inner=Math.max(1,w-16),chrome=top+padTop+padBottom;
   const limit=Math.min(Math.max(1,rect.h-Math.max(76,bottom+1)),Math.max(compact?80:100,rect.h*(compact?TRAY_HEIGHT_LANDSCAPE:TRAY_HEIGHT_PORTRAIT))),room=Math.max(1,limit-chrome);
   // Landscape: 2 rows; a piece the sharpness cap keeps small gets a narrower, shorter cell, so a page holds more of them.
   const target=Math.min(TRAY_CELL_LANDSCAPE,Math.max(TRAY_CELL_MIN_W,capped+TRAY_CELL_GAP));
   columns=compact?Math.max(1,Math.min(24,Math.floor(inner/target))):Math.max(TRAY_COLUMNS_PORTRAIT,Math.floor(inner/80));cellW=inner/columns;
   rows=compact?Math.max(1,Math.min(2,Math.floor(room/TRAY_ROW_MIN))):Math.max(1,Math.min(TRAY_ROWS_PORTRAIT,Math.floor(room/TRAY_ROW_MIN)));
   cellH=Math.max(1,compact?Math.min(room/rows,Math.max(TRAY_ROW_MIN,capped+TRAY_CELL_GAP-2*TRAY_ROW_POKE)):Math.min(cellW,room/rows));
   tall=chrome+rows*cellH;height=tall;
   rx=rect.x+5;ry=rect.y+rect.h-height-bottom;
  }
  const r={x:rx,y:ry,w,h:height};
  const btnH=floating?22:compact?20:27,btnY=floating?Math.round((top-btnH)/2):compact?2:3;
  const closeW=floating?26:compact?34:32;
  const handW=floating?(w>=355?58:w>=290?44:28):compact?64:w>=350?58:46;
  const prevW=floating?(w>=310?44:30):compact?56:44;
  const labelW=floating?(w>=300?34:28):compact?40:36;
  const nextW=floating?(w>=300?54:w>=260?44:40):compact?70:64;
  const ctrlGap=floating?(w>=260?4:3):6;
  let close:Rect,hand:Rect,prev:Rect,next:Rect;
  if(this.trayHand==='left'){
   prev={x:4,y:btnY,w:prevW,h:btnH};next={x:prev.x+prev.w+labelW,y:btnY,w:nextW,h:btnH};
   close={x:w-4-closeW,y:btnY,w:closeW,h:btnH};hand={x:close.x-ctrlGap-handW,y:btnY,w:handW,h:btnH};
  }else{
   close={x:4,y:btnY,w:closeW,h:btnH};hand={x:close.x+close.w+ctrlGap,y:btnY,w:handW,h:btnH};
   next={x:w-4-nextW,y:btnY,w:nextW,h:btnH};prev={x:next.x-labelW-prevW,y:btnY,w:prevW,h:btnH};
  }
  const swipeW=floating?(w>=325?56:w>=268?48:30):compact?(w>=580?86:64):(w>=360?64:56);
  const swipe:Rect={x:this.trayHand==='left'?next.x+next.w+ctrlGap:prev.x-ctrlGap-swipeW,y:btnY,w:swipeW,h:btnH};
  let mode:Rect|null=null,grip:Rect|null=null,slider:Rect|null=null;
  if(floating){
   const gx0=this.trayHand==='left'?swipe.x+swipe.w+ctrlGap:hand.x+hand.w+ctrlGap,gx1=this.trayHand==='left'?hand.x-ctrlGap:swipe.x-ctrlGap;
   if(gx1-gx0>=18)grip={x:gx0,y:btnY+1,w:gx1-gx0,h:btnH-2};
   const fy=Math.round(height-foot),modeW=w>=290?64:54;
   mode={x:5,y:fy+2,w:modeW,h:Math.max(18,foot-4)};
   const trackX=mode.x+mode.w+34,rightInfo=w>=270?34:10,trackW=Math.max(36,w-trackX-rightInfo);
   slider={x:trackX,y:fy+Math.round(foot/2)-3,w:trackW,h:6};
  }else if(compact){
   const modeW=w>=540?68:54;
   mode={x:this.trayHand==='left'?hand.x-6-modeW:hand.x+hand.w+6,y:btnY,w:modeW,h:btnH};
  }
  const card:Rect=floating?{x:0,y:0,w,h:height}:{x:0,y:top,w,h:Math.max(1,height-top)};
  const pager:Rect={x:prev.x,y:prev.y,w:next.x+next.w-prev.x,h:prev.h};
  const pageSize=Math.max(1,columns*rows),groups=this.trayGroups(),start=this.trayStart(groups,pageSize),page=Math.ceil(start/pageSize),pages=Math.max(1,page+Math.ceil((groups.length-start)/pageSize));
  // Pager, swipe toggle, and hand-swap buttons extend above docked trays so touch targets stay at least 44 pt tall.
  return{r,top,foot,padTop,padBottom,card,pager,swipe,reach:floating?0:Math.max(TRAY_PAGER_REACH,44-btnH),floating,columns,rows,pageSize,groups,start,page,pages,cellW,cellH,compact,close,hand,mode,grip,slider,prev,next};
 }
 /** True when screen point `p` lands on an opaque tray region (pieces card or floating header controls).
  * The transparent center gap above a docked tray passes sight and touches through to the board underneath. */
 private hitTraySurface(p:Point,v=this.trayLayout(),includeReach=true){
  if(v.floating)return inside(p,v.r);
  if(inside(p,{x:v.r.x+v.card.x,y:v.r.y+v.card.y,w:v.card.w,h:v.card.h}))return true;
  const reach=includeReach?v.reach:0;
  const on=(b:Rect,extra:number)=>inside(p,{x:v.r.x+b.x,y:v.r.y+b.y-extra,w:b.w,h:b.h+extra});
  return on(v.close,0)||on(v.hand,reach)||(!!v.mode&&on(v.mode,reach))||on(v.swipe,reach)||on(v.pager,reach);
 }
 /** True when screen point `p` hits an active topmost tray surface (or zoomed reference lightbox),
  * so room HUD controls drawn underneath never steal its touches or wheel events. */
 trayCapturesPoint(p:{x:number;y:number},includeReach=false){
  if(this.destroyed||!this.rect.w)return false;
  if(this.previewLarge&&this.ready)return inside(p,this.rect);
  if(!this.tray)return false;
  const pt:Point={id:0,x:p.x,y:p.y};
  if(this.activeTrayReturn())return this.inTrayReturnZone(pt);
  return this.hitTraySurface(pt,this.trayLayout(),includeReach);
 }
 private clampTrayFloatPos(x:number,y:number,w:number,h:number){
  const r=this.rect,topClear=Math.max(6,this.previewTopInset),minX=r.x+8,maxX=Math.max(minX,r.x+r.w-w-8),minY=r.y+topClear,maxY=Math.max(minY,r.y+r.h-h-TRAY_LANDSCAPE_BOTTOM);
  return{x:Math.max(minX,Math.min(maxX,x)),y:Math.max(minY,Math.min(maxY,y))};
 }
 /** Loose visible groups in this room's tray order (excluding pieces currently staged on the table while trayHidesLoose is on). */
 private trayGroups(){
  const key=this.trayKey||'seed:'+this.state.seed,order=this.trayOrder,all=this.state.groups,hides=this.trayHidesLoose;
  if(order&&order.groups===all&&order.length===all.length&&order.edges===this.edges&&order.key===key&&order.pulled===this.trayPulledVersion&&order.hides===hides&&order.list.every(g=>!g.locked))return order.list;
  const rank=new Map<Group,number>(),list:Group[]=[];
  for(const group of all){if(group.locked||!visibleGroup(group,this.pieces,this.edges)||(hides&&this.groupStagedOnTable(group)))continue;let min=Infinity;for(const id of group.pieces)if(id<min)min=id;rank.set(group,min);list.push(group);}
  const keys=new Map<Group,{rank:number;min:number}>();for(const [group,min]of rank)keys.set(group,{rank:trayHash(key+'|'+min),min});
  list.sort((a,b)=>{const x=keys.get(a)!,y=keys.get(b)!;return x.rank-y.rank||x.min-y.min;});
  for(const [group,k]of keys)rank.set(group,k.rank);
  this.trayOrder={groups:all,length:all.length,edges:this.edges,key,pulled:this.trayPulledVersion,hides,list,rank};return list;
 }
 private trayKeyOf(group:Group){let min=Infinity;for(const id of group.pieces)if(id<min)min=id;return{rank:this.trayOrder?.rank.get(group)??trayHash((this.trayKey||'seed:'+this.state.seed)+'|'+min),min};}
 /** Index of the first group on the current page: the anchor group, or the one that now follows it. */
 private trayStart(list:Group[],pageSize:number){
  const a=this.trayAnchor;if(!a||!list.length)return 0;let i=0;
  while(i<list.length){const k=this.trayKeyOf(list[i]);if(k.rank>a.rank||k.rank===a.rank&&k.min>=a.min)break;i++;}
  return i<list.length?i:Math.max(0,Math.floor((list.length-1)/pageSize)*pageSize);
 }
 /** The tray page number; setting it starts that page at a multiple of the page size. */
 get trayPage(){return this.trayLayout().page;}
 set trayPage(page:number){const v=this.trayLayout(),group=v.groups[Math.max(0,Math.floor(page))*v.pageSize];this.trayAnchor=page>0&&group?this.trayKeyOf(group):null;}
 private turnTrayPage(delta:number){
  const v=this.trayLayout();
  if(delta>0&&v.page>=v.pages-1||delta<0&&v.start<=0)return;
  const start=Math.max(0,Math.min(v.start+delta*v.pageSize,v.groups.length-1)),group=v.groups[start];
  this.trayAnchor=start>0&&group?this.trayKeyOf(group):null;
 }
 private toggleTrayHand(){
  const next=flipTrayHand(this.trayHand);
  this.trayHand=next;
  this.onTrayHandChange?.(next);
 }
 private toggleTrayLandscapeMode(){
  const next=flipTrayLandscapeMode(this.trayLandscapeMode);
  this.trayLandscapeMode=next;
  this.onTrayLandscapeModeChange?.(next);
 }
 private toggleTraySwipe(){
  const next=!this.traySwipeEnabled;
  this.traySwipeEnabled=next;
  this.onTraySwipeChange?.(next);
 }
 /** The open tray's screen rect as drawn now (the strip during a drag-out), or null while it is closed. */
 get trayFrame():Rect|null{return this.tray?this.trayLayout().r:null;}
 /** The open tray's full-height screen rect (even while a drag-out shrinks it to a strip), or null while closed. */
 get trayFullFrame():Rect|null{return this.tray?this.trayLayout(true).r:null;}
 /** The largest a tray piece (tabs included, in pt) may be drawn on this screen under TRAY_SOURCE_ZOOM, or Infinity. */
 private trayCappedExtent(){
  if(!this.ready)return Infinity;const w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,m=Math.min(w,h)*TRAY_TAB_MARGIN;
  return (Math.max(w,h)+2*m)*this.trayZoom()*this.picture.width/this.board.width/this.trayScreenDensity();
 }
 private trayScreenDensity(){const viewport=typeof this.platform.viewport==='function'?this.platform.viewport():null;return this.trayDensity||Math.max(1,Math.min(4,viewport?.dpr||1));}
 /** Screen px per picture px a tray piece may use: TRAY_SOURCE_ZOOM, or more where a big room needs it to reach TRAY_MIN_PIECE_PT. */
 private trayZoom(){
  if(!this.ready||this.state.cols*this.state.rows<TRAY_BIG_ROOM_PIECES)return TRAY_SOURCE_ZOOM;
  const w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,m=Math.min(w,h)*TRAY_TAB_MARGIN,pixels=(Math.max(w,h)+2*m)*this.picture.width/this.board.width;
  return Math.max(TRAY_SOURCE_ZOOM,Math.min(TRAY_FLOOR_ZOOM_MAX,TRAY_MIN_PIECE_PT*this.trayScreenDensity()/pixels));
 }
 /** Screen y where the table stops being visible: the top of a docked tray (at full height), else the bottom of the board. */
 private viewBottom(){return this.tray&&!this.trayFloating?this.trayLayout(true).r.y:this.rect.y+this.rect.h;}
 /** Remove non-drag pointers whose lift event was lost (missing from the next active point list or reused ID). */
 private pruneStalePointers(input:Input){
  if(!this.pointers.size&&!this.gripping.size)return;
  const changedIds=new Set(input.changed.map(p=>p.id)),presentIds=input.points.length?new Set(input.points.map(p=>p.id)):null;
  for(const id of [...this.pointers.keys()]){
   if(changedIds.has(id)||(presentIds&&!presentIds.has(id))){
    this.pointers.delete(id);this.touchStarts.delete(id);
    if(this.pan?.pointer===id)this.pan=null;
    if(this.lockedTouch?.id===id)this.lockedTouch=null;
    if(this.pinch&&(this.pinch.a===id||this.pinch.b===id))this.pinch=null;
   }
  }
  for(const id of [...this.gripping]){
   if(changedIds.has(id)||(presentIds&&!presentIds.has(id))){this.gripping.delete(id);this.touchStarts.delete(id);}
  }
  if(!this.pointers.size)this.releaseGestureSurface();
 }
 private gripFinger(id:number,now:number){const s=this.touchStarts.get(id),r=this.rect;if(!s||s.moved)return false;return now-s.at>=GRIP_MS||s.x-r.x<=GRIP_EDGE_PX||r.x+r.w-s.x<=GRIP_EDGE_PX||r.y+r.h-s.y<=GRIP_EDGE_PX;}
 /** A locked table forgives a near miss: the touch picks up a loose piece within a fingertip of it (never underneath an opaque tray surface). */
 private groupNear(p:Point){const trayShield=this.tray&&!this.activeTrayReturn()?this.trayLayout():null;for(const r of [6,12,18])for(let i=0;i<8;i++){const a=i*Math.PI/4,q={id:p.id,x:p.x+Math.cos(a)*r,y:p.y+Math.sin(a)*r};if(trayShield&&this.hitTraySurface(q,trayShield,false))continue;const group=this.groupAt(q);if(group)return group;}return null;}
 private thumbBounds(boxW:number,boxH:number){
  const r=this.rect,pad=6,minX=r.x+pad,maxX=Math.max(minX,r.x+r.w-boxW-pad);
  const minY=r.y+Math.max(pad,this.previewTopInset),maxY=Math.max(minY,r.y+r.h-boxH-pad);
  return{minX,maxX,minY,maxY};
 }
 private setPreviewPos(screenX:number,screenY:number){
  const r=this.rect;this.previewPos={x:screenX-r.x,y:screenY-r.y};
  const thumb=this.thumbLayout();if(!thumb)return;
  const left=thumb.right-thumb.w-6,top=thumb.top;
  this.previewPos={x:left-r.x,y:top-r.y};this.previewThumb={x:left,y:top,w:thumb.w+6,h:thumb.h+6};
 }
 /** The 原图 thumbnail: defaults to the top-right corner (shrinking above an open tray or moving beside the corner tool toggle),
  * and stays wherever the player drags it inside the room area, clamped on resize. Null: no room. */
 private thumbLayout(){
  const r=this.rect,ratio=this.board.height/this.board.width;let w=Math.min(r.w*.35,150),h=w*ratio;
  if(this.previewPos){
   const topMin=Math.max(6,this.previewTopInset),availW=Math.max(24,r.w-18),availH=Math.max(24,r.h-topMin-12);
   if(w>availW){w=availW;h=w*ratio;}
   if(h>availH){h=availH;w=h/ratio;}
   if(w<24||h<24)return null;
   const boxW=w+6,boxH=h+6,b=this.thumbBounds(boxW,boxH);
   const left=Math.min(b.maxX,Math.max(b.minX,r.x+this.previewPos.x));
   const top=Math.min(b.maxY,Math.max(b.minY,r.y+this.previewPos.y));
   return{w,h,top,right:left+boxW};
  }
  let inset=this.previewThumbInset??this.previewTopInset,shift=0;
  if(this.tray){
   const bottom=this.viewBottom()-r.y-8-this.previewBottomReserve;if(this.previewThumbInset!==null&&Math.max(6,inset)+Math.min(h,48)+6>bottom){inset=this.previewTopInset;shift=THUMB_TOGGLE_PX;}
   const room=bottom-Math.max(6,inset)-6;if(h>room){h=Math.max(0,room);w=h/ratio;}if(h<30)return null;
  }
  return{w,h,top:r.y+Math.max(6,Math.min(inset,r.h-h-12)),right:r.x+r.w-6-Math.max(shift,this.previewThumbShift)};
 }
 /** The large reference fills the table below any floating header; the picture is fitted inside a margin. */
 private previewLayout(){
  const r=this.rect,top=r.y+Math.max(12,Math.min(this.previewTopInset,r.h*.4)),area={x:r.x+12,y:top+40,w:r.w-24,h:r.y+r.h-top-40-34},scale=Math.max(.01,Math.min(area.w/this.board.width,area.h/this.board.height)),w=this.board.width*scale,h=this.board.height*scale;
  return{area,close:{x:r.x+r.w-50,y:top,w:38,h:38},fit:{x:area.x+(area.w-w)/2,y:area.y+(area.h-h)/2,w,h}};
 }
 private previewImageRect(){const {fit}=this.previewLayout(),v=this.previewView,w=fit.w*v.z,h=fit.h*v.z;return{x:fit.x+fit.w/2+v.x-w/2,y:fit.y+fit.h/2+v.y-h/2,w,h};}
 /** Keeps a zoomed reference covering its area; a fitted one stays centred. */
 private clampPreview(view:PreviewView):PreviewView{const {area,fit}=this.previewLayout(),z=Math.min(PREVIEW_MAX_ZOOM,Math.max(1,view.z)),mx=Math.max(0,(fit.w*z-area.w)/2),my=Math.max(0,(fit.h*z-area.h)/2);return{z,x:Math.min(mx,Math.max(-mx,view.x)),y:Math.min(my,Math.max(-my,view.y))};}
 /** Zooms the reference about a screen point, keeping that spot of the picture under it. */
 private zoomPreviewAt(from:PreviewView,anchor:{x:number;y:number},target:{x:number;y:number},z:number){const {fit}=this.previewLayout(),cx=fit.x+fit.w/2,cy=fit.y+fit.h/2,next=Math.min(PREVIEW_MAX_ZOOM,Math.max(1,z)),k=next/from.z;return this.clampPreview({z:next,x:target.x-cx-(anchor.x-cx-from.x)*k,y:target.y-cy-(anchor.y-cy-from.y)*k});}
 private previewInput(input:Input){
  if(input.type==='key')return false;
  if(!this.previewLarge){
   // A tap on the 原图 thumbnail opens the large reference when lifted; dragging moves the thumbnail freely inside the room.
   const t=this.thumbTouch;
   if(t){
    if(input.type==='wheel'||input.type==='down')return true;
    if(input.type==='cancel'){const moved=t.moved;this.thumbTouch=null;if(moved)this.changed();return true;}
    const p=input.changed.find(q=>q.id===t.id)??input.points.find(q=>q.id===t.id);
    if(input.type==='up'&&(input.changed.some(q=>q.id===t.id)||!input.points.some(q=>q.id===t.id))){
     this.thumbTouch=null;
     if(!t.moved){if(p&&!this.pointers.size&&this.previewThumb&&inside(p,this.previewThumb))this.openPreviewZoom();}
     else this.changed();
     return true;
    }
    if(input.type==='move'&&p){
     if(!t.moved&&Math.hypot(p.x-t.x,p.y-t.y)>=DRAG_SLOP)t.moved=true;
     if(t.moved){this.setPreviewPos(t.ox+p.x-t.x,t.oy+p.y-t.y);this.changed();}
    }
    return true;
   }
   if(input.type!=='down'||input.pan||this.pointers.size||this.trayTouch||this.minimapTouch!==null||this.rotateTouch!==null||!this.preview||!this.previewThumb)return false;
   const p=input.changed[0];if(!p||!inside(p,this.previewThumb)||(this.tray&&!this.activeTrayReturn()&&this.hitTraySurface(p,this.trayLayout(),false)))return false;
   this.thumbTouch={id:p.id,x:p.x,y:p.y,ox:this.previewThumb.x,oy:this.previewThumb.y,moved:false};return true;
  }
  if(input.type==='wheel'){const p=input.changed[0],delta=input.deltaY??0;if(!p||!Number.isFinite(delta)||delta===0)return true;this.previewView=this.zoomPreviewAt(this.previewView,p,p,this.previewView.z*Math.exp(-Math.max(-1000,Math.min(1000,delta))*.0018));this.changed();return true;}
  if(input.type==='cancel'){this.previewTouch=null;return true;}
  const rebase=(t:PreviewTouch)=>{t.start=new Map(t.points);t.view={...this.previewView};};
  if(input.type==='down'){
   const t=this.previewTouch??(this.previewTouch={points:new Map(),start:new Map(),view:{...this.previewView},moved:false});
   for(const p of input.changed)t.points.set(p.id,p);if(t.points.size>1)t.moved=true;rebase(t);return true;
  }
  const t=this.previewTouch;if(!t)return true;
  if(input.type==='move'){
   for(const p of input.points)if(t.points.has(p.id))t.points.set(p.id,p);
   const ids=[...t.start.keys()].filter(id=>t.points.has(id)).slice(0,2);
   if(ids.length===2){const [a0,b0]=ids.map(id=>t.start.get(id)!),[a,b]=ids.map(id=>t.points.get(id)!),mid0={x:(a0.x+b0.x)/2,y:(a0.y+b0.y)/2},mid={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
    this.previewView=this.zoomPreviewAt(t.view,mid0,mid,t.view.z*Math.hypot(a.x-b.x,a.y-b.y)/Math.max(1,Math.hypot(a0.x-b0.x,a0.y-b0.y)));}
   else if(ids.length===1){const s0=t.start.get(ids[0])!,p=t.points.get(ids[0])!;if(Math.hypot(p.x-s0.x,p.y-s0.y)>=DRAG_SLOP)t.moved=true;if(t.moved)this.previewView=this.clampPreview({...t.view,x:t.view.x+p.x-s0.x,y:t.view.y+p.y-s0.y});}
   this.changed();return true;
  }
  if(input.type==='up'){
   for(const p of input.changed)t.points.delete(p.id);
   if(t.points.size){rebase(t);return true;}
   this.previewTouch=null;const p=input.changed[0];if(t.moved||!p)return true;
   const {close}=this.previewLayout(),image=this.previewImageRect();
   if(inside(p,close)||!inside(p,image)){this.closePreviewZoom();return true;}
   // Double tap zooms in on that spot, or back out to the whole picture.
   const now=Date.now(),last=this.previewTap;
   if(last&&now-last.at<=PREVIEW_DOUBLE_TAP_MS&&Math.hypot(p.x-last.x,p.y-last.y)<30){this.previewTap=null;this.previewView=this.previewView.z>1.2?{z:1,x:0,y:0}:this.zoomPreviewAt(this.previewView,p,p,3);}
   else this.previewTap={at:now,x:p.x,y:p.y};
   this.changed();return true;
  }
  return true;
 }
 /** The table area the corner map shows: the board and every piece, clamped to the world.
  * It only grows, so the map never rescales while pieces are gathered in. */
 private minimapBounds(){
  const b=this.board,w=b.width/this.state.cols,h=b.height/this.state.rows,pad=Math.min(w,h)*.6,world=worldFor(this.state);
  let x0=b.x-pad,y0=b.y-pad,x1=b.x+b.width+pad,y1=b.y+b.height+pad;
  for(const group of this.state.groups)for(const id of group.pieces){const p=this.pieces[id],x=b.x+p.col*w+group.dx,y=b.y+p.row*h+group.dy;x0=Math.min(x0,x-pad);y0=Math.min(y0,y-pad);x1=Math.max(x1,x+w+pad);y1=Math.max(y1,y+h+pad);}
  const old=this.minimapWorld;if(old){x0=Math.min(x0,old.x0);y0=Math.min(y0,old.y0);x1=Math.max(x1,old.x1);y1=Math.max(y1,old.y1);}
  x0=Math.max(world.x,x0);y0=Math.max(world.y,y0);x1=Math.max(x0+1,Math.min(world.x+world.width,x1));y1=Math.max(y0+1,Math.min(world.y+world.height,y1));
  return this.minimapWorld={x0,y0,x1,y1};
 }
 /** Top-left on phones, opposite the 原图 thumbnail, and only while the view no longer holds the whole table. */
 private minimapLayout():MinimapLayout|null{
  const r=this.rect,cam=this.camera;
  if(!this.minimapEnabled||!this.ready||this.previewLarge||this.completionReveal>0||r.w<160||r.h<160||this.state.groups.every(g=>g.locked))return null;
  // An open tray covers the bottom of the table: the view, and the room for the map, end at its top.
  const bottom=this.viewBottom()-r.y,m=this.minimapBounds(),slack=Math.min(m.x1-m.x0,m.y1-m.y0)*.03,vx0=-cam.x/cam.z,vy0=-cam.y/cam.z,vx1=(r.w-cam.x)/cam.z,vy1=(bottom-cam.y)/cam.z;
  if(this.minimapTouch===null&&vx0<=m.x0+slack&&vy0<=m.y0+slack&&vx1>=m.x1-slack&&vy1>=m.y1-slack)return null;
  const room=this.tray?bottom-Math.max(6,this.previewTopInset)-14-this.minimapBelowReserve:Infinity;if(room<34)return null;
  const maxW=Math.min(r.w*.34,this.phoneLandscapeRoom?134:120),maxH=Math.min(r.h*.3,this.phoneLandscapeRoom?96:100,room),scale=Math.min(maxW/(m.x1-m.x0),maxH/(m.y1-m.y0)),w=(m.x1-m.x0)*scale,h=(m.y1-m.y0)*scale,top=r.y+Math.max(6,Math.min(this.previewTopInset,r.h-h-14));
  return{frame:{x:r.x+12,y:top,w:w+6,h:h+6},inner:{x:r.x+15,y:top+3,w,h},x:m.x0,y:m.y0,scale};
 }
 /** Table artwork for the map. While pieces move it is redrawn at most every MINIMAP_REDRAW_MS. */
 private minimapPicture(ctx:CanvasRenderingContext2D,m:MinimapLayout,now:number){
  const t=typeof ctx.getTransform==='function'?ctx.getTransform():null,density=Math.max(1,Math.min(3,t?Math.abs(t.a):1)),width=Math.max(1,Math.round(m.inner.w*density)),height=Math.max(1,Math.round(m.inner.h*density));
  let sum=0;for(const g of this.state.groups)sum=(sum*31+g.id*7+(g.locked?1:0)+Math.round(g.dx)*3+Math.round(g.dy)*5+g.pieces.length)%2147483647;
  const trayHidden=this.tray&&this.trayHidesLoose?1:0,trayReveal=trayHidden?[this.focusedPiece??'',this.drag?.id??'',this.selected??'',this.hintUntil>now?this.hintIds.join(','):''].join(':'):'';
  const key=[width,height,m.x,m.y,m.scale,this.edges?1:0,trayHidden,trayReveal,this.currentTheme,this.state.groups.length,sum,this.variantKey(),this.variantAnimating(now)?Math.floor(now/MINIMAP_REDRAW_MS):''].join('|'),cache=this.minimapCache;
  if(cache&&cache.key===key)return cache.canvas;
  if(cache&&now-cache.at<MINIMAP_REDRAW_MS){if(!this.minimapTimer)this.minimapTimer=setTimeout(()=>{this.minimapTimer=null;this.changed();},MINIMAP_REDRAW_MS);return cache.canvas;}
  const canvas=cache?.canvas??this.platform.createCanvas();canvas.width=width;canvas.height=height;const c=canvas.getContext('2d');if(!c)return null;
  const colors=boardThemeColors(this.currentTheme),b=this.board,s=m.scale*width/m.inner.w;
  c.setTransform(1,0,0,1,0,0);c.fillStyle=this.phoneLandscapeRoom?landscapeRoomColors.table:colors.paper;c.fillRect(0,0,width,height);
  c.setTransform(s,0,0,s,-m.x*s,-m.y*s);c.fillStyle=colors.target;c.fillRect(b.x-9,b.y-9,b.width+18,b.height+18);c.strokeStyle=colors.targetLine;c.lineWidth=1.5/s;c.strokeRect(b.x-9,b.y-9,b.width+18,b.height+18);
  this.drawPieceGroups(c,now,undefined,undefined,'pieces',{rect:{x:0,y:0,w:width,h:height},camera:{x:-m.x*s,y:-m.y*s,z:s}});
  this.minimapCache={canvas,key,at:now};return canvas;
 }
 /** Pieces found by 定位 keep a ring on the map until they are picked up or placed, or MINIMAP_MARK_MS passes. */
 private minimapMarks(now:number){
  const marks=this.locatedMarks;if(!marks)return[];if(marks.until<=now){this.locatedMarks=null;return[];}
  const w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,groupOf=new Map<number,Group>(),points:{x:number;y:number}[]=[];
  for(const group of this.state.groups)for(const id of group.pieces)groupOf.set(id,group);
  marks.ids=marks.ids.filter(id=>{const group=groupOf.get(id);if(!group||group.locked||this.owners[group.id]||this.drag?.id===group.id)return false;const p=this.pieces[id];points.push({x:this.board.x+(p.col+.5)*w+group.dx,y:this.board.y+(p.row+.5)*h+group.dy});return true;});
  if(!marks.ids.length)this.locatedMarks=null;return points;
 }
 private drawMinimap(ctx:CanvasRenderingContext2D,now:number){
  const m=this.minimap=this.minimapLayout();if(!m)return;
  const {frame:f,inner:i}=m,colors=boardThemeColors(this.currentTheme),cam=this.camera,r=this.rect,map=this.minimapPicture(ctx,m,now),at=(x:number,y:number)=>({x:i.x+(x-m.x)*m.scale,y:i.y+(y-m.y)*m.scale});
  ctx.save();ctx.fillStyle=colors.preview;ctx.fillRect(f.x,f.y,f.w,f.h);if(map)ctx.drawImage(map,i.x,i.y,i.w,i.h);
  ctx.beginPath();ctx.rect(i.x,i.y,i.w,i.h);ctx.clip();
  // The current view stays clear and framed; the rest of the table is dimmed a little.
  const v=at(-cam.x/cam.z,-cam.y/cam.z),vw=Math.max(6,r.w/cam.z*m.scale),vh=Math.max(6,(this.viewBottom()-r.y)/cam.z*m.scale),l=Math.min(i.x+i.w,Math.max(i.x,v.x)),t=Math.min(i.y+i.h,Math.max(i.y,v.y)),rr=Math.min(i.x+i.w,Math.max(l,v.x+vw)),bb=Math.min(i.y+i.h,Math.max(t,v.y+vh));
  ctx.fillStyle='rgba(60,40,34,.22)';ctx.fillRect(i.x,i.y,i.w,t-i.y);ctx.fillRect(i.x,bb,i.w,i.y+i.h-bb);ctx.fillRect(i.x,t,l-i.x,bb-t);ctx.fillRect(rr,t,i.x+i.w-rr,bb-t);
  // Rings follow the piece size on the map so many marks do not bury it; the view frame is drawn over them.
  const marks=this.minimapMarks(now);if(marks.length){const ring=Math.max(2.5,Math.min(5,Math.min(this.board.width/this.state.cols,this.board.height/this.state.rows)*m.scale*.6)),line=ring/5;ctx.beginPath();for(const mark of marks){const p=at(mark.x,mark.y);ctx.moveTo(p.x+ring,p.y);ctx.arc(p.x,p.y,ring,0,Math.PI*2);}ctx.strokeStyle='#3d1d0cb3';ctx.lineWidth=3.2*line;ctx.stroke();ctx.strokeStyle='#ffd447';ctx.lineWidth=1.8*line;ctx.stroke();}
  ctx.strokeStyle='#8c3b4f';ctx.lineWidth=2;ctx.strokeRect(v.x,v.y,vw,vh);ctx.strokeStyle='rgba(255,255,255,.75)';ctx.lineWidth=1;ctx.strokeRect(v.x+2,v.y+2,vw-4,vh-4);
  for(const cursor of this.cursors.values()){const p=at(cursor.x,cursor.y);ctx.beginPath();ctx.arc(p.x,p.y,3.5,0,Math.PI*2);ctx.fillStyle=cursor.value.color;ctx.fill();ctx.strokeStyle='#ffffff';ctx.lineWidth=1.2;ctx.stroke();}
  ctx.restore();ctx.strokeStyle=colors.previewLine;ctx.lineWidth=1;ctx.strokeRect(f.x+.5,f.y+.5,f.w-1,f.h-1);
 }
 /** A finger that lands on the map moves the view there, keeping the zoom, and the view follows it until it lifts. */
 private minimapInput(input:Input){
  if(input.type==='key'||input.type==='wheel')return false;
  const touch=this.minimapTouch;
  if(touch===null){
   if(input.type!=='down'||this.pointers.size||this.trayTouch||!this.minimap)return false;
   const p=input.changed[0];if(!p||!inside(p,this.minimap.frame))return false;
   this.minimapTouch=p.id;this.minimapJump(p);return true;
  }
  if(input.type==='move'){const p=input.points.find(point=>point.id===touch);if(p)this.minimapJump(p);return true;}
  if(input.type==='cancel'||input.type==='up'&&input.changed.some(point=>point.id===touch)){this.minimapTouch=null;this.changed();}
  return true;
 }
 private minimapJump(p:Point){
  const m=this.minimap;if(!m)return;const i=m.inner,x=m.x+(Math.min(i.x+i.w,Math.max(i.x,p.x))-i.x)/m.scale,y=m.y+(Math.min(i.y+i.h,Math.max(i.y,p.y))-i.y)/m.scale,z=this.camera.z;
  this.camera={x:this.rect.w/2-x*z,y:(this.viewBottom()-this.rect.y)/2-y*z,z};this.changed();
 }
 private drawPreviewZoom(ctx:CanvasRenderingContext2D){
  const r=this.rect,{area,close}=this.previewLayout(),image=this.previewImageRect();
  ctx.save();ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();ctx.fillStyle='rgba(28,22,18,.82)';ctx.fillRect(r.x,r.y,r.w,r.h);
  ctx.save();ctx.beginPath();ctx.rect(area.x,area.y,area.w,area.h);ctx.clip();ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(this.picture,image.x,image.y,image.w,image.h);ctx.restore();
  ctx.strokeStyle='rgba(255,248,236,.5)';ctx.lineWidth=1;ctx.strokeRect(Math.max(area.x,image.x)+.5,Math.max(area.y,image.y)+.5,Math.min(area.x+area.w,image.x+image.w)-Math.max(area.x,image.x)-1,Math.min(area.y+area.h,image.y+image.h)-Math.max(area.y,image.y)-1);
  ctx.textBaseline='top';ctx.fillStyle='#fff8ec';ctx.font='bold 15px sans-serif';ctx.fillText('原图',r.x+16,close.y+10);
  ctx.font='12px sans-serif';ctx.fillStyle='rgba(255,248,236,.78)';const tip=this.previewView.z>1.01?'双指缩放 · 拖动查看 · 双击还原':'双指或双击放大 · 点空白处关闭',tw=ctx.measureText(tip).width;ctx.fillText(tip,r.x+(r.w-tw)/2,area.y+area.h+11);
  ctx.fillStyle='rgba(255,248,236,.94)';ctx.beginPath();ctx.arc(close.x+close.w/2,close.y+close.h/2,close.w/2,0,Math.PI*2);ctx.fill();ctx.strokeStyle='#5b4337';ctx.lineWidth=2.4;ctx.lineCap='round';ctx.beginPath();const cx=close.x+close.w/2,cy=close.y+close.h/2;ctx.moveTo(cx-6,cy-6);ctx.lineTo(cx+6,cy+6);ctx.moveTo(cx+6,cy-6);ctx.lineTo(cx-6,cy+6);ctx.stroke();
  ctx.restore();
 }
 private trayInput(input:Input){
  if(this.trayTouch){
   const touch=this.trayTouch;
   // Recover a lost lift on the tray so a stale trayTouch never swallows future taps.
   if(input.type==='down'&&(input.changed.some(q=>q.id===touch.id)||input.points.length>0&&!input.points.some(q=>q.id===touch.id))){
    this.endTrayTouch();
   }else{
    const p=input.changed.find(p=>p.id===touch.id)||input.points.find(p=>p.id===touch.id),dx=p?p.x-touch.x:0,dy=p?p.y-touch.y:0,moved=Math.hypot(dx,dy);
    if(input.type==='cancel'){const wasSlider=touch.slider;this.endTrayTouch();if(wasSlider)this.onTrayFloatSizeChange?.(this.trayFloatSize);return true;}
    // Another finger means a pinch or a grip, never a long press or swipe.
    if(input.type==='down'&&input.changed.some(q=>q.id!==touch.id))this.stopTrayLift(touch);
    if(touch.dragBox){
     if(input.type==='move'&&p){
      const v=this.trayLayout(),c=this.clampTrayFloatPos(this.rect.x+(touch.boxOx??0)+dx,this.rect.y+(touch.boxOy??0)+dy,v.r.w,v.r.h);
      this.trayFloatPos={x:c.x-this.rect.x,y:c.y-this.rect.y};
      this.changed();return true;
     }
     if(input.type==='up'&&(input.changed.some(q=>q.id===touch.id)||!input.points.some(q=>q.id===touch.id))){this.endTrayTouch();this.changed();}
     return true;
    }
    if(touch.slider){
     if(input.type==='move'&&p){
      const next=normalizeTrayFloatSize((touch.sliderBase??this.trayFloatSize)+(p.x-touch.x)/Math.max(80,touch.sliderSpan??120));
      if(next!==this.trayFloatSize){
       this.trayFloatSize=next;
       if(this.trayFloatPos){const v=this.trayLayout(),c=this.clampTrayFloatPos(this.rect.x+this.trayFloatPos.x,this.rect.y+this.trayFloatPos.y,v.r.w,v.r.h);this.trayFloatPos={x:c.x-this.rect.x,y:c.y-this.rect.y};}
       this.changed();
      }
      return true;
     }
     if(input.type==='up'&&(input.changed.some(q=>q.id===touch.id)||!input.points.some(q=>q.id===touch.id))){
      const size=this.trayFloatSize;this.endTrayTouch();this.onTrayFloatSizeChange?.(size);this.changed();
     }
     return true;
    }
    if(input.type==='move'&&p){
     // Once a long press lifted the piece, any movement pulls it out onto the table.
     if(touch.lifted&&touch.group!==undefined&&moved>0){this.endTrayTouch();this.beginTrayDrag(touch.group,p,this.isTouchPointer(input));this.changed();return true;}
     if(this.traySwipeEnabled&&touch.swiping){
      if(!touch.turned&&Math.abs(dx)>=TRAY_SWIPE_PX){touch.turned=true;this.turnTrayPage(dx<0?1:-1);this.changed();}
      return true;
     }
     const v=this.trayLayout();
     const horizontal=this.traySwipeEnabled&&Math.abs(dx)>=DRAG_SLOP&&Math.abs(dx)>Math.abs(dy)*(touch.group!==undefined?1.6:1.3)&&(touch.group===undefined||p.y>=v.r.y+v.top-4);
     if(horizontal){
      touch.swiping=true;touch.action=null;this.stopTrayLift(touch);
      if(!touch.turned&&Math.abs(dx)>=TRAY_SWIPE_PX){touch.turned=true;this.turnTrayPage(dx<0?1:-1);this.changed();}
      return true;
     }
     // Diagonal/upward slide (or any slide when horizontal swipe paging is off) pulls that group out onto the table.
     if(touch.group!==undefined&&moved>=DRAG_SLOP){this.endTrayTouch();this.beginTrayDrag(touch.group,p,this.isTouchPointer(input));this.changed();return true;}
    }
    if(moved>9){touch.action=null;this.stopTrayLift(touch);}
    if(input.type==='up'){
     const lifted=input.changed.some(q=>q.id===touch.id);
     if(lifted||!input.points.some(q=>q.id===touch.id)){
      const swipeFlip=this.traySwipeEnabled&&lifted&&touch.swiping&&!touch.turned&&Math.abs(dx)>=20?dx:0;
      const action=!lifted||touch.swiping?null:touch.action;
      this.endTrayTouch();
      if(swipeFlip)this.turnTrayPage(swipeFlip<0?1:-1);
      else action?.();
      this.changed();
     }
    }
    return true;
   }
  }
  if(!this.tray||this.activeTrayReturn()||input.type!=='down')return false;
  const v=this.trayLayout();
  const p=input.changed.find(pt=>this.hitTraySurface(pt,v,true));if(!p)return false;
  if(this.pointers.size){
   const now=Date.now();
   // A resting thumb/palm on the bezel must not block tray interaction or let the tap pass through to pieces underneath.
   if(!this.drag&&!this.pinch&&[...this.pointers.keys()].every(id=>this.gripFinger(id,now))){
    for(const id of [...this.pointers.keys()]){this.pointers.delete(id);this.gripping.add(id);}
    this.pan=null;this.lockedTouch=null;
   }else{
    // Swallow stray touches on the tray while another board gesture is active so they never pierce underneath.
    return true;
   }
  }
  let action:(()=>void)|null=null,drag:number|undefined;const lx=p.x-v.r.x,ly=p.y-v.r.y,on=(b:Rect)=>lx>=b.x&&lx<=b.x+b.w&&ly>=b.y-(b===v.close?0:v.reach)&&ly<=(v.floating?v.top:b.y+b.h);
  const onMode=v.mode?(v.floating?lx>=v.mode.x&&lx<=v.mode.x+v.mode.w&&ly>=v.mode.y-4&&ly<=v.r.h:on(v.mode)):false;
  if(on(v.close))action=()=>{this.trayOpen=false;};
  else if(on(v.hand))action=()=>{this.toggleTrayHand();};
  else if(onMode)action=()=>{this.toggleTrayLandscapeMode();};
  else if(on(v.swipe))action=()=>{this.toggleTraySwipe();};
  else if(on(v.next)){if(v.page<v.pages-1)action=()=>{this.turnTrayPage(1);};}
  else if(on(v.prev)){if(v.start>0)action=()=>{this.turnTrayPage(-1);};}
  else if(v.floating&&v.slider&&ly>=v.r.h-v.foot&&lx>=v.slider.x-16){
   const ratio=Math.max(0,Math.min(1,(lx-v.slider.x)/Math.max(1,v.slider.w))),next=normalizeTrayFloatSize(ratio);
   this.trayFloatSize=next;
   if(this.trayFloatPos){const nextV=this.trayLayout(),c=this.clampTrayFloatPos(this.rect.x+this.trayFloatPos.x,this.rect.y+this.trayFloatPos.y,nextV.r.w,nextV.r.h);this.trayFloatPos={x:c.x-this.rect.x,y:c.y-this.rect.y};}
   this.trayTouch={id:p.id,x:p.x,y:p.y,action:null,slider:true,sliderBase:next,sliderSpan:Math.max(80,v.slider.w)};
   this.changed();return true;
  }
  else if(v.floating&&ly<v.top){
   this.trayTouch={id:p.id,x:p.x,y:p.y,action:null,dragBox:true,boxOx:v.r.x-this.rect.x,boxOy:v.r.y-this.rect.y};
   return true;
  }
  else if(ly>=v.top&&ly<=v.r.h-v.foot){const padX=v.floating?7:8,col=Math.floor((lx-padX)/v.cellW),row=Math.max(0,Math.min(v.rows-1,Math.floor((ly-v.top-v.padTop)/v.cellH)));if(col>=0&&col<v.columns&&row>=0&&row<v.rows){const group=v.groups[v.start+row*v.columns+col];
   // A group another player holds can still be located, but not pulled out.
   if(group&&this.owners[group.id]){this.tell(`${this.owners[group.id].name} 正在移动这组拼块`);action=()=>{this.focusMobilePiece(group.pieces[0]);};}
   else if(group){drag=group.id;action=()=>{if(this.variant?.kind==='wind'&&group.pieces.length===1)this.selected=group.id;if(this.focusMobilePiece(group.pieces[0])){this.locatedMarks={ids:[group.pieces[0]],until:Date.now()+MINIMAP_MARK_MS};this.tell('已定位，直接拖动画布中的拼块');}else this.tell('这块刚被拼好，请选择其他碎片');};}}}
  const touch:NonNullable<PuzzleBoard['trayTouch']>=this.trayTouch={id:p.id,x:p.x,y:p.y,action,group:drag};
  // Held still: the group lifts (the cell pops) and the lift replaces the tap's locate.
  if(drag!==undefined)touch.lift=setTimeout(()=>{touch.lift=null;if(this.trayTouch!==touch||this.destroyed)return;touch.lifted=true;touch.action=null;this.changed();},TRAY_LIFT_MS);
  return true;
 }
 /** True when a dragged tray piece's finger is inside (or swiped below for docked tray) the full-height tray return zone. */
 private inTrayReturnZone(p:Point,r=this.trayLayout().r){
  if(this.trayFloating)return inside(p,r);
  return p.x>=this.rect.x&&p.x<=this.rect.x+this.rect.w&&p.y>=r.y;
 }
 private stopTrayLift(touch:NonNullable<PuzzleBoard['trayTouch']>){if(touch.lift)clearTimeout(touch.lift);touch.lift=null;}
 private endTrayTouch(){const touch=this.trayTouch;if(touch)this.stopTrayLift(touch);this.trayTouch=null;}
 private drawTrayPill(ctx:CanvasRenderingContext2D,rect:Rect,fill:string|null,border:string|null,label:string,ink:string,font:string,fontSize:number,shadowColor?:string,radius=7){
  if(fill){
   if(shadowColor){
    ctx.save();ctx.shadowColor=shadowColor;ctx.shadowBlur=4;ctx.shadowOffsetX=0;ctx.shadowOffsetY=1.5;
    roomRoundPath(ctx,rect,radius);ctx.fillStyle=fill;ctx.fill();ctx.restore();
    ctx.shadowBlur=0;ctx.shadowColor='rgba(0,0,0,0)';ctx.shadowOffsetX=0;ctx.shadowOffsetY=0;
   }else{roomRoundPath(ctx,rect,radius);ctx.fillStyle=fill;ctx.fill();}
  }
  if(border){roomRoundPath(ctx,rect,radius);ctx.strokeStyle=border;ctx.lineWidth=1;ctx.stroke();}
  ctx.font=font;ctx.fillStyle=ink;ctx.fillText(label,rect.x+(rect.w-ctx.measureText(label).width)/2,rect.y+(rect.h-fontSize)/2-(fontSize>13?1:0));
 }
 private drawTraySwipePill(ctx:CanvasRenderingContext2D,rect:Rect,colors:ReturnType<typeof boardThemeColors>,label:string,fontSize:number,shadowColor?:string,radius=7){
  const enabled=this.traySwipeEnabled,fill=enabled?colors.traySwipeOn:colors.traySwipeOff,border=enabled?colors.traySwipeOnLine:colors.traySwipeOffLine,ink=enabled?colors.traySwipeOnInk:colors.traySwipeOffInk;
  if(shadowColor){
   ctx.save();ctx.shadowColor=shadowColor;ctx.shadowBlur=4;ctx.shadowOffsetX=0;ctx.shadowOffsetY=1.5;
   roomRoundPath(ctx,rect,radius);ctx.fillStyle=fill;ctx.fill();ctx.restore();
   ctx.shadowBlur=0;ctx.shadowColor='rgba(0,0,0,0)';ctx.shadowOffsetX=0;ctx.shadowOffsetY=0;
  }else{roomRoundPath(ctx,rect,radius);ctx.fillStyle=fill;ctx.fill();}
  roomRoundPath(ctx,rect,radius);ctx.strokeStyle=border;ctx.lineWidth=enabled?1.2:1;ctx.stroke();
  ctx.font=`bold ${fontSize}px sans-serif`;
  const tw=ctx.measureText(label).width,showDot=rect.w>=44;
  if(showDot){
   const dotR=2.7,gap=4,totalW=dotR*2+gap+tw,startX=rect.x+Math.max(4,(rect.w-totalW)/2),cy=rect.y+rect.h/2;
   ctx.beginPath();ctx.arc(startX+dotR,cy,dotR,0,Math.PI*2);
   if(enabled){ctx.fillStyle=colors.traySwipeOnDot;ctx.fill();}
   else{ctx.strokeStyle=colors.traySwipeOffInk;ctx.lineWidth=1.3;ctx.stroke();}
   ctx.fillStyle=ink;ctx.fillText(label,startX+dotR*2+gap,rect.y+(rect.h-fontSize)/2);
  }else{
   ctx.fillStyle=ink;ctx.fillText(label,rect.x+(rect.w-tw)/2,rect.y+(rect.h-fontSize)/2);
  }
 }
 private traySurfaceKey(v:ReturnType<PuzzleBoard['trayLayout']>,sx:number,sy:number,now:number){
  const visible=v.groups.slice(v.start,v.start+v.pageSize),fade=this.variant?.kind==='fade'&&!!this.grayAtlas,wind=this.variant?.kind==='wind';
  let cells='';
  for(let i=0;i<visible.length;i++){
   const g=visible[i],id=g.pieces[0],lifted=!!this.trayTouch?.lifted&&this.trayTouch.group===g.id?1:0,focused=this.focusedPiece!==null&&g.pieces.includes(this.focusedPiece)?1:0,owned=this.owners[g.id]?1:0;
   const faded=fade&&this.fadeOf(g,id,now)>=.5?1:0,angle=wind&&g.pieces.length===1?Math.round(this.angleOf(id,now)*10):0;
   cells+=`${g.id}:${id}:${g.pieces.length}:${owned}${lifted}${focused}${faded}:${angle}|`;
  }
  const empty=v.groups.length?'':this.state.groups.some(g=>!g.locked&&visibleGroup(g,this.pieces,this.edges))?'L':'D';
  return `${this.imageSerial}|${this.ready?1:0}|${this.atlas?1:0}|${this.grayAtlas?1:0}|${this.currentTheme}|${v.floating?1:0}|${v.compact?1:0}|${v.r.w.toFixed(2)}x${v.r.h.toFixed(2)}|${v.top}|${v.foot}|${v.padTop}:${v.padBottom}|${v.columns}x${v.rows}|${v.start}|${v.page}/${v.pages}|${this.trayHand}|${this.traySwipeEnabled?1:0}|${v.floating?normalizeTrayFloatSize(this.trayFloatSize):0}|${sx}|${sy}|${empty}#${cells}`;
 }
 private paintTrayBody(ctx:CanvasRenderingContext2D,v:ReturnType<PuzzleBoard['trayLayout']>,zoom:number,colors:ReturnType<typeof boardThemeColors>,now:number,density:number,ox:number,oy:number,budget:TrayTileBudget){
  const r=v.r,cardRadius=v.compact?8:10;
  const card:Rect=v.floating?r:{x:r.x+.5,y:r.y+v.top+.5,w:Math.max(1,r.w-1),h:Math.max(1,r.h-v.top-1)};
  ctx.save();if(v.floating){roomRoundPath(ctx,r,10);ctx.clip();}else{ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();}
  ctx.textBaseline='top';
  if(v.floating){
   ctx.fillStyle=colors.tray;ctx.fillRect(r.x,r.y,r.w,r.h);
   ctx.fillStyle=colors.trayHeader;ctx.fillRect(r.x+1,r.y+1,r.w-2,v.top-1);
   ctx.beginPath();ctx.moveTo(r.x+1,r.y+v.top+.5);ctx.lineTo(r.x+r.w-1,r.y+v.top+.5);ctx.strokeStyle=colors.trayLine;ctx.lineWidth=1;ctx.stroke();
  }else{
   // Docked tray leaves the header strip transparent so only the rounded piece card and floating pills cover the table.
   roomRoundPath(ctx,card,cardRadius);ctx.fillStyle=colors.tray;ctx.fill();
  }
  const drawPieces=()=>{
   const visible=v.groups.slice(v.start,v.start+v.pageSize),padX=v.floating?7:8,gridY=r.y+v.top+v.padTop;
   for(let index=0;index<visible.length;index++){const group=visible[index],id=group.pieces[0],cellX=r.x+padX+index%v.columns*v.cellW,cellY=gridY+Math.floor(index/v.columns)*v.cellH,cx=cellX+v.cellW/2,cy=cellY+v.cellH/2,cw=v.cellW-5,ch=v.cellH-5;const lifted=!!this.trayTouch?.lifted&&this.trayTouch.group===group.id;
    // Pieces lie straight and centred inside each cell (symmetrical card padding keeps every row's tabs unclipped).
    if(lifted||group.pieces.includes(this.focusedPiece??-1)){ctx.fillStyle=colors.traySelected;ctx.beginPath();ctx.arc(cx,cy,Math.min(cw,ch)*.52,0,Math.PI*2);ctx.fill();}
    ctx.globalAlpha=this.owners[group.id]?.35:1;if(this.atlas){const pw=this.board.width/this.state.cols,ph=this.board.height/this.state.rows,m=Math.min(pw,ph)*TRAY_TAB_MARGIN,fit=Math.min(cw*TRAY_PIECE_FILL/(pw+2*m),Math.max(ch,v.cellH+2*TRAY_ROW_POKE)*TRAY_PIECE_FILL/(ph+2*m),zoom*this.picture.width/this.board.width/density)*(lifted?1.06:1),dw=(pw+2*m)*fit,dh=(ph+2*m)*fit,angle=group.pieces.length===1?this.angleOf(id,now):0;
    // The tray shows a piece as it lies: grey while faded (from the faded atlas), turned while tilted; otherwise sharp at the screen's pixel size.
    const faded=!!this.grayAtlas&&this.fadeOf(group,id,now)>=.5,tile=faded?null:this.trayTile(id,Math.ceil(dw*density),budget),source=tile??(faded?this.grayAtlas!:this.atlas),s=tile?{x:0,y:0,w:tile.width,h:tile.height}:this.trayPieceSource(id);
    if(angle){ctx.save();ctx.translate(cx,cy);ctx.rotate(angle*Math.PI/180);ctx.drawImage(source,s.x,s.y,s.w,s.h,-dw/2,-dh/2,dw,dh);ctx.restore();}
    // A sharp picture goes on at its own pixel size on whole screen pixels: a second, fractional resample softened every piece.
    else if(tile){const tw=tile.width/density,th=tile.height/density,px=(Math.round((cx-tw/2)*density+ox)-ox)/density,py=(Math.round((cy-th/2)*density+oy)-oy)/density;ctx.drawImage(tile,0,0,tile.width,tile.height,px,py,tw,th);}
    else ctx.drawImage(source,s.x,s.y,s.w,s.h,cx-dw/2,cy-dh/2,dw,dh);}ctx.globalAlpha=1;if(group.pieces.length>1){ctx.fillStyle=colors.trayCountInk;ctx.font='10px sans-serif';ctx.fillText('×'+group.pieces.length,cellX+3,cellY+v.cellH-12);}}
   if(!v.groups.length){ctx.font='12px sans-serif';ctx.fillStyle=colors.trayMuted;const hasLoose=this.state.groups.some(g=>!g.locked&&visibleGroup(g,this.pieces,this.edges));const done=hasLoose?'碎片都在桌面 · 拖回此处可收纳':'所有拼块都已归位';ctx.fillText(done,r.x+(r.w-ctx.measureText(done).width)/2,gridY+(v.rows*v.cellH)/2-6);}
  };
  if(v.floating)drawPieces();
  else{ctx.save();roomRoundPath(ctx,card,cardRadius);ctx.clip();drawPieces();ctx.restore();ctx.strokeStyle=colors.trayLine;ctx.lineWidth=1;roomRoundPath(ctx,card,cardRadius);ctx.stroke();}
  const at=(b:Rect):Rect=>({x:r.x+b.x,y:r.y+b.y,w:b.w,h:b.h});
  const canPrev=v.start>0,canNext=v.page<v.pages-1,handLabel=v.floating?(r.w>=355?(this.trayHand==='left'?'⇄ 右手':'⇄ 左手'):r.w>=290?(this.trayHand==='left'?'⇄右':'⇄左'):'⇄'):v.compact||r.w>=350?(this.trayHand==='left'?'⇄ 右手':'⇄ 左手'):(this.trayHand==='left'?'⇄右':'⇄左');
  const prevLabel=v.floating?(r.w>=310?'‹ 上页':'‹'):v.compact?'‹ 上页':'‹',nextLabel=v.floating&&r.w<300?'下页':'下页 ›';
  const swipeLabel=v.floating?(v.swipe.w>=48?(this.traySwipeEnabled?'横划开':'横划关'):(this.traySwipeEnabled?'划开':'划关')):v.compact&&v.swipe.w>=80?(this.traySwipeEnabled?'横划翻页开':'横划翻页关'):(this.traySwipeEnabled?'横划开':'横划关');
  if(v.floating){
   this.drawTrayPill(ctx,at(v.close),colors.trayCell,colors.trayLine,'×',colors.trayInk,'bold 16px sans-serif',16);
   this.drawTrayPill(ctx,at(v.hand),colors.trayCell,colors.trayLine,handLabel,colors.trayInk,'bold 11px sans-serif',11);
   this.drawTraySwipePill(ctx,at(v.swipe),colors,swipeLabel,v.swipe.w>=48?10:9.5,undefined,7);
   this.drawTrayPill(ctx,at(v.prev),canPrev?colors.trayCell:null,canPrev?colors.trayLine:colors.trayDisabled,prevLabel,canPrev?colors.trayInk:colors.trayDisabled,prevLabel==='‹'?'bold 16px sans-serif':'bold 11px sans-serif',prevLabel==='‹'?16:11);
   ctx.font='bold 11px sans-serif';ctx.fillStyle=colors.trayInk;const label=`${v.page+1}/${v.pages}`;ctx.fillText(label,r.x+(v.prev.x+v.prev.w+v.next.x-ctx.measureText(label).width)/2,r.y+v.prev.y+(v.prev.h-11)/2);
   this.drawTrayPill(ctx,at(v.next),canNext?colors.trayPrimary:null,canNext?colors.trayPrimaryLine:colors.trayDisabled,nextLabel,canNext?colors.trayPrimaryInk:colors.trayDisabled,'bold 11.5px sans-serif',11.5);
   if(v.grip){
    const g=at(v.grip);roomRoundPath(ctx,g,9);ctx.fillStyle=colors.trayCell;ctx.fill();ctx.strokeStyle=colors.trayLine;ctx.lineWidth=.8;ctx.stroke();
    const gripText=g.w>=78?'⋮⋮ 拖动位置':g.w>=46?'⋮⋮ 拖动':'⋮⋮';
    ctx.font='bold 10px sans-serif';ctx.fillStyle=colors.trayMuted;ctx.fillText(gripText,g.x+(g.w-ctx.measureText(gripText).width)/2,g.y+(g.h-10)/2);
   }
   const fy=r.y+r.h-v.foot;
   ctx.fillStyle=colors.trayHeader;ctx.fillRect(r.x+1,fy,r.w-2,v.foot-1);
   ctx.beginPath();ctx.moveTo(r.x+1,fy+.5);ctx.lineTo(r.x+r.w-1,fy+.5);ctx.strokeStyle=colors.trayLine;ctx.lineWidth=1;ctx.stroke();
   if(v.mode)this.drawTrayPill(ctx,at(v.mode),colors.trayMode,colors.trayModeLine,r.w>=290?'⊟ 固底':'⊟ 固定',colors.trayModeInk,'bold 10.5px sans-serif',10.5);
   if(v.slider){
    const tr=at(v.slider),s=normalizeTrayFloatSize(this.trayFloatSize);
    ctx.font='bold 10.5px sans-serif';ctx.fillStyle=colors.trayInk;ctx.fillText('大小',tr.x-26,fy+(v.foot-10.5)/2);
    roomRoundPath(ctx,tr,3);ctx.fillStyle=colors.trayTrack;ctx.fill();
    if(s>0){roomRoundPath(ctx,{x:tr.x,y:tr.y,w:Math.max(6,tr.w*s),h:tr.h},3);ctx.fillStyle=colors.trayPrimary;ctx.fill();}
    const kx=tr.x+tr.w*s,ky=tr.y+tr.h/2;ctx.beginPath();ctx.arc(kx,ky,6.5,0,Math.PI*2);ctx.fillStyle=colors.trayPrimaryInk;ctx.fill();ctx.strokeStyle=colors.trayPrimary;ctx.lineWidth=2;ctx.stroke();
    if(r.w>=270){ctx.font='bold 10px sans-serif';ctx.fillStyle=colors.trayMuted;ctx.fillText(`${v.columns}×${v.rows}`,tr.x+tr.w+6,fy+(v.foot-10)/2);}
   }
   ctx.strokeStyle=colors.trayLine;ctx.lineWidth=1.5;roomRoundPath(ctx,{x:r.x+.75,y:r.y+.75,w:Math.max(1,r.w-1.5),h:Math.max(1,r.h-1.5)},9.5);ctx.stroke();
  }else{
   // Floating header pills and unified pager capsule above the docked card (center stays transparent & unobstructed).
   const shadow=colors.dragShadow;
   this.drawTrayPill(ctx,at(v.close),colors.trayHeader,colors.trayLine,'×',colors.trayInk,v.compact?'bold 14px sans-serif':'bold 15px sans-serif',v.compact?14:15,shadow,8);
   this.drawTrayPill(ctx,at(v.hand),colors.trayHeader,colors.trayLine,handLabel,colors.trayInk,'bold 11px sans-serif',11,shadow,8);
   if(v.mode)this.drawTrayPill(ctx,at(v.mode),colors.trayMode,colors.trayModeLine,r.w>=540?'⊞ 悬浮框':'⊞ 小框',colors.trayModeInk,'bold 11px sans-serif',11,shadow,8);
   this.drawTraySwipePill(ctx,at(v.swipe),colors,swipeLabel,v.compact?10:10.5,shadow,8);
   const cap=at(v.pager);
   ctx.save();ctx.shadowColor=shadow;ctx.shadowBlur=4;ctx.shadowOffsetX=0;ctx.shadowOffsetY=1.5;
   roomRoundPath(ctx,cap,8);ctx.fillStyle=colors.trayHeader;ctx.fill();ctx.restore();
   ctx.shadowBlur=0;ctx.shadowColor='rgba(0,0,0,0)';ctx.shadowOffsetX=0;ctx.shadowOffsetY=0;
   roomRoundPath(ctx,cap,8);ctx.strokeStyle=colors.trayLine;ctx.lineWidth=1;ctx.stroke();
   const prevIn:Rect={x:cap.x+1.5,y:cap.y+1.5,w:Math.max(1,v.prev.w-2),h:Math.max(1,cap.h-3)};
   this.drawTrayPill(ctx,prevIn,canPrev?colors.trayCell:null,canPrev?colors.trayLine:null,prevLabel,canPrev?colors.trayInk:colors.trayDisabled,prevLabel==='‹'?'bold 15px sans-serif':'bold 11px sans-serif',prevLabel==='‹'?15:11,undefined,6.5);
   if(!canPrev){ctx.beginPath();ctx.moveTo(cap.x+v.prev.w+.5,cap.y+4);ctx.lineTo(cap.x+v.prev.w+.5,cap.y+cap.h-4);ctx.strokeStyle=colors.trayDisabled;ctx.lineWidth=1;ctx.stroke();}
   ctx.font='bold 11px sans-serif';ctx.fillStyle=colors.trayInk;const label=`${v.page+1}/${v.pages}`;
   ctx.fillText(label,r.x+(v.prev.x+v.prev.w+v.next.x-ctx.measureText(label).width)/2,cap.y+(cap.h-11)/2);
   const nextIn:Rect={x:r.x+v.next.x+1,y:cap.y+1.5,w:Math.max(1,v.next.w-2.5),h:Math.max(1,cap.h-3)};
   this.drawTrayPill(ctx,nextIn,canNext?colors.trayPrimary:null,canNext?colors.trayPrimaryLine:null,nextLabel,canNext?colors.trayPrimaryInk:colors.trayDisabled,'bold 11.5px sans-serif',11.5,undefined,6.5);
   if(!canNext){ctx.beginPath();ctx.moveTo(r.x+v.next.x+.5,cap.y+4);ctx.lineTo(r.x+v.next.x+.5,cap.y+cap.h-4);ctx.strokeStyle=colors.trayDisabled;ctx.lineWidth=1;ctx.stroke();}
  }
  ctx.restore();
 }
 private drawTray(ctx:CanvasRenderingContext2D){this.trayDraws++;const transform=typeof ctx.getTransform==='function'?ctx.getTransform():null,density=Math.max(1,Math.min(4,transform?Math.abs(transform.a):1));this.trayDensity=density;const v=this.trayLayout(),r=v.r,zoom=this.trayZoom(),colors=boardThemeColors(this.currentTheme),now=Date.now(),ox=transform&&Number.isFinite(transform.e)?transform.e:0,oy=transform&&Number.isFinite(transform.f)?transform.f:0;
  const tray=this.activeTrayReturn(),held=tray&&this.pointers.get(tray.pointer);
  if(tray){
   this.trayTilesPending=false;
   ctx.save();if(v.floating){roomRoundPath(ctx,r,10);ctx.clip();}else{ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();}
   const active=!!(held&&this.inTrayReturnZone(held,r)),radius=Math.min(10,r.h/4),inner={x:r.x+1.5,y:r.y+1.5,w:Math.max(1,r.w-3),h:Math.max(1,r.h-3)};
   ctx.globalAlpha=active?.84:.68;
   roomRoundPath(ctx,inner,radius);ctx.fillStyle=active?colors.traySelected:colors.tray;ctx.fill();
   ctx.globalAlpha=1;
   try{ctx.setLineDash?.([8,6]);}catch{}
   ctx.strokeStyle=active?colors.trayPrimary:colors.trayLine;ctx.lineWidth=active?2:1.5;ctx.stroke();
   try{ctx.setLineDash?.([]);}catch{}
   ctx.textBaseline='top';
   const stow=this.trayHidesLoose;
   const title=active?(stow?'↓ 松手放回托盘':'↓ 松手回到原位'):(stow?'↓ 拖回此处 · 放回托盘':'↓ 拖回此处 · 回到原位'),titleSize=r.h>=80&&r.w>=260?16:13;
   const sub=r.h>=68?(active?(stow?'松开手指，碎片将收回到托盘':'松开手指，碎片立即返回原来位置'):stow?(v.floating?'拖入此处松手收回托盘':'下滑进区松手收回托盘'):(v.floating?'拖入此区域松手即可放回':'往下滑入此区域松手即可放回')):'';
   ctx.font=`bold ${titleSize}px sans-serif`;ctx.fillStyle=colors.trayInk;
   const blockH=sub?titleSize+18:titleSize,ty=r.y+(r.h-blockH)/2;
   ctx.fillText(title,r.x+(r.w-ctx.measureText(title).width)/2,ty);
   if(sub){ctx.globalAlpha=.82;ctx.font='12px sans-serif';ctx.fillStyle=colors.trayMuted;ctx.fillText(sub,r.x+(r.w-ctx.measureText(sub).width)/2,ty+titleSize+6);}
   ctx.restore();return;
  }
  const canCache=!!transform&&transform.b===0&&transform.c===0&&Number.isFinite(transform.a)&&Number.isFinite(transform.d)&&transform.a>0&&transform.d>0&&ctx.globalAlpha===1&&ctx.globalCompositeOperation==='source-over'&&typeof ctx.setTransform==='function'&&!this.trayTouch?.slider;
  const cw=canCache?Math.max(1,Math.ceil(r.w*transform!.a)):0,ch=canCache?Math.max(1,Math.ceil(r.h*transform!.d)):0;
  if(canCache&&cw<=8192&&ch<=8192&&cw*ch*4<=TRAY_SURFACE_BYTES){
   const sx=transform!.a,sy=transform!.d,key=this.traySurfaceKey(v,sx,sy,now),bx=Math.round(r.x*sx+ox),by=Math.round(r.y*sy+oy);
   const cached=this.traySurface;
   if(cached&&!cached.pending&&cached.key===key){
    this.trayTilesPending=false;
    ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.drawImage(cached.canvas,bx,by);ctx.restore();return;
   }
   const budget:TrayTileBudget={count:0,start:this.trayClock(),deferred:false,deferOnly:false};
   try{
    const canvas=cached?.canvas??this.platform.createCanvas();
    if(canvas.width!==cw)canvas.width=cw;
    if(canvas.height!==ch)canvas.height=ch;
    const c=canvas.getContext('2d');if(!c)throw Error('Canvas unavailable');
    c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,cw,ch);
    const localOx=-r.x*sx,localOy=-r.y*sy;
    c.setTransform(sx,0,0,sy,localOx,localOy);
    this.paintTrayBody(c,v,zoom,colors,now,density,localOx,localOy,budget);
    this.traySurface={canvas,key,pending:budget.deferred};
    this.traySurfaceBuilds++;
    ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.drawImage(canvas,bx,by);ctx.restore();
    this.trayTilesPending=budget.deferred;
    if(budget.deferred)this.animateFeedback();
    return;
   }catch{this.releaseTraySurface();}
  }
  const budget:TrayTileBudget={count:0,start:this.trayClock(),deferred:false,deferOnly:!!this.trayTouch?.slider};
  this.paintTrayBody(ctx,v,zoom,colors,now,density,ox,oy,budget);
  this.trayTilesPending=budget.deferred;
  if(budget.deferred)this.animateFeedback();
 }
 /** The atlas area of one piece with its tabs: the tile without the shadow margin around them. */
 private trayPieceSource(id:number){
  const t=this.tile,w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,m=Math.min(w,h)*TRAY_TAB_MARGIN,inset=Math.max(0,t.pad-m)*t.scale;
  return{x:(id%t.columns)*t.w+inset,y:Math.floor(id/t.columns)*t.h+inset,w:Math.max(1,t.w-2*inset),h:Math.max(1,t.h-2*inset)};
 }
 private scheduleExpiry(){if(this.timer)clearTimeout(this.timer);const next=[this.hintUntil,this.underlayUntil].filter(t=>t>Date.now()).sort((a,b)=>a-b)[0];if(next&&next-Date.now()<MAX_TIMER_MS)this.timer=setTimeout(()=>{this.changed();this.scheduleExpiry();},Math.max(1,next-Date.now()+1));}
 /** Only transient feedback owns a continuing animation loop. The last tick
  * also invalidates, erasing expired flashes before the room goes idle. */
 private animateFeedback(){
  const moving=[...this.cursors.values()].some(c=>Math.hypot(c.x-c.value.x,c.y-c.value.y)>.08);
  const remoteMoving=this.remoteOffsets.size>0&&this.state.groups.some(g=>{const pos=this.remoteOffsets.get(g.id);return !!pos&&!!this.owners[g.id]&&!g.locked&&this.drag?.id!==g.id&&Math.hypot(pos.x-g.dx,pos.y-g.dy)>.08;});
  const dragRamping=!!(this.drag?.live&&!this.drag.offsetDone);
  if(this.frame||this.destroyed||this.feedbackHidden)return;
  if(!this.flashes.length&&!this.teamBursts.length&&!moving&&!remoteMoving&&!dragRamping&&!this.trayTilesPending&&this.locateUntil<=Date.now()&&!(this.hintIds.length&&Math.min(this.hintUntil,this.hintPulseUntil)>Date.now())&&!this.variantAnimating(Date.now())){this.frameAt=null;return;}
  const queuedAt=Date.now();
  this.frame=this.platform.frame(timestamp=>{
   this.frame=0;if(this.destroyed||this.feedbackHidden)return;
   // Interpolate only toward the newest authoritative point. Elapsed frame
   // time controls the curve; hidden time never becomes movement or prediction.
   const now=Date.now(),hasTimestamp=Number.isFinite(timestamp),tick=hasTimestamp?timestamp:now,elapsed=this.frameAt===null?now-queuedAt:tick-this.frameAt,dt=Math.max(0,elapsed)||(!hasTimestamp?16:0),amount=1-Math.exp(-dt/CURSOR_SMOOTHING_MS);this.frameAt=tick;this.flashes=this.flashes.filter(f=>f.until>now);if(this.teamBursts.length&&this.teamBursts[0].until<=now)this.teamBursts=this.teamBursts.filter(f=>f.until>now);
   if(this.drag?.live&&!this.drag.offsetDone&&this.applyDragPosition(now))this.publishCursor(this.dragCursorPoint(this.pointers.get(this.drag.pointer)??null));
   for(const c of this.cursors.values()){c.x+=(c.value.x-c.x)*amount;c.y+=(c.value.y-c.y)*amount;if(Math.hypot(c.x-c.value.x,c.y-c.value.y)<=.08){c.x=c.value.x;c.y=c.value.y;}}
   if(this.remoteOffsets.size){
    const byId=new Map(this.state.groups.map(g=>[g.id,g]));
    for(const [id,pos]of this.remoteOffsets){
     const group=byId.get(id);
     if(!group||group.locked||!this.owners[id]||this.drag?.id===id){this.remoteOffsets.delete(id);continue;}
     pos.x+=(group.dx-pos.x)*amount;pos.y+=(group.dy-pos.y)*amount;
     if(Math.hypot(pos.x-group.dx,pos.y-group.dy)<=.08){pos.x=group.dx;pos.y=group.dy;}
    }
   }
   this.trayTilesPending=false;
   this.changed();this.animateFeedback();
  });
 }
 private drawPlacementGrid(ctx:CanvasRenderingContext2D){
  const {board:b,camera:cam,state,rect}=this,w=b.width/state.cols,h=b.height/state.rows,dash=4/cam.z,gap=7/cam.z,period=dash+gap;
  ctx.save();ctx.strokeStyle=boardThemeColors(this.currentTheme).targetGrid;ctx.lineWidth=.6/cam.z;ctx.lineDashOffset=0;
  // Match the PC grid's screen-sized dash/line weight. Some native Canvas
  // versions omit setLineDash; preserve its phase with visible manual segments.
  let nativeDash=false;if(typeof ctx.setLineDash==='function'){try{ctx.setLineDash([dash,gap]);nativeDash=true;}catch{}}
  ctx.beginPath();
  const segment=(x:number,y:number,length:number,vertical:boolean)=>{
   if(nativeDash){ctx.moveTo(x,y);ctx.lineTo(x+(vertical?0:length),y+(vertical?length:0));return;}
   const offset=vertical?y:x,from=Math.max(0,((vertical?-cam.y:-cam.x)/cam.z)-offset),to=Math.min(length,((vertical?rect.h-cam.y:rect.w-cam.x)/cam.z)-offset);
   for(let start=Math.floor(from/period)*period;start<to;start+=period){const end=Math.min(length,start+dash);if(end<=from)continue;ctx.moveTo(x+(vertical?0:start),y+(vertical?start:0));ctx.lineTo(x+(vertical?0:end),y+(vertical?end:0));}
  };
  for(let col=1;col<state.cols;col++){const x=b.x+col*w;if(x>=-cam.x/cam.z&&x<=(rect.w-cam.x)/cam.z)segment(x,b.y,b.height,true);}
  for(let row=1;row<state.rows;row++){const y=b.y+row*h;if(y>=-cam.y/cam.z&&y<=(rect.h-cam.y)/cam.z)segment(b.x,y,b.width,false);}
  ctx.stroke();ctx.restore();
 }
 private drawTableDots(ctx:CanvasRenderingContext2D){
  const r=this.rect,color=boardThemeColors(this.currentTheme).paperDot;
  let pattern=this.dotPatterns.get(ctx);
  if(!pattern||pattern.theme!==this.currentTheme){
   let value:CanvasPattern|null=null;
   // Cache the fixed-screen 20px tile instead of repainting thousands of dots.
   if(typeof ctx.createPattern==='function')try{const tile=this.platform.createCanvas();tile.width=tile.height=20;const c=tile.getContext('2d');if(c){c.fillStyle=color;c.beginPath();c.arc(10,10,.8,0,Math.PI*2);c.fill();value=ctx.createPattern(tile,'repeat');}}catch{}
   pattern={theme:this.currentTheme,value};this.dotPatterns.set(ctx,pattern);
  }
  if(pattern.value){ctx.fillStyle=pattern.value;ctx.fillRect(r.x,r.y,r.w,r.h);return;}
  // Older native Canvas implementations may not support repeating patterns.
  ctx.fillStyle=color;ctx.beginPath();for(let y=Math.floor(r.y/20)*20+10;y<r.y+r.h;y+=20)for(let x=Math.floor(r.x/20)*20+10;x<r.x+r.w;x+=20){ctx.moveTo(x+.8,y);ctx.arc(x,y,.8,0,Math.PI*2);}ctx.fill();
 }
 private drawSnapFeedback(ctx:CanvasRenderingContext2D,now:number){
  const {board:b,camera:cam}=this,w=b.width/this.state.cols,h=b.height/this.state.rows;
  // Bounded warm outline, expanding ring and eight small stars; no screen flash or blur.
  // Paint above all pieces, track the real group, and keep accents screen-sized.
  for(const flash of this.flashes){
   if(flash.until<=now)continue;const group=this.state.groups.find(g=>g.pieces.includes(flash.anchor));if(!group)continue;
   const t=Math.max(0,Math.min(1,(now-flash.startedAt)/(flash.until-flash.startedAt)));
   const alpha=flash.reduced?.62:flash.local?(t<.16?t/.16:t<.55?1-(t-.16)/.39*.18:.82*(1-t)/.45):(t<.16?t/.16*.88:.88*(1-t)/.84);
   const peerColor=flash.color||'#7ebce6';
   ctx.save();ctx.lineJoin='round';ctx.lineCap='round';ctx.globalAlpha=alpha;
   for(const id of flash.ids){
    const piece=this.pieces[id];if(!piece)continue;
    ctx.save();ctx.translate(b.x+piece.col*w+group.dx,b.y+piece.row*h+group.dy);tracePuzzlePath(ctx,this.paths[id]);
    if(flash.local){ctx.strokeStyle='#dab36466';ctx.lineWidth=6/cam.z;ctx.stroke();ctx.strokeStyle='#fff2bb';ctx.lineWidth=2.4/cam.z;ctx.stroke();}
    else{ctx.save();ctx.globalAlpha=alpha*.5;ctx.strokeStyle=peerColor;ctx.lineWidth=5.4/cam.z;ctx.stroke();ctx.restore();ctx.strokeStyle='#fff6dc';ctx.lineWidth=2.2/cam.z;ctx.stroke();}
    ctx.restore();
   }
   const focus=this.pieces[flash.anchor];ctx.translate(b.x+(focus.col+.5)*w+group.dx,b.y+(focus.row+.5)*h+group.dy);ctx.scale(1/cam.z,1/cam.z);
   if(flash.local&&!flash.reduced){
    const ease=1-(1-t)**2,spread=12+25*ease;ctx.globalAlpha=(1-t)*.85;
    ctx.strokeStyle=this.currentTheme==='dark'?'#ffe4a8':'#c18a36';ctx.lineWidth=1.7;ctx.beginPath();ctx.arc(0,0,9+25*ease,0,Math.PI*2);ctx.stroke();
    for(let i=0;i<8;i++){const angle=i*Math.PI/4,x=Math.cos(angle)*spread,y=Math.sin(angle)*spread,r=(i%2?2:3.5)*(1-t*.5);ctx.fillStyle=i%2?'#e5aa52':'#fff2b0';ctx.beginPath();ctx.moveTo(x,y-r);ctx.lineTo(x+r*.65,y);ctx.lineTo(x,y+r);ctx.lineTo(x-r*.65,y);ctx.closePath();ctx.fill();}
   }else if(!flash.local&&!flash.reduced){
    // Teammate snap: four soft sparkles in the teammate's colour (no expanding ring or +XP so own snaps stay primary).
    const ease=1-(1-t)**2,spread=8+18*ease;ctx.globalAlpha=(1-t)*.78;
    for(let i=0;i<4;i++){const angle=Math.PI/4+i*Math.PI/2,x=Math.cos(angle)*spread,y=Math.sin(angle)*spread,r=(i%2?2.1:3.1)*(1-t*.45);ctx.fillStyle=i%2?'#fff6d6':peerColor;ctx.beginPath();ctx.moveTo(x,y-r);ctx.lineTo(x+r*.65,y);ctx.lineTo(x,y+r);ctx.lineTo(x-r*.65,y);ctx.closePath();ctx.fill();}
   }
   if(flash.xp){ctx.globalAlpha=flash.reduced?1:t<.15?t/.15:t<.7?1:(1-t)/.3;ctx.font='700 15px sans-serif';ctx.textAlign='center';ctx.textBaseline='bottom';ctx.fillStyle=this.currentTheme==='dark'?'#ffe4a8':'#896027';ctx.strokeStyle=this.currentTheme==='dark'?'#2b271d':'#fff7df';ctx.lineWidth=3;const y=-36+(flash.reduced?0:3-10*(1-(1-t)**2)),label=`+${flash.xp} XP`;ctx.strokeText(label,0,y);ctx.fillText(label,0,y);}
   ctx.restore();
  }
 }
 /** Dark halo plus a bright line around every loose piece, drawn above everything so a
  * piece resting on the finished area stands out. Too small on screen, each group also
  * gets a screen-sized ring. One path for all pieces keeps a 500-piece table cheap. */
 private drawLocateGlow(ctx:CanvasRenderingContext2D,now:number){
  if(this.locateUntil<=now||this.completionReveal>0)return;
  const {board:b,camera:cam,rect:r}=this,w=b.width/this.state.cols,h=b.height/this.state.rows,elapsed=now-this.locateStartedAt;
  const pulse=.5+.5*Math.cos(elapsed/LOCATE_PULSE_MS*Math.PI*2),alpha=Math.max(0,Math.min(1,elapsed/120,(this.locateUntil-now)/450))*(.5+.5*pulse);
  const x0=-cam.x/cam.z,y0=-cam.y/cam.z,x1=(r.w-cam.x)/cam.z,y1=(r.h-cam.y)/cam.z,small=Math.min(w,h)*cam.z<26,rings:{x:number;y:number}[]=[];
  ctx.save();ctx.beginPath();
  for(const group of this.state.groups){if(group.locked||!visibleGroup(group,this.pieces,this.edges))continue;let gx=0,gy=0;
   for(const id of group.pieces){const p=this.pieces[id],x=b.x+p.col*w+group.dx,y=b.y+p.row*h+group.dy;gx+=x+w/2;gy+=y+h/2;if(x+w<x0||x>x1||y+h<y0||y>y1)continue;appendTurnedPath(ctx,this.paths[id],x,y,group.pieces.length===1?this.angleOf(id,now):0,w/2,h/2);}
   if(small&&group.pieces.length)rings.push({x:gx/group.pieces.length,y:gy/group.pieces.length});}
  ctx.lineJoin='round';ctx.globalAlpha=alpha;ctx.strokeStyle='#3d1d0cb3';ctx.lineWidth=(4.5+2.5*pulse)/cam.z;ctx.stroke();ctx.strokeStyle='#ffd447';ctx.lineWidth=2.2/cam.z;ctx.stroke();
  if(rings.length){const radius=(13+7*(1-pulse))/cam.z;ctx.beginPath();for(const ring of rings){if(ring.x+radius<x0||ring.x-radius>x1||ring.y+radius<y0||ring.y-radius>y1)continue;ctx.moveTo(ring.x+radius,ring.y);ctx.arc(ring.x,ring.y,radius,0,Math.PI*2);}
   ctx.strokeStyle='#3d1d0c99';ctx.lineWidth=4/cam.z;ctx.stroke();ctx.strokeStyle='#ffd447';ctx.lineWidth=2/cam.z;ctx.stroke();}
  ctx.restore();
 }
 private paintPaper(ctx:CanvasRenderingContext2D){
  const {rect:r}=this,colors=boardThemeColors(this.currentTheme),centre=this.phoneLandscapeRoom?landscapeRoomColors.table:colors.paper,edge=this.phoneLandscapeRoom?landscapeRoomColors.tableEdge:colors.paperEdge,radius=this.phoneLandscapeRoom?Math.hypot(r.w*.5,r.h*.55):Math.max(r.w,r.h)*.75,paper=ctx.createRadialGradient(r.x+r.w*.5,r.y+r.h*.45,0,r.x+r.w*.5,r.y+r.h*.45,radius);if(typeof paper?.addColorStop==='function'){paper.addColorStop(0,centre);paper.addColorStop(1,edge);ctx.fillStyle=paper;}else ctx.fillStyle=centre;ctx.fillRect(r.x,r.y,r.w,r.h);if(!this.phoneLandscapeRoom)this.drawTableDots(ctx);
 }
 private releasePaperSurface(){const paper=this.paperSurface;this.paperSurface=null;if(paper){paper.close?.();paper.canvas.width=paper.canvas.height=1;}}
 /** The fixed-screen gradient and repeating dots do not depend on the camera.
  * Rasterize them once at the exact backing-pixel origin. In Android WebViews,
  * JS submission time can omit expensive deferred pattern rasterization. */
 private drawPaper(ctx:CanvasRenderingContext2D){
  if(!this.paperCacheEnabled||this.platform.config.id!=='taptap'||typeof ctx.getTransform!=='function'||ctx.globalAlpha!==1||ctx.globalCompositeOperation!=='source-over'){this.paintPaper(ctx);return;}
  const t=ctx.getTransform(),r=this.rect;
  if(t.b!==0||t.c!==0||!Number.isFinite(t.a)||!Number.isFinite(t.d)||t.a<=0||t.d<=0){this.paintPaper(ctx);return;}
  const x=Math.floor(r.x*t.a+t.e),y=Math.floor(r.y*t.d+t.f),width=Math.ceil((r.x+r.w)*t.a+t.e)-x,height=Math.ceil((r.y+r.h)*t.d+t.f)-y,bytes=width*height*4;
  if(width<1||height<1||width>8192||height>8192||bytes>PAPER_SURFACE_BYTES){this.releasePaperSurface();this.paintPaper(ctx);return;}
  const key=`${r.x}|${r.y}|${r.w}|${r.h}|${this.currentTheme}|${this.phoneLandscapeRoom?1:0}|${t.a}|${t.d}|${t.e}|${t.f}|${ctx.imageSmoothingEnabled?1:0}|${ctx.imageSmoothingQuality}`;
  if(this.paperSurface?.key!==key){
   this.releasePaperSurface();let canvas:HTMLCanvasElement|undefined;
   try{
    canvas=this.platform.createCanvas();canvas.width=width;canvas.height=height;const c=canvas.getContext('2d');if(!c)throw Error('Canvas unavailable');
    c.setTransform(t.a,0,0,t.d,t.e-x,t.f-y);c.imageSmoothingEnabled=ctx.imageSmoothingEnabled;c.imageSmoothingQuality=ctx.imageSmoothingQuality;this.paintPaper(c);
    const paper:PaperSurface={canvas,key,bytes};this.paperSurface=paper;
    if(this.platform.snapshotCanvas)try{void this.platform.snapshotCanvas(canvas).then(snapshot=>{
     if(this.destroyed||this.paperSurface!==paper){snapshot.close();return;}
     paper.image=snapshot.image;paper.close=()=>snapshot.close();paper.canvas.width=paper.canvas.height=1;this.changed();
    }).catch(()=>{});}catch{}
   }catch{if(canvas)canvas.width=canvas.height=1;this.paintPaper(ctx);return;}
  }
  const paper=this.paperSurface!;ctx.save();try{ctx.setTransform(1,0,0,1,0,0);ctx.drawImage(paper.image??paper.canvas,x,y);}finally{ctx.restore();}
 }
 private drawSurface(ctx:CanvasRenderingContext2D){
  const {rect:r,camera:cam}=this,colors=boardThemeColors(this.currentTheme);
  ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();this.drawPaper(ctx);ctx.translate(r.x+cam.x,r.y+cam.y);ctx.scale(cam.z,cam.z);
  // The frame alone extends beyond the image. Grid and snap coordinates stay exact.
  const bx=this.board.x-9,by=this.board.y-9,bw=this.board.width+18,bh=this.board.height+18,radius=8;
  ctx.fillStyle=colors.target;ctx.strokeStyle=colors.targetLine;ctx.lineWidth=1/cam.z;ctx.beginPath();ctx.moveTo(bx+radius,by);ctx.lineTo(bx+bw-radius,by);ctx.quadraticCurveTo(bx+bw,by,bx+bw,by+radius);ctx.lineTo(bx+bw,by+bh-radius);ctx.quadraticCurveTo(bx+bw,by+bh,bx+bw-radius,by+bh);ctx.lineTo(bx+radius,by+bh);ctx.quadraticCurveTo(bx,by+bh,bx,by+bh-radius);ctx.lineTo(bx,by+radius);ctx.quadraticCurveTo(bx,by,bx+radius,by);ctx.closePath();ctx.fill();ctx.stroke();
  if(this.ready&&this.underlay){ctx.save();ctx.globalAlpha=.38;ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='medium';ctx.drawImage(this.picture,this.board.x,this.board.y,this.board.width,this.board.height);ctx.restore();}
  this.drawPlacementGrid(ctx);
 }
 private canvasDensity(ctx:CanvasRenderingContext2D){
  const transform=typeof ctx.getTransform==='function'?ctx.getTransform():null;
  const raw=transform&&Number.isFinite(transform.a)?Math.max(Math.abs(transform.a),Number.isFinite(transform.d)?Math.abs(transform.d):Math.abs(transform.a)):1;
  return Math.max(1,Math.min(4,raw||1));
 }
 private displayOffset(group:Group){
  const smooth=this.owners[group.id]&&!group.locked&&this.drag?.id!==group.id?this.remoteOffsets.get(group.id):undefined;
  return smooth?{dx:smooth.x,dy:smooth.y}:{dx:group.dx,dy:group.dy};
 }
 private remoteOwnedIds(excludeId?:number){
  const ids=new Set<number>();
  for(const group of this.state.groups)if(!group.locked&&group.id!==excludeId&&this.owners[group.id])ids.add(group.id);
  return ids;
 }
 private drawPieceGroups(ctx:CanvasRenderingContext2D,now:number,skip?:number|ReadonlySet<number>,only?:number|ReadonlySet<number>,paint:'all'|'pieces'|'overlays'='all',view:{rect:Rect;camera:{x:number;y:number;z:number}}=this,density=1){
  const {rect:r,camera:cam}=view,w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,colors=boardThemeColors(this.currentTheme);
  const skipped=(id:number)=>skip!==undefined&&(typeof skip==='number'?skip===id:skip.has(id));
  const included=(id:number)=>only===undefined||(typeof only==='number'?only===id:only.has(id));
  const t=this.tile,pad=t.pad,tw=t.w/t.scale,th=t.h/t.scale,vx0=-cam.x/cam.z,vx1=(r.w-cam.x)/cam.z,vy0=-cam.y/cam.z,vy1=(r.h-cam.y)/cam.z;
  const fadeActive=this.variant?.kind==='fade'&&!!this.grayAtlas,windActive=this.variant?.kind==='wind';
  const nativeScale=this.ready?Math.min(this.picture.width/this.board.width,this.picture.height/this.board.height):0;
  let crispEligible=this.ready&&!!this.atlas&&paint!=='overlays'&&!(this.pan||this.pinch)&&nativeScale>t.scale*CRISP_NATIVE_RATIO&&cam.z*density>t.scale*CRISP_ZOOM_RATIO;
  if(crispEligible&&only===undefined&&cam.z*density<t.scale*CRISP_CROWD_ZOOM_RATIO){
   // When 50+ tiny loose pieces crowd a low-zoom viewport, the pre-baked atlas is already close to screen resolution;
   // skipping hundreds of synchronous bezier-clipped 2K overpaints avoids 250ms+ stalls while keeping close-ups 100% HD.
   let visibleLoose=0;
   for(const group of this.state.groups){
    if(group.locked||skipped(group.id)||this.owners[group.id]||!this.groupVisible(group,now))continue;
    const {dx,dy}=this.displayOffset(group);
    for(const id of group.pieces){
     const p=this.pieces[id],x=this.board.x+p.col*w+dx,y=this.board.y+p.row*h+dy;
     if(x+w+pad<vx0||x-pad>vx1||y+h+pad<vy0||y-pad>vy1)continue;
     if(++visibleLoose>CRISP_CROWD_MAX){crispEligible=false;break;}
    }
    if(!crispEligible)break;
   }
  }
  const prevSmoothing=ctx.imageSmoothingEnabled,prevQuality=ctx.imageSmoothingQuality;
  if(paint!=='overlays'){ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='medium';}
  // Keep placed pieces below every loose group without reordering synced state.
  // Within each layer, preserve the existing raiseGroup / hit-testing order.
  const placedPicture=this.ready&&!!this.atlas&&paint!=='overlays'&&only===undefined;
  try{
  for(const locked of only!==undefined?[false]:[true,false]){const layer=locked&&placedPicture?this.placedLayer():null;if(layer)ctx.drawImage(layer,this.board.x,this.board.y,this.board.width,this.board.height);
  if(locked&&layer&&!fadeActive)continue;
  for(const group of this.state.groups){if(skipped(group.id)||!included(group.id)||group.locked!==locked||!this.groupVisible(group,now))continue;const owner=locked?undefined:this.owners[group.id],{dx,dy}=this.displayOffset(group);
   const lift=view===this&&!locked&&this.drag?.id===group.id?this.dragLift(group):null;
   if(lift&&paint!=='overlays'){
    // One silhouette under the whole group, so seams inside it never darken.
    ctx.save();ctx.translate(lift.x+2.5/cam.z,lift.y+7/cam.z);ctx.scale(lift.s,lift.s);ctx.translate(-lift.x,-lift.y);ctx.beginPath();
    for(const id of group.pieces){const p=this.pieces[id];appendTurnedPath(ctx,this.paths[id],this.board.x+p.col*w+dx,this.board.y+p.row*h+dy,group.pieces.length===1?this.angleOf(id,now):0,w/2,h/2);}
    ctx.fillStyle=colors.dragShadow;ctx.fill();ctx.restore();
   }
   const isDragged=!locked&&this.drag?.id===group.id,isSelected=!locked&&this.selected===group.id&&this.rotatable(group),single=group.pieces.length===1;
   const crispGroup=crispEligible&&!locked&&!owner&&(!isDragged||group.pieces.length<=CRISP_LIVE_GROUP_MAX);
   for(const id of group.pieces){const p=this.pieces[id],x=this.board.x+p.col*w+dx,y=this.board.y+p.row*h+dy;if(x+w+pad<vx0||x-pad>vx1||y+h+pad<vy0||y-pad>vy1)continue;
    const isFocused=!locked&&this.focusedPiece===id;
    const hasOverlay=paint!=='pieces'&&(!!owner||isDragged||isFocused||isSelected);
    if(paint==='overlays'&&!hasOverlay)continue;
    const fade=fadeActive?this.fadeOf(group,id,now):0;
    if(locked&&layer&&fade===0&&!hasOverlay)continue;
    const angle=windActive&&single?this.angleOf(id,now):0;
    if(!lift&&!angle&&!hasOverlay&&this.atlas&&paint!=='overlays'&&fade===0&&!(locked&&layer)){
     ctx.translate(x,y);ctx.drawImage(this.atlas,(id%t.columns)*t.w,Math.floor(id/t.columns)*t.h,t.w,t.h,-pad,-pad,tw,th);
     if(crispGroup)this.paintPieceBody(ctx,id,this.picture,true,true);
     ctx.translate(-x,-y);
     continue;
    }
    ctx.save();if(lift){ctx.translate(lift.x,lift.y);ctx.scale(lift.s,lift.s);ctx.translate(-lift.x,-lift.y);}ctx.translate(x,y);
    if(angle){ctx.translate(w/2,h/2);ctx.rotate(angle*Math.PI/180);ctx.translate(-w/2,-h/2);}
    if(paint!=='overlays'){
     // Faded: the grey tile instead of the colour one, or over it while the colour comes back.
     if(!(locked&&layer)&&fade<1){if(this.atlas){ctx.drawImage(this.atlas,(id%t.columns)*t.w,Math.floor(id/t.columns)*t.h,t.w,t.h,-pad,-pad,tw,th);if(crispGroup&&fade===0)this.paintPieceBody(ctx,id,this.picture,true,true);}else{tracePuzzlePath(ctx,this.paths[id]);ctx.fillStyle=colors.piecePlaceholder;ctx.fill();ctx.strokeStyle=colors.pieceLine;ctx.lineWidth=.8/cam.z;ctx.stroke();}}
     if(fade>0&&this.grayAtlas){const alpha=ctx.globalAlpha;if(fade<1)ctx.globalAlpha=alpha*fade;ctx.drawImage(this.grayAtlas,(id%t.columns)*t.w,Math.floor(id/t.columns)*t.h,t.w,t.h,-pad,-pad,tw,th);ctx.globalAlpha=alpha;}
    }
    if(paint!=='pieces'){
    if(owner||isDragged||isFocused){tracePuzzlePath(ctx,this.paths[id]);ctx.strokeStyle=owner?.color||colors.focus;ctx.lineWidth=(owner&&this.phoneLandscapeRoom?2.5:2)/cam.z;ctx.stroke();}
    else if(isSelected){tracePuzzlePath(ctx,this.paths[id]);ctx.strokeStyle='#f0b44c';ctx.lineWidth=3/cam.z;ctx.stroke();}
    }
    ctx.restore();
   }
   if(paint!=='pieces'&&owner&&group.pieces.length&&!this.cursorShown(owner)){const p=this.pieces[group.pieces[0]],x=this.board.x+p.col*w+dx,y=this.board.y+p.row*h+dy,hasDecoration=!!(owner.decoration&&this.drawDecoration);ctx.save();ctx.translate(x,y-7/cam.z);ctx.scale(1/cam.z,1/cam.z);ctx.font='11px sans-serif';const name=`${owner.name}${owner.level!==undefined?' Lv.'+owner.level:''}`,width=Math.min(190,ctx.measureText(name).width+12);
    if(this.phoneLandscapeRoom){if(!hasDecoration)this.drawPlayerArrow(ctx,owner.color);const labelX=hasDecoration?27:19;roomRoundPath(ctx,{x:labelX,y:-15,w:width,h:20},8);ctx.fillStyle=owner.color;ctx.fill();ctx.fillStyle='#ffffff';ctx.textBaseline='top';ctx.fillText(name,labelX+6,-11,width-12);}
    else{ctx.fillStyle=colors.label;ctx.fillRect(0,-15,width,19);ctx.fillStyle=colors.labelInk;ctx.textBaseline='top';ctx.fillText(name,5,-12,width-10);}ctx.restore();}
  }}
  }finally{
   if(paint!=='overlays'){ctx.imageSmoothingEnabled=prevSmoothing;if(prevQuality!==undefined)ctx.imageSmoothingQuality=prevQuality;}
  }
 }
 /** A live world overlay shared by direct, gesture-cache and drag-cache drawing.
  * Nothing animated is baked into the cached piece artwork. */
 private drawHintFeedback(ctx:CanvasRenderingContext2D,now:number){
  if(this.completionReveal>0||this.hintUntil<=now||!this.hintIds.length)return;
  const z=this.camera.z,w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,colors=boardThemeColors(this.currentTheme),badgeColor=this.currentTheme==='dark'?boardThemeColors('light').hint:colors.hint;
  const badge=(x:number,y:number,index:number,scale=1)=>{ctx.save();ctx.translate(x,y);ctx.scale(1/(z*scale),1/(z*scale));ctx.globalAlpha=1;ctx.beginPath();ctx.arc(0,0,11,0,Math.PI*2);ctx.fillStyle=badgeColor;ctx.fill();ctx.fillStyle='#ffffff';ctx.font='bold 13px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(String(index+1),0,0);ctx.restore();};
  for(const [index,id]of this.hintIds.entries()){
   const group=this.state.groups.find(g=>g.pieces.includes(id));if(!group||group.locked)continue;
   const p=this.pieces[id],x=this.board.x+p.col*w,y=this.board.y+p.row*h,lift=this.drag?.id===group.id?this.dragLift(group):null,cx=x+group.dx+w/2,cy=y+group.dy+h/2,from=lift?{x:lift.x+(cx-lift.x)*lift.s,y:lift.y+(cy-lift.y)*lift.s}:{x:cx,y:cy},to={x:x+w/2,y:y+h/2};
   ctx.save();ctx.strokeStyle=colors.hintLine;ctx.lineWidth=1/z;ctx.globalAlpha=.6;ctx.lineDashOffset=0;
   let dashed=false;if(typeof ctx.setLineDash==='function')try{ctx.setLineDash([5/z,4/z]);dashed=true;}catch{}
   ctx.beginPath();if(dashed){ctx.moveTo(from.x,from.y);ctx.lineTo(to.x,to.y);}else{const dx=to.x-from.x,dy=to.y-from.y,length=Math.hypot(dx,dy);for(let start=0;start<length;start+=9/z){const end=Math.min(length,start+5/z);ctx.moveTo(from.x+dx*start/length,from.y+dy*start/length);ctx.lineTo(from.x+dx*end/length,from.y+dy*end/length);}}ctx.stroke();ctx.restore();
   ctx.save();ctx.translate(x,y);tracePuzzlePath(ctx,this.paths[id]);ctx.strokeStyle=colors.hintLine;ctx.lineWidth=2/z;ctx.stroke();badge(w/2,h/2,index);ctx.restore();
   ctx.save();if(lift){ctx.translate(lift.x,lift.y);ctx.scale(lift.s,lift.s);ctx.translate(-lift.x,-lift.y);}ctx.translate(x+group.dx,y+group.dy);{const angle=group.pieces.length===1?this.angleOf(id,now):0;if(angle){ctx.translate(w/2,h/2);ctx.rotate(angle*Math.PI/180);ctx.translate(-w/2,-h/2);}}tracePuzzlePath(ctx,this.paths[id]);ctx.strokeStyle=colors.hintLine;ctx.lineWidth=3.5/(z*(lift?.s??1));ctx.globalAlpha=.65+.35*(.5+.5*Math.sin(now*Math.PI*2/1200));ctx.stroke();badge(w/2,h/2,index,lift?.s??1);ctx.restore();
  }
 }
 private assistDrop(group:Group){
  const unit=Math.min(this.board.width/this.state.cols,this.board.height/this.state.rows),reach=unit*DROP_ASSIST;
  // Never pulled toward a piece the room holds somewhere else (tilted, or kept on this device).
  const blocked=new Set(Object.keys(this.owners).map(Number));for(const id of this.shadowOffsets(group.id).keys())blocked.add(id);
  const to=dropAssistOffset(this.state,group.id,reach,blocked);if(to)moveGroup(this.state,group.id,to.dx,to.dy);
 }
 /** The held group is drawn slightly larger around the holding finger, so the
  * finger keeps its spot on the piece while the edges lift. Drawing only. */
 private dragLift(group:Group){
  const drag=this.drag,p=drag&&this.pointers.get(drag.pointer);if(!p)return null;
  const anchor=this.world(p),w=this.board.width/this.state.cols,h=this.board.height/this.state.rows;let far=0;
  for(const id of group.pieces){const piece=this.pieces[id],x=this.board.x+piece.col*w+group.dx,y=this.board.y+piece.row*h+group.dy;far=Math.max(far,Math.hypot(Math.max(Math.abs(x-anchor.x),Math.abs(x+w-anchor.x)),Math.max(Math.abs(y-anchor.y),Math.abs(y+h-anchor.y))));}
  return{x:anchor.x,y:anchor.y,s:1+Math.min(DRAG_LIFT_SCALE,DRAG_LIFT_PX/Math.max(1,far*this.camera.z))};
 }
 /** Placed pieces become the picture itself, kept in one board-sized layer at up to
  * the picture's native resolution (bounded by PLACED_LAYER_MAX_PIXELS/SIDE). A snap
  * repaints only the new pieces with their placed neighbours. Canvas clips leave faint
  * anti-aliased gaps along shared edges, so the mask is the outlines filled and stroked
  * 2 layer pixels wide, then filled from the source image (source-in): no edge, seam or
  * shadow is left between placed pieces, and a loose piece lying on top keeps the only
  * outline and shadow in sight. A restart or new image repaints it all. */
 private placedLayerSize(){
  const b=this.board,nativeScale=Math.min(this.picture.width/b.width,this.picture.height/b.height);
  const maxScale=Math.min(Math.sqrt(PLACED_LAYER_MAX_PIXELS/(b.width*b.height)),PLACED_LAYER_MAX_SIDE/Math.max(b.width,b.height));
  const scale=Math.min(Math.max(this.tile.scale,nativeScale),maxScale);
  const exact=scale>=nativeScale&&nativeScale>=this.tile.scale&&this.picture.width<=PLACED_LAYER_MAX_SIDE&&this.picture.height<=PLACED_LAYER_MAX_SIDE&&this.picture.width*this.picture.height<=PLACED_LAYER_MAX_PIXELS;
  return {width:exact?this.picture.width:Math.max(1,Math.round(b.width*scale)),height:exact?this.picture.height:Math.max(1,Math.round(b.height*scale))};
 }
 private placedLayer():HTMLCanvasElement|null{
  const ids:number[]=[];for(const group of this.state.groups)if(group.locked)ids.push(...group.pieces);
  if(!ids.length){this.releasePlacedSurface();return null;}
  let surface=this.placedSurface,added=ids;
  if(surface&&surface.serial===this.imageSerial){const fresh=ids.filter(id=>!surface!.ids.has(id));if(surface.ids.size+fresh.length===ids.length){if(!fresh.length)return surface.canvas;added=fresh;}else surface=null;}else surface=null;
  const b=this.board,cols=this.state.cols,w=b.width/cols,h=b.height/this.state.rows,tab=Math.min(w,h)*.26;
  try{
   const full=!surface;
   if(!surface){const canvas=this.placedSurface?.canvas??this.platform.createCanvas(),size=this.placedLayerSize();canvas.width=size.width;canvas.height=size.height;surface={canvas,serial:this.imageSerial,ids:new Set(),scratch:this.placedSurface?.scratch};this.placedSurface=surface;}
   const layer=surface.canvas,sx=layer.width/b.width,sy=layer.height/b.height;
   const placed=new Set(ids),paint=new Set(added);for(const id of added)for(const next of [id-cols,id+cols,...(id%cols?[id-1]:[]),...((id+1)%cols?[id+1]:[])])if(placed.has(next))paint.add(next);
   let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
   for(const id of paint){const p=this.pieces[id];left=Math.min(left,p.col*w-tab);top=Math.min(top,p.row*h-tab);right=Math.max(right,(p.col+1)*w+tab);bottom=Math.max(bottom,(p.row+1)*h+tab);}
   // Whole layer pixels, so an incremental patch lands on the layer without resampling.
   const x0=Math.max(0,Math.floor(left*sx)),y0=Math.max(0,Math.floor(top*sy)),x1=Math.min(layer.width,Math.ceil(right*sx)),y1=Math.min(layer.height,Math.ceil(bottom*sy));
   if(x1<=x0||y1<=y0)throw Error('Empty placed patch');
   const target=full?layer:(surface.scratch??=this.platform.createCanvas());if(!full){target.width=x1-x0;target.height=y1-y0;}
   const c=target.getContext('2d');if(!c)throw Error('Canvas unavailable');
   c.save();c.setTransform(sx,0,0,sy,full?0:-x0,full?0:-y0);c.beginPath();
   for(const id of paint){const p=this.pieces[id];appendPuzzlePath(c,this.paths[id],p.col*w,p.row*h);}
   c.fillStyle=c.strokeStyle='#000';c.lineJoin='round';c.lineWidth=2/sx;c.fill();c.stroke();
   const px=this.picture.width/b.width,py=this.picture.height/b.height,bx=x0/sx,by=y0/sy,bw=(x1-x0)/sx,bh=(y1-y0)/sy;
   c.globalCompositeOperation='source-in';c.imageSmoothingEnabled=true;c.imageSmoothingQuality='high';c.drawImage(this.picture,bx*px,by*py,bw*px,bh*py,bx,by,bw,bh);c.restore();
   if(!full){const l=layer.getContext('2d');if(!l)throw Error('Canvas unavailable');l.save();l.setTransform(1,0,0,1,0,0);l.drawImage(target,x0,y0);l.restore();target.width=target.height=1;}
   for(const id of added)surface.ids.add(id);return layer;
  }catch{this.releasePlacedSurface();return null;}
 }
 private releasePlacedSurface(){const placed=this.placedSurface;this.placedSurface=null;if(placed){placed.canvas.width=placed.canvas.height=1;if(placed.scratch)placed.scratch.width=placed.scratch.height=1;}}
 private releaseDragSurface(){this.dragSurface=null;}
 /** While a player holds a group, their shared cursor carries the one name and pointer;
  * the group keeps only its coloured outline. Without an on-screen cursor the group is labelled. */
 private cursorShown(owner:Owner){
  const cursor=owner.playerId?this.cursors.get(owner.playerId):undefined;if(!cursor)return false;
  const p=this.worldToScreen(cursor),r=this.rect;return p.x>=r.x&&p.y>=r.y&&p.x<=r.x+r.w&&p.y<=r.y+r.h;
 }
 private drawTeamBursts(ctx:CanvasRenderingContext2D,now:number){
  if(!this.teamBursts.length||this.completionReveal>0)return;
  const {board:b,camera:cam}=this,w=b.width/this.state.cols,h=b.height/this.state.rows,dark=this.currentTheme==='dark';
  for(const burst of this.teamBursts){
   if(burst.until<=now)continue;const group=this.state.groups.find(g=>g.pieces.includes(burst.a)),pa=this.pieces[burst.a],pb=this.pieces[burst.b];if(!group||!pa||!pb)continue;
   const t=Math.max(0,Math.min(1,(now-burst.startedAt)/(burst.until-burst.startedAt))),ease=1-(1-t)**3,radius=14+(burst.reduced?0:16*ease);
   ctx.save();ctx.translate(b.x+((pa.col+pb.col)/2+.5)*w+group.dx,b.y+((pa.row+pb.row)/2+.5)*h+group.dy);ctx.scale(1/cam.z,1/cam.z);
   // A soft two-colour halo on the seam; reduced motion keeps only this, briefly.
   ctx.globalAlpha=burst.reduced?.7*(1-t):Math.min(1,t/.08)*(1-t)*.8;ctx.lineWidth=4;
   ctx.strokeStyle=burst.colors[0];ctx.beginPath();ctx.arc(0,0,radius,Math.PI*.5,Math.PI*1.5);ctx.stroke();
   ctx.strokeStyle=burst.colors[1];ctx.beginPath();ctx.arc(0,0,radius,-Math.PI*.5,Math.PI*.5);ctx.stroke();
   if(!burst.reduced){
    // Twelve fixed particles: hearts and diamond sparkles alternate, two of each colour in turn.
    ctx.globalAlpha=t<.1?t/.1:t>.65?(1-t)/.35:1;
    for(let i=0;i<12;i++){
     const angle=i*Math.PI/6+.26,reach=18+(i%3)*9+34*ease,x=Math.cos(angle)*reach,y=Math.sin(angle)*reach-22*t,size=(i%2?3.2:6.2)*(1-.35*t);
     ctx.fillStyle=burst.colors[i%4<2?0:1];ctx.beginPath();
     if(i%2){ctx.moveTo(x,y-size);ctx.lineTo(x+size*.6,y);ctx.lineTo(x,y+size);ctx.lineTo(x-size*.6,y);ctx.closePath();}
     else{ctx.moveTo(x,y+size*.9);ctx.bezierCurveTo(x-size*1.4,y-size*.1,x-size*.6,y-size*1.2,x,y-size*.35);ctx.bezierCurveTo(x+size*.6,y-size*1.2,x+size*1.4,y-size*.1,x,y+size*.9);}
     ctx.fill();
    }
    const rise=-40-14*ease;ctx.textAlign='center';ctx.textBaseline='bottom';ctx.lineJoin='round';
    ctx.font='800 17px sans-serif';ctx.lineWidth=4;ctx.strokeStyle=dark?'#2b271d':'#fff7ef';ctx.fillStyle=dark?'#ffd3de':'#d2547a';ctx.strokeText('默契拼合！',0,rise);ctx.fillText('默契拼合！',0,rise);
    ctx.font='700 11px sans-serif';ctx.lineWidth=3;ctx.fillStyle=dark?'#f4e6d4':'#6b4a3a';ctx.strokeText(burst.names,0,rise+15,180);ctx.fillText(burst.names,0,rise+15,180);
   }
   ctx.restore();
  }
 }
 /** A few small sparkles over a piece while it regains its colour. */
 private drawFadeSparkles(ctx:CanvasRenderingContext2D,now:number){
  if(this.variant?.kind!=='fade'||!this.colorAt.size||this.completionReveal>0||reducedMotion())return;
  const {board:b,camera:cam}=this,w=b.width/this.state.cols,h=b.height/this.state.rows;
  this.colorAt.forEach((at,id)=>{
   const k=(now-at)/FADE_IN_MS,piece=this.pieces[id];if(k<0||k>=1||!piece)return;const group=this.state.groups.find(g=>g.pieces.includes(id));if(!group)return;
   ctx.save();ctx.translate(b.x+(piece.col+.5)*w+group.dx,b.y+(piece.row+.5)*h+group.dy);ctx.scale(1/cam.z,1/cam.z);ctx.globalAlpha=Math.sin(k*Math.PI);ctx.fillStyle='#fff3c4';
   for(let i=0;i<3;i++){const a=id*1.7+i*2.1,r=6+10*k+i*3,x=Math.cos(a)*r,y=Math.sin(a)*r-10*k,s=(i?2.4:3.6)*(1-k*.4);ctx.beginPath();ctx.moveTo(x,y-s);ctx.lineTo(x+s*.6,y);ctx.lineTo(x,y+s);ctx.lineTo(x-s*.6,y);ctx.closePath();ctx.fill();}
   ctx.restore();
  });
 }
 /** The round honey 「旋转」 button beside the selected piece's top-right corner, inside the table and clear of the
  * piece (on its left when the right side has no room). Hidden while nothing that can turn is selected. */
 private drawRotateButton(ctx:CanvasRenderingContext2D){
  this.rotateRect=null;const group=this.selected===null?undefined:this.state.groups.find(g=>g.id===this.selected);
  if(!this.rotatable(group)||!this.ready||this.previewLarge||this.completionReveal>0||this.trayDrag||this.drag?.id===group.id&&this.drag.live)return;
  const r=this.rect,cam=this.camera,b=this.board,w=b.width/this.state.cols,h=b.height/this.state.rows,p=this.pieces[group.pieces[0]],z=cam.z,R=ROTATE_BUTTON_R,bottom=this.viewBottom();
  const cx=r.x+cam.x+(b.x+(p.col+.5)*w+group.dx)*z,cy=r.y+cam.y+(b.y+(p.row+.5)*h+group.dy)*z,half=(Math.max(w,h)/2+Math.min(w,h)*.27)*z;
  if(cx<r.x||cx>r.x+r.w||cy<r.y||cy>bottom)return;
  let x=cx+half+ROTATE_BUTTON_GAP+R;if(x+R>r.x+r.w-4)x=cx-half-ROTATE_BUTTON_GAP-R;
  x=Math.max(r.x+R+4,Math.min(r.x+r.w-R-4,x));const y=Math.max(r.y+R+4,Math.min(bottom-R-4,cy-half+R));
  this.rotateRect={x,y,r:R};
  ctx.save();ctx.shadowColor='rgba(0,0,0,.3)';ctx.shadowBlur=12;ctx.shadowOffsetY=4;ctx.beginPath();ctx.arc(x,y,R,0,Math.PI*2);ctx.fillStyle=this.rotateTouch!==null?'#a9611a':'#c9781f';ctx.fill();ctx.restore();
  ctx.save();ctx.beginPath();ctx.arc(x,y,R-1,0,Math.PI*2);ctx.strokeStyle='#ffffff';ctx.lineWidth=2;ctx.stroke();
  // A clockwise arrow as a path: older system fonts lack ⟳.
  const ay=y-5,ar=7,end=Math.PI*1.3,ex=x+Math.cos(end)*ar,ey=ay+Math.sin(end)*ar,tx=-Math.sin(end),ty=Math.cos(end);
  ctx.lineWidth=2.2;ctx.lineCap='round';ctx.beginPath();ctx.arc(x,ay,ar,-Math.PI*.3,end);ctx.stroke();
  ctx.fillStyle='#ffffff';ctx.beginPath();ctx.moveTo(ex+tx*4.5,ey+ty*4.5);ctx.lineTo(ex-ty*3.6-tx*1.2,ey+tx*3.6-ty*1.2);ctx.lineTo(ex+ty*3.6-tx*1.2,ey-tx*3.6-ty*1.2);ctx.closePath();ctx.fill();
  ctx.font='bold 10px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('旋转',x,y+11);ctx.restore();
 }
 /** A finger on 「旋转」 turns the selected piece when it lifts there; it never reaches the table. */
 private rotateInput(input:Input){
  if(input.type==='key'||input.type==='wheel')return false;
  const touch=this.rotateTouch;
  if(touch!==null){
   if(input.type==='cancel'){this.rotateTouch=null;this.changed();return false;}
   if(input.type==='up'&&input.changed.some(p=>p.id===touch)){const p=input.changed.find(q=>q.id===touch)!,b=this.rotateRect;this.rotateTouch=null;if(b&&Math.hypot(p.x-b.x,p.y-b.y)<=b.r+12)this.rotateSelected();this.changed();return true;}
   return input.type==='move'&&input.points.every(p=>p.id===touch);
  }
  if(input.type!=='down'||!this.rotateRect||this.pointers.size||this.trayTouch)return false;
  const p=input.changed[0],b=this.rotateRect;if(!p||Math.hypot(p.x-b.x,p.y-b.y)>b.r+6)return false;
  this.rotateTouch=p.id;this.changed();return true;
 }
 private drawPlayerArrow(ctx:CanvasRenderingContext2D,color:string){
  ctx.beginPath();ctx.moveTo(1,1);ctx.lineTo(1,19);ctx.lineTo(6,14);ctx.lineTo(10,23);ctx.lineTo(14,21);ctx.lineTo(10,13);ctx.lineTo(18,13);ctx.closePath();ctx.fillStyle=color;ctx.fill();ctx.strokeStyle='#ffffff';ctx.lineWidth=1;ctx.stroke();
 }
 /** All pointer decorations point toward their top-left corner, matching the default arrow tip at (p.x, p.y). */
 private cursorDecorationRect(p:{x:number;y:number}):Rect{
  return{x:p.x,y:p.y,w:26,h:26};
 }
 private releaseGestureSurface(){this.gestureSurface=null;}
 private releaseIdleSurface(){this.idleSurface=null;}
 private releaseSurfaceBuffer(){this.dragSurface=null;this.gestureSurface=null;this.idleSurface=null;this.warmSurface=null;if(this.surfaceBuffer){this.surfaceBuffer.width=this.surfaceBuffer.height=1;this.surfaceBuffer=null;}}
 private groupsKey(skip?:number|ReadonlySet<number>,visibleAt?:number){
  let h1=0x811c9dc5,h2=0x9e3779b9,count=0;
  const mix=(v:number)=>{h1=Math.imul(h1^v,0x01000193);h2=Math.imul(h2^(v+0x517cc1b7),0x85ebca6b);};
  const mixNum=(v:number)=>{hashF64[0]=v;mix(hashU32[0]);mix(hashU32[1]);};
  const skipped=(id:number)=>skip!==undefined&&(typeof skip==='number'?skip===id:skip.has(id));
  for(const g of this.state.groups){
   if(skipped(g.id))continue;
   if(visibleAt!==undefined&&!g.locked&&!this.groupVisible(g,visibleAt))continue;
   count++;mix(g.id);mix(g.locked?1:0);mix(g.pieces.length);
   for(let i=0;i<g.pieces.length;i++)mix(g.pieces[i]);
   mixNum(g.dx);mixNum(g.dy);
  }
  return count+':'+(h1>>>0).toString(36)+':'+(h2>>>0).toString(36);
 }
 /** One GPU backing store per room, reused across both kinds of gesture.
  * Invalidating its contents never reallocates or resizes the texture. */
 private prepareSurfaceBuffer(width:number,height:number){
  this.warmSurface=null;
  if(!this.surfaceBuffer)this.surfaceBuffer=this.platform.createCanvas();
  const canvas=this.surfaceBuffer;
  if(canvas.width<width||canvas.height<height){
   const grownWidth=Math.max(canvas.width,width),grownHeight=Math.max(canvas.height,height),fits=grownWidth*grownHeight*4<=DRAG_SURFACE_BYTES;
   const nextWidth=fits?grownWidth:width,nextHeight=fits?grownHeight:height;
   if(canvas.width!==nextWidth)canvas.width=nextWidth;
   if(canvas.height!==nextHeight)canvas.height=nextHeight;
   this.surfaceAllocations++;
  }
  const c=canvas.getContext('2d');if(!c)throw Error('Canvas unavailable');
  c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,canvas.width,canvas.height);
  c.globalAlpha=1;c.globalCompositeOperation='source-over';c.shadowBlur=0;c.shadowColor='rgba(0, 0, 0, 0)';if(c.filter!==undefined)c.filter='none';c.setLineDash?.([]);
  this.surfaceBuilds++;return{canvas,c};
 }
 private surfaceBaseKey(ctx:CanvasRenderingContext2D,now:number,transform:DOMMatrix,width:number,height:number){
  const {rect:r,camera:cam}=this,dash=ctx.getLineDash?.()??[];
  const hints=this.hintUntil>now&&this.hintIds.length?this.hintIds.join(','):'';
  const trayHidden=this.tray&&this.trayHidesLoose?1:0,trayReveal=trayHidden?`${this.focusedPiece??''}:${this.selected??''}:${this.trayPulledKey()}`:'';
  return `${this.imageSerial}|${r.x},${r.y},${r.w},${r.h}|${cam.x},${cam.y},${cam.z}|${width}x${height}|${transform.a},${transform.d},${transform.e},${transform.f}|${this.currentTheme}|${this.phoneLandscapeRoom?1:0}|${this.edges?1:0}|${this.underlay?1:0}|${trayHidden}|${trayReveal}|${this.focusedPiece??''}|${this.selected??''}|${hints}|${ctx.imageSmoothingEnabled?1:0},${ctx.imageSmoothingQuality??''},${ctx.lineCap},${ctx.lineJoin},${ctx.miterLimit},${ctx.lineDashOffset},${ctx.textAlign},${ctx.textBaseline},${ctx.direction??''},${(ctx as any).fontKerning??''},${(ctx as any).fontStretch??''},${(ctx as any).fontVariantCaps??''},${(ctx as any).letterSpacing??''},${(ctx as any).wordSpacing??''},${(ctx as any).textRendering??''}|${dash.join(',')}|${this.variantKey()}`;
 }
 private surfaceStaticOwnersKey(excluded:ReadonlySet<number>){
  let key='';
  for(const id in this.owners){
   const num=Number(id);if(excluded.has(num))continue;
   const o=this.owners[id];key+=`${id}:${o.playerId??''}:${o.name}:${o.color}:${o.level??''}:${o.decoration?.id??''}:${this.cursorShown(o)?1:0}|`;
  }
  return key;
 }
 private reuseWarmSurface(baseKey:string,required:ReadonlySet<number>,now:number):DragSurface|null{
  const warm=this.warmSurface;
  if(!warm||warm.canvas!==this.surfaceBuffer||warm.baseKey!==baseKey||warm.excluded.size>WARM_SURFACE_EXCLUDED_MAX)return null;
  // Any required live group that was actually baked into warm must trigger a rebuild so it never ghosts underneath.
  // Groups hidden by trayHidesLoose were never baked, so teammate claims/releases reuse warm with zero rebuilds.
  let extraRequired=false;
  for(const id of required){
   if(warm.bakedLooseIds.has(id))return null;
   if(!warm.excluded.has(id))extraRequired=true;
  }
  if(warm.excluded.size){
   let matched=0;
   for(const g of this.state.groups){
    if(!warm.excluded.has(g.id))continue;
    if(g.locked)return null;
    matched++;
   }
   if(matched!==warm.excluded.size)return null;
  }
  const skip=extraRequired?new Set([...warm.excluded,...required]):warm.excluded;
  if(this.surfaceStaticOwnersKey(skip)!==warm.staticOwnersKey)return null;
  if(this.groupsKey(skip,now)!==warm.groupsHash)return null;
  return warm;
 }
 private buildStaticSurface(ctx:CanvasRenderingContext2D,now:number,transform:DOMMatrix,width:number,height:number,baseKey:string,excluded:Set<number>):DragSurface|null{
  const staticOwnersKey=this.surfaceStaticOwnersKey(excluded),groupsHash=this.groupsKey(excluded,now);
  const bakedLooseIds=new Set<number>();
  for(const g of this.state.groups)if(!g.locked&&!excluded.has(g.id)&&this.groupVisible(g,now))bakedLooseIds.add(g.id);
  const excludedKey=[...excluded].sort((a,b)=>a-b).join(','),key=`${baseKey}#${groupsHash}#${staticOwnersKey}#${excludedKey}`;
  const paint={imageSmoothingEnabled:ctx.imageSmoothingEnabled,imageSmoothingQuality:ctx.imageSmoothingQuality,lineCap:ctx.lineCap,lineJoin:ctx.lineJoin,miterLimit:ctx.miterLimit,lineDashOffset:ctx.lineDashOffset,textAlign:ctx.textAlign,textBaseline:ctx.textBaseline,direction:ctx.direction,fontKerning:ctx.fontKerning,fontStretch:ctx.fontStretch,fontVariantCaps:ctx.fontVariantCaps,letterSpacing:ctx.letterSpacing,wordSpacing:ctx.wordSpacing,textRendering:ctx.textRendering},dash=ctx.getLineDash?.()??[];
  try{
   const {canvas,c}=this.prepareSurfaceBuffer(width,height);
   c.setTransform(transform.a,0,0,transform.d,transform.e,transform.f);
   Object.assign(c,Object.fromEntries(Object.entries(paint).filter(([,value])=>value!==undefined)));c.setLineDash?.(dash);
   c.save();this.drawSurface(c);this.drawPieceGroups(c,now,excluded.size?excluded:undefined,undefined,'all',this,Math.max(Math.abs(transform.a),Math.abs(transform.d)));c.restore();
   const surface:DragSurface={canvas,key,baseKey,groupsHash,staticOwnersKey,excluded,bakedLooseIds,width,height};
   this.warmSurface=surface;return surface;
  }catch{this.releaseSurfaceBuffer();return null;}
 }
 /** Cache just piece artwork while moving the camera. Screen-sized guides,
  * ownership, hints, cursors and feedback stay live. Overscan is rebased when
  * needed so new edges never reveal an unpainted strip. Source images and
  * backing DPR stay unchanged; releasing the gesture restores direct drawing. */
 private cachedGestureSurface(ctx:CanvasRenderingContext2D,now:number):GestureSurface|null{
  if(!this.gestureCacheEnabled||!(this.pan||this.pinch)||this.drag||!this.atlas||this.variantAnimating(now)||typeof ctx.getTransform!=='function'||typeof ctx.setTransform!=='function'){this.releaseGestureSurface();return null;}
  const transform=ctx.getTransform();
  if(!transform||transform.b!==0||transform.c!==0||!Number.isFinite(transform.a)||!Number.isFinite(transform.d)||transform.a<=0||transform.d<=0||ctx.globalAlpha!==1||ctx.globalCompositeOperation!=='source-over'){this.releaseGestureSurface();return null;}
  this.releaseDragSurface();this.releaseIdleSurface();
  const {rect:r,camera:cam}=this,sx=transform.a,sy=transform.d,margin=Math.min(160,Math.max(64,Math.min(r.w,r.h)*.32));
  const mx=Math.ceil(margin*sx),my=Math.ceil(margin*sy),width=Math.ceil(r.w*sx)+mx*2,height=Math.ceil(r.h*sy)+my*2;
  if(width*height*4>DRAG_SURFACE_BYTES||width>8192||height>8192){this.releaseSurfaceBuffer();return null;}
  const remoteIds=this.remoteOwnedIds();
  const trayHidden=this.tray&&this.trayHidesLoose?1:0,trayReveal=trayHidden?[this.focusedPiece??'',this.selected??'',this.trayPulledKey(),this.hintUntil>now?this.hintIds.join(','):''].join(':'):'';
  const key=JSON.stringify([this.imageSerial,this.currentTheme,this.edges,this.edges?this.hintIds:[],trayHidden,trayReveal,r,sx,sy,width,height,ctx.imageSmoothingEnabled,ctx.imageSmoothingQuality,this.groupsKey(remoteIds.size?remoteIds:undefined,now),this.variantKey()]);
  let surface=this.gestureSurface;
  if(surface?.key===key&&cam.z/surface.camera.z>=.8&&cam.z/surface.camera.z<=1.25&&gestureFrameSample(surface,cam,r.w,r.h))return surface;
  try{
   const {canvas,c}=this.prepareSurfaceBuffer(width,height);
   const camera={x:cam.x+mx/sx,y:cam.y+my/sy,z:cam.z},rect={x:0,y:0,w:width/sx,h:height/sy};
   c.setTransform(sx,0,0,sy,0,0);c.imageSmoothingEnabled=ctx.imageSmoothingEnabled;c.imageSmoothingQuality=ctx.imageSmoothingQuality;
   c.save();c.translate(camera.x,camera.y);c.scale(camera.z,camera.z);this.drawPieceGroups(c,now,remoteIds.size?remoteIds:undefined,undefined,'pieces',{camera,rect},Math.max(sx,sy));c.restore();
   surface={canvas,key,camera,width:rect.w,height:rect.h,sx,sy};this.gestureSurface=surface;return surface;
  }catch{this.releaseSurfaceBuffer();return null;}
 }
 /** Cache only the unchanged scene below a locally raised drag. The pixels use
  * the caller's full device transform and pixel origin, without a resample.
  * Other drag orders and Canvas implementations keep the original draw path. */
 private cachedDragSurface(ctx:CanvasRenderingContext2D,now:number):DragSurface|null{
  const drag=this.drag,groups=this.state.groups;let last:Group|undefined;for(let i=groups.length-1;i>=0;i--)if(!groups[i].locked&&this.groupVisible(groups[i],now)){last=groups[i];break;}
  if(!drag||this.pan||this.pinch||last?.id!==drag.id||!this.atlas||this.variantAnimating(now)||typeof ctx.getTransform!=='function'||typeof ctx.setTransform!=='function'||ctx.globalAlpha!==1||ctx.globalCompositeOperation!=='source-over'||ctx.shadowBlur!==0||ctx.shadowColor!=='rgba(0, 0, 0, 0)'||(ctx.filter!==undefined&&ctx.filter!=='none')){this.releaseDragSurface();return null;}
  // Stage rounds each backing dimension independently. Fractional phone DPRs
  // therefore produce slightly different X/Y scales; both remain axis-aligned
  // and can be copied exactly into the cache without resampling.
  const transform=ctx.getTransform();if(!transform||transform.b!==0||transform.c!==0||!Number.isFinite(transform.a)||!Number.isFinite(transform.d)||transform.a<=0||transform.d<=0){this.releaseDragSurface();return null;}
  const width=ctx.canvas?.width??0,height=ctx.canvas?.height??0;
  if(!Number.isFinite(width*height)||width<1||height<1||width*height*4>DRAG_SURFACE_BYTES){this.releaseSurfaceBuffer();return null;}
  this.releaseIdleSurface();
  const baseKey=this.surfaceBaseKey(ctx,now,transform,width,height);
  const required=this.remoteOwnedIds(drag.id);required.add(drag.id);
  const reused=this.reuseWarmSurface(baseKey,required,now);
  if(reused){this.dragSurface=reused;return reused;}
  const surface=this.buildStaticSurface(ctx,now,transform,width,height,baseKey,required);
  this.dragSurface=surface;return surface;
 }
 /** Cache stationary pieces while multiplayer cursors, teammate drags or feedback
  * animate at 60fps. Reuses the same pooled backing buffer so RAM stays bounded. */
 private cachedIdleSurface(ctx:CanvasRenderingContext2D,now:number):DragSurface|null{
  if(!this.gestureCacheEnabled||this.drag||this.pan||this.pinch||!this.ready||!this.atlas||this.completionReveal>0||this.variantAnimating(now)){this.releaseIdleSurface();return null;}
  const animating=(this.cursors?.size??0)>0||(this.remoteOffsets?.size??0)>0||(this.flashes?.length??0)>0||(this.teamBursts?.length??0)>0||this.locateUntil>now||(this.hintIds.length>0&&Math.min(this.hintUntil,this.hintPulseUntil)>now);
  if(!animating){this.releaseIdleSurface();return null;}
  let loose=0,hasLocked=false;for(const g of this.state.groups){if(g.locked)hasLocked=true;else if(this.groupVisible(g,now))loose++;}
  const heavyPlaced=hasLocked&&this.picture.width*this.picture.height>=IDLE_HEAVY_PLACED_PIXELS;
  if(loose<12&&!(this.tray&&this.trayHidesLoose)&&!this.underlay&&!heavyPlaced){this.releaseIdleSurface();return null;}
  if(typeof ctx.getTransform!=='function'||typeof ctx.setTransform!=='function'||ctx.globalAlpha!==1||ctx.globalCompositeOperation!=='source-over'||ctx.shadowBlur!==0||ctx.shadowColor!=='rgba(0, 0, 0, 0)'||(ctx.filter!==undefined&&ctx.filter!=='none')){this.releaseIdleSurface();return null;}
  const transform=ctx.getTransform();if(!transform||transform.b!==0||transform.c!==0||!Number.isFinite(transform.a)||!Number.isFinite(transform.d)||transform.a<=0||transform.d<=0){this.releaseIdleSurface();return null;}
  const width=ctx.canvas?.width??0,height=ctx.canvas?.height??0;
  if(!Number.isFinite(width*height)||width<1||height<1||width*height*4>DRAG_SURFACE_BYTES){this.releaseIdleSurface();return null;}
  this.releaseDragSurface();this.releaseGestureSurface();
  const baseKey=this.surfaceBaseKey(ctx,now,transform,width,height);
  const required=this.remoteOwnedIds();
  const reused=this.reuseWarmSurface(baseKey,required,now);
  if(reused){this.idleSurface=reused;return reused;}
  const surface=this.buildStaticSurface(ctx,now,transform,width,height,baseKey,required);
  this.idleSurface=surface;return surface;
 }
 draw(ctx:CanvasRenderingContext2D,options?:{deferTray?:boolean}){
  this.pruneFocus();
  this.pruneTrayPulled();
  this.pruneHints();
  if(this.destroyed||!this.rect.w)return;const {rect:r,camera:cam}=this,w=this.board.width/this.state.cols,h=this.board.height/this.state.rows,now=Date.now(),colors=boardThemeColors(this.currentTheme),density=this.canvasDensity(ctx);
  const decorations:{value:RoomDecoration;rect:Rect}[]=[];let surface:DragSurface|null=null,idle:DragSurface|null=null;
  let gesture:GestureSurface|null=null;
  try{gesture=this.cachedGestureSurface(ctx,now);}catch{this.releaseGestureSurface();}
  try{surface=this.cachedDragSurface(ctx,now);}catch{this.releaseDragSurface();}
  if(!surface&&!gesture)try{idle=this.cachedIdleSurface(ctx,now);}catch{this.releaseIdleSurface();}
  else this.releaseIdleSurface();
  const baked=surface??idle,liftAboveTray=this.activeTrayReturn()?.id;
  if(baked){ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.drawImage(baked.canvas,0,0,baked.width,baked.height,0,0,baked.width,baked.height);ctx.restore();}
  ctx.save();
  if(baked){ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();ctx.translate(r.x+cam.x,r.y+cam.y);ctx.scale(cam.z,cam.z);const dragId=surface?this.drag!.id:undefined,remoteIds=this.remoteOwnedIds(dragId);let stationary:Set<number>|undefined;for(const id of baked.excluded)if(id!==dragId&&!remoteIds.has(id)){(stationary??=new Set<number>()).add(id);}if(stationary)this.drawPieceGroups(ctx,now,undefined,stationary,'all',this,density);if(remoteIds.size)this.drawPieceGroups(ctx,now,undefined,remoteIds,'all',this,density);if(dragId!==undefined&&liftAboveTray===undefined)this.drawPieceGroups(ctx,now,undefined,dragId,'all',this,density);}
  else{this.drawSurface(ctx);
   const sample=gesture&&gestureFrameSample(gesture,cam,r.w,r.h);
   if(gesture&&sample){
    // drawSurface leaves world coordinates active. Copy the sampled artwork
    // in local screen coordinates, then restore the exact world transform.
    ctx.save();ctx.translate(-cam.x/cam.z,-cam.y/cam.z);ctx.scale(1/cam.z,1/cam.z);
    const x=Math.max(0,sample.x),y=Math.max(0,sample.y),sw=Math.min(sample.width,gesture.width-x),sh=Math.min(sample.height,gesture.height-y);
    ctx.drawImage(gesture.canvas,x*gesture.sx,y*gesture.sy,sw*gesture.sx,sh*gesture.sy,0,0,r.w,r.h);ctx.restore();
    const remoteIds=this.remoteOwnedIds();if(remoteIds.size)this.drawPieceGroups(ctx,now,undefined,remoteIds,'pieces',this,density);
    this.drawPieceGroups(ctx,now,undefined,undefined,'overlays',this,density);
   }else this.drawPieceGroups(ctx,now,liftAboveTray,undefined,'all',this,density);
  }
  if(this.ready&&this.completionReveal>0){const b=this.board;ctx.save();ctx.globalAlpha=this.completionReveal;ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(this.picture,b.x,b.y,b.width,b.height);ctx.restore();
   if(this.completionSweep!==null){const slant=Math.tan(Math.PI/9),band=b.width*.35,travel=b.width+band+b.height*slant,x=b.x-band-b.height*slant+travel*this.completionSweep;ctx.save();ctx.beginPath();ctx.rect(b.x,b.y,b.width,b.height);ctx.clip();ctx.globalCompositeOperation='source-over';ctx.transform(1,0,slant,1,x,b.y);const light=ctx.createLinearGradient(0,0,band,0);light.addColorStop(0,'#fff8e000');light.addColorStop(.5,'rgba(255,248,224,.55)');light.addColorStop(1,'#fff8e000');ctx.fillStyle=light;ctx.fillRect(0,0,band,b.height);const core=b.width*.08,coreX=(band-core)/2,bright=ctx.createLinearGradient(coreX,0,coreX+core,0);bright.addColorStop(0,'#fffdf400');bright.addColorStop(.5,'rgba(255,253,244,.8)');bright.addColorStop(1,'#fffdf400');ctx.fillStyle=bright;ctx.fillRect(coreX,0,core,b.height);ctx.restore();}
  }
  for(const group of this.state.groups){if(group.locked)continue;const owner=this.owners[group.id];if(!owner?.decoration||!group.pieces.length||!visibleGroup(group,this.pieces,this.edges)||this.cursorShown(owner))continue;const p=this.pieces[group.pieces[0]],{dx,dy}=this.displayOffset(group),x=this.board.x+p.col*w+dx,y=this.board.y+p.row*h+dy,sx=r.x+cam.x+x*cam.z,sy=r.y+cam.y+y*cam.z;decorations.push({value:owner.decoration,rect:this.phoneLandscapeRoom?this.cursorDecorationRect({x:sx,y:sy-7}):{x:sx-27,y:sy-25,w:24,h:24}});}
  this.drawSnapFeedback(ctx,now);this.drawFadeSparkles(ctx,now);this.drawTeamBursts(ctx,now);this.drawLocateGlow(ctx,now);
  this.drawHintFeedback(ctx,now);
  ctx.restore();
  ctx.save();ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();for(const cursor of this.cursors.values()){const p=this.worldToScreen(cursor),value=cursor.value;if(p.x<r.x||p.y<r.y||p.x>r.x+r.w||p.y>r.y+r.h)continue;const hasDecoration=!!(value.decoration&&this.drawDecoration);ctx.save();ctx.translate(p.x,p.y);if(!hasDecoration){ctx.beginPath();ctx.moveTo(1,1);ctx.lineTo(1,19);ctx.lineTo(6,14);ctx.lineTo(10,23);ctx.lineTo(14,21);ctx.lineTo(10,13);ctx.lineTo(18,13);ctx.closePath();ctx.fillStyle=value.color;ctx.fill();ctx.strokeStyle=colors.cursorLine;ctx.lineWidth=1;ctx.stroke();}ctx.font='bold 11px sans-serif';const label=`${value.name} · Lv.${value.level??0}`,width=Math.min(190,ctx.measureText(label).width+12),labelX=hasDecoration?27:19;if(this.phoneLandscapeRoom){roomRoundPath(ctx,{x:labelX,y:12,w:width,h:21},8);ctx.fillStyle=value.color;ctx.fill();}else{ctx.fillStyle=colors.cursorLabel;ctx.fillRect(labelX,12,width,21);}ctx.fillStyle=this.phoneLandscapeRoom?'#ffffff':colors.labelInk;ctx.textBaseline='top';ctx.fillText(label,labelX+6,17,width-12);ctx.restore();if(hasDecoration)decorations.push({value:value.decoration!,rect:this.cursorDecorationRect(p)});}ctx.restore();
  if(this.selfDecoration&&this.ownPoint&&liftAboveTray===undefined){const p=this.worldToScreen(this.ownPoint);decorations.push({value:this.selfDecoration,rect:this.cursorDecorationRect(p)});}
  if(this.drawDecoration&&decorations.length){ctx.save();ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();for(const d of decorations)this.drawDecoration(d.value,d.rect);ctx.restore();}
  this.drawRotateButton(ctx);
  this.drawMinimap(ctx,now);
  this.previewThumb=null;
  const thumb=this.preview&&this.ready&&!this.previewLarge?this.thumbLayout():null;
  if(thumb){const maxW=thumb.w,height=thumb.h,top=thumb.top,left=thumb.right-maxW-6,boxW=maxW+6,boxH=height+6,dragging=!!this.thumbTouch?.moved,thumbSource=this.cachedPreviewThumb(ctx,maxW,height)??this.picture;ctx.save();if(dragging){ctx.fillStyle='rgba(60,40,34,.18)';ctx.fillRect(left+2,top+3,boxW,boxH);}ctx.fillStyle=colors.preview;ctx.fillRect(left,top,boxW,boxH);ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='medium';ctx.drawImage(thumbSource,left+3,top+3,maxW,height);ctx.strokeStyle=dragging?'#8c3b4f':colors.previewLine;ctx.lineWidth=dragging?2:1;ctx.strokeRect(left,top,boxW,boxH);
   // A magnifier in the corner says the thumbnail opens a large, zoomable view.
   const mx=left+3+11,my=top+height-8;ctx.fillStyle='rgba(255,250,243,.92)';ctx.beginPath();ctx.arc(mx,my,9,0,Math.PI*2);ctx.fill();ctx.strokeStyle='#5b4337';ctx.lineWidth=1.6;ctx.beginPath();ctx.arc(mx-1.5,my-1.5,4,0,Math.PI*2);ctx.moveTo(mx+1.5,my+1.5);ctx.lineTo(mx+5,my+5);ctx.stroke();
   ctx.restore();this.previewThumb={x:left,y:top,w:boxW,h:boxH};}
  if(!options?.deferTray)this.drawTrayOverlay(ctx);
 }
 /** Paints the open piece tray (docked or floating), any piece currently dragged over its return zone,
  * and the zoomed reference modal as the topmost room layer above all room HUD controls. */
 drawTrayOverlay(ctx:CanvasRenderingContext2D){
  if(this.destroyed||!this.rect.w)return;
  const now=Date.now(),density=this.canvasDensity(ctx),liftAboveTray=this.activeTrayReturn()?.id;
  if(this.tray)this.drawTray(ctx);
  if(liftAboveTray!==undefined){
   const {rect:r,camera:cam}=this;
   // Keep the piece pulled out of the tray vivid above the translucent return zone (docked or floating).
   ctx.save();ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();ctx.translate(r.x+cam.x,r.y+cam.y);ctx.scale(cam.z,cam.z);
   this.drawPieceGroups(ctx,now,undefined,liftAboveTray,'all',this,density);ctx.restore();
   if(this.drawDecoration&&this.selfDecoration&&this.ownPoint){ctx.save();ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();this.drawDecoration(this.selfDecoration,this.cursorDecorationRect(this.worldToScreen(this.ownPoint)));ctx.restore();}
  }
  if(this.previewLarge&&this.ready)this.drawPreviewZoom(ctx);
 }
 destroy(){if(this.destroyed)return;if(this.drag)this.drag.live=false;this.focusedPiece=null;this.cancelInput(true);this.clearSettles();this.releaseGrayAtlas();this.releaseTrayTiles();this.releaseTraySurface();this.releasePreviewThumb();this.trayTilesPending=false;if(this.strandedTimer)clearTimeout(this.strandedTimer);this.strandedTimer=null;if(this.minimapTimer)clearTimeout(this.minimapTimer);this.minimapTimer=null;if(this.minimapCache)this.minimapCache.canvas.width=this.minimapCache.canvas.height=1;this.minimapCache=null;this.releaseSurfaceBuffer();this.releasePaperSurface();this.releasePlacedSurface();this.ownPoint=null;this.onCursor?.(null);this.destroyed=true;this.onCursor=null;this.cursors.clear();this.remoteOffsets.clear();this.cancelImage?.();this.removeHide();this.removeShow();this.flashes=[];this.teamBursts=[];this.mergeLog.clear();this.pendingDrops.clear();this.pendingDropAt.clear();this.contributions.clear();if(this.frame)this.platform.cancelFrame(this.frame);if(this.timer)clearTimeout(this.timer);this.imageSerial++;if(this.atlas)this.atlas.width=this.atlas.height=1;this.atlas=null;this.picture.width=1;this.picture.height=1;}
}
