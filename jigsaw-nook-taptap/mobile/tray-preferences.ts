import type {Platform} from './ports';

export type TrayHand='right'|'left';

export const TRAY_HAND_KEY='jigsaw:tray-hand:v1';

/** Normalize any persisted handedness setting to a valid tray side. */
export function normalizeTrayHand(value:unknown):TrayHand{
 return value==='left'?'left':'right';
}

export function flipTrayHand(hand:TrayHand):TrayHand{
 return hand==='left'?'right':'left';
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
