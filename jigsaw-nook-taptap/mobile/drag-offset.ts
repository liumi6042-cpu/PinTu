import type {Platform,Point,Rect} from './ports';

export type DragOffsetDirection='off'|'up'|'up-left'|'up-right';
export type DragOffsetPreset='near'|'medium'|'far';
export type DragOffsetConfig={direction:DragOffsetDirection;distance:number};
export type StoredDragOffset=DragOffsetConfig&{configured:boolean};

export const DRAG_OFFSET_KEY='jigsaw:drag-offset:v1';
export const DRAG_OFFSET_MIN=28;
export const DRAG_OFFSET_MAX=104;

export const DRAG_OFFSET_PRESETS:readonly{id:DragOffsetPreset;label:string;distance:number}[]=[
 {id:'near',label:'近',distance:40},
 {id:'medium',label:'适中',distance:60},
 {id:'far',label:'远',distance:84},
];

export const DRAG_OFFSET_DIRECTIONS:readonly{id:DragOffsetDirection;label:string}[]=[
 {id:'off',label:'关闭'},
 {id:'up',label:'正上方'},
 {id:'up-left',label:'左上方'},
 {id:'up-right',label:'右上方'},
];

export const DEFAULT_DRAG_OFFSET:DragOffsetConfig=Object.freeze({direction:'up',distance:60});
export const OFF_DRAG_OFFSET:DragOffsetConfig=Object.freeze({direction:'off',distance:60});

const VALID_DIRECTIONS=new Set<DragOffsetDirection>(['off','up','up-left','up-right']);
const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));

export function normalizeDragOffsetDistance(value:unknown,fallback=DEFAULT_DRAG_OFFSET.distance):number{
 const n=typeof value==='number'?value:Number(value);
 if(!Number.isFinite(n))return fallback;
 return Math.round(clamp(n,DRAG_OFFSET_MIN,DRAG_OFFSET_MAX));
}

export function normalizeDragOffsetConfig(input:Partial<DragOffsetConfig>|null|undefined):DragOffsetConfig{
 const rawDir=input?.direction;
 const direction:DragOffsetDirection=typeof rawDir==='string'&&VALID_DIRECTIONS.has(rawDir as DragOffsetDirection)?rawDir as DragOffsetDirection:DEFAULT_DRAG_OFFSET.direction;
 const distance=normalizeDragOffsetDistance(input?.distance,DEFAULT_DRAG_OFFSET.distance);
 return {direction,distance};
}

export function readDragOffsetPreference(storage:Pick<Platform['storage'],'get'>|null|undefined):StoredDragOffset{
 try{
  const raw=storage?.get(DRAG_OFFSET_KEY);
  if(!raw)return {...DEFAULT_DRAG_OFFSET,configured:false};
  const parsed=JSON.parse(raw) as Partial<StoredDragOffset>|null;
  if(!parsed||typeof parsed!=='object')return {...DEFAULT_DRAG_OFFSET,configured:false};
  const config=normalizeDragOffsetConfig(parsed);
  return {...config,configured:parsed.configured!==false};
 }catch{
  return {...DEFAULT_DRAG_OFFSET,configured:false};
 }
}

export function saveDragOffsetPreference(storage:Pick<Platform['storage'],'set'>|null|undefined,config:DragOffsetConfig,configured=true):StoredDragOffset{
 const normalized:StoredDragOffset={...normalizeDragOffsetConfig(config),configured};
 try{storage?.set(DRAG_OFFSET_KEY,JSON.stringify(normalized));}catch{}
 return normalized;
}

export function dragOffsetDirectionLabel(direction:DragOffsetDirection):string{
 return DRAG_OFFSET_DIRECTIONS.find(item=>item.id===direction)?.label??'正上方';
}

export function dragOffsetTierLabel(distance:number):string{
 if(distance<=48)return '近';
 if(distance<=72)return '适中';
 return '远';
}

export function matchingDragOffsetPreset(distance:number):DragOffsetPreset|null{
 for(const preset of DRAG_OFFSET_PRESETS)if(Math.abs(distance-preset.distance)<=2)return preset.id;
 return null;
}

export function dragOffsetSummary(config:DragOffsetConfig|null|undefined):string{
 const safe=normalizeDragOffsetConfig(config);
 if(safe.direction==='off')return '关闭';
 return dragOffsetDirectionLabel(safe.direction)+' · '+dragOffsetTierLabel(safe.distance);
}

/**
 * Compute screen-space virtual-cursor offset (in logical pixels) relative to the finger.
 * Near opposite board edges (bottom for upward lift; right for up-left; left for up-right),
 * the offset tapers smoothly and monotonically to 0 so edge rows/columns remain fully reachable.
 */
export function computeDragOffsetScreen(
 config:DragOffsetConfig|null|undefined,
 opts:{pointer?:{x:number;y:number};bounds?:Rect}={}
):{x:number;y:number}{
 if(!config||config.direction==='off')return {x:0,y:0};
 const dist=normalizeDragOffsetDistance(config.distance,DEFAULT_DRAG_OFFSET.distance);

 let vx=0,vy=-1;
 if(config.direction==='up-left'){vx=-0.68;vy=-0.73;}
 else if(config.direction==='up-right'){vx=0.68;vy=-0.73;}

 let ox=vx*dist;
 let oy=vy*dist;

 const p=opts.pointer,b=opts.bounds;
 if(p&&b&&b.w>0&&b.h>0){
  const pad=4,extra=12;
  if(oy<0){
   const zone=Math.abs(oy)+extra,space=b.y+b.h-p.y;
   if(space<zone)oy*=clamp((space-pad)/Math.max(1,zone-pad),0,1);
  }
  if(ox<0){
   const zone=Math.abs(ox)+extra,space=b.x+b.w-p.x;
   if(space<zone)ox*=clamp((space-pad)/Math.max(1,zone-pad),0,1);
  }else if(ox>0){
   const zone=Math.abs(ox)+extra,space=p.x-b.x;
   if(space<zone)ox*=clamp((space-pad)/Math.max(1,zone-pad),0,1);
  }
 }
 return {x:ox||0,y:oy||0};
}

/** Map a raw finger point on the puzzle board to its virtual cursor point. */
export function applyDragOffsetPoint(
 point:Point,
 config:DragOffsetConfig|null|undefined,
 bounds?:Rect
):Point{
 if(!config||config.direction==='off')return point;
 const offset=computeDragOffsetScreen(config,{pointer:point,bounds});
 if(!offset.x&&!offset.y)return point;
 let x=point.x+offset.x;
 let y=point.y+offset.y;
 if(bounds&&bounds.w>4&&bounds.h>4){
  x=clamp(x,bounds.x+2,bounds.x+bounds.w-2);
  y=clamp(y,bounds.y+2,bounds.y+bounds.h-2);
 }
 return {id:point.id,x,y};
}
