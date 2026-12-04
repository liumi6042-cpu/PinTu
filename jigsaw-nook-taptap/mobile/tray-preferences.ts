import type {Platform} from './ports';

export type TrayHand='right'|'left';
export type TrayLandscapeMode='dock'|'float';

export const TRAY_HAND_KEY='jigsaw:tray-hand:v1';
export const TRAY_LANDSCAPE_MODE_KEY='jigsaw:tray-landscape-mode:v1';
export const TRAY_FLOAT_SIZE_KEY='jigsaw:tray-float-size:v1';
export const TRAY_SWIPE_KEY='jigsaw:tray-swipe:v1';
export const DEFAULT_TRAY_FLOAT_SIZE=0.45;
export const DEFAULT_TRAY_SWIPE=true;

/** Normalize any persisted handedness setting to a valid tray side. */
export function normalizeTrayHand(value:unknown):TrayHand{
 return value==='left'?'left':'right';
}

export function flipTrayHand(hand:TrayHand):TrayHand{
 return hand==='left'?'right':'left';
}

/** Normalize persisted landscape tray layout mode; defaults to bottom dock. */
export function normalizeTrayLandscapeMode(value:unknown):TrayLandscapeMode{
 return value==='float'?'float':'dock';
}

export function flipTrayLandscapeMode(mode:TrayLandscapeMode):TrayLandscapeMode{
 return mode==='float'?'dock':'float';
}

/** Clamp normalized floating box size to [0, 1] at 2-decimal precision. */
export function normalizeTrayFloatSize(value:unknown):number{
 const numeric=typeof value==='number'?value:typeof value==='string'&&value.trim()?Number(value):NaN;
 if(!Number.isFinite(numeric))return DEFAULT_TRAY_FLOAT_SIZE;
 return Math.round(Math.max(0,Math.min(1,numeric))*100)/100;
}

export function readTrayHandPreference(storage:Pick<Platform['storage'],'get'>|null|undefined):TrayHand{
 try{
  return normalizeTrayHand(storage?.get(TRAY_HAND_KEY));
 }catch{
  return 'right';
 }
}

export function saveTrayHandPreference(storage:Pick<Platform['storage'],'set'>|null|undefined,hand:TrayHand):TrayHand{
 const next=normalizeTrayHand(hand);
 try{storage?.set(TRAY_HAND_KEY,next);}catch{}
 return next;
}

export function readTrayLandscapeModePreference(storage:Pick<Platform['storage'],'get'>|null|undefined):TrayLandscapeMode{
 try{
  return normalizeTrayLandscapeMode(storage?.get(TRAY_LANDSCAPE_MODE_KEY));
 }catch{
  return 'dock';
 }
}

export function saveTrayLandscapeModePreference(storage:Pick<Platform['storage'],'set'>|null|undefined,mode:TrayLandscapeMode):TrayLandscapeMode{
 const next=normalizeTrayLandscapeMode(mode);
 try{storage?.set(TRAY_LANDSCAPE_MODE_KEY,next);}catch{}
 return next;
}

export function readTrayFloatSizePreference(storage:Pick<Platform['storage'],'get'>|null|undefined):number{
 try{
  return normalizeTrayFloatSize(storage?.get(TRAY_FLOAT_SIZE_KEY));
 }catch{
  return DEFAULT_TRAY_FLOAT_SIZE;
 }
}

export function saveTrayFloatSizePreference(storage:Pick<Platform['storage'],'set'>|null|undefined,size:number):number{
 const next=normalizeTrayFloatSize(size);
 try{storage?.set(TRAY_FLOAT_SIZE_KEY,String(next));}catch{}
 return next;
}

/** Normalize persisted horizontal swipe paging toggle; defaults to enabled (true). */
export function normalizeTraySwipe(value:unknown):boolean{
 if(value===false||value==='0'||value==='false'||value==='off')return false;
 if(value===true||value==='1'||value==='true'||value==='on')return true;
 return DEFAULT_TRAY_SWIPE;
}

export function readTraySwipePreference(storage:Pick<Platform['storage'],'get'>|null|undefined):boolean{
 try{
  return normalizeTraySwipe(storage?.get(TRAY_SWIPE_KEY));
 }catch{
  return DEFAULT_TRAY_SWIPE;
 }
}

export function saveTraySwipePreference(storage:Pick<Platform['storage'],'set'>|null|undefined,enabled:boolean):boolean{
 const next=normalizeTraySwipe(enabled);
 try{storage?.set(TRAY_SWIPE_KEY,next?'1':'0');}catch{}
 return next;
}
