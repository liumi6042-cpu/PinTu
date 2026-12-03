import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowLeftRight, ChevronLeft, ChevronRight, GripHorizontal, X } from 'lucide-react';
import type { PuzzleState } from '../lib/puzzle-engine';
import type { PuzzleTable } from '../lib/puzzle-table';
import { drawPiecePicture } from '../lib/puzzle-picture';
import {
 DEFAULT_TRAY_FLOAT_SIZE,
 TRAY_FLOAT_SIZE_KEY,
 TRAY_HAND_KEY,
 TRAY_LANDSCAPE_MODE_KEY,
 flipTrayHand,
 flipTrayLandscapeMode,
 normalizeTrayFloatSize,
 normalizeTrayHand,
 normalizeTrayLandscapeMode,
 type TrayHand,
 type TrayLandscapeMode,
} from '../mobile/tray-preferences';

function readStoredTrayHand(): TrayHand {
 try { return normalizeTrayHand(typeof localStorage !== 'undefined' ? localStorage.getItem(TRAY_HAND_KEY) : null); } catch { return 'right'; }
}

function readStoredTrayMode(): TrayLandscapeMode {
 try { return normalizeTrayLandscapeMode(typeof localStorage !== 'undefined' ? localStorage.getItem(TRAY_LANDSCAPE_MODE_KEY) : null); } catch { return 'dock'; }
}

function readStoredFloatSize(): number {
 try { return normalizeTrayFloatSize(typeof localStorage !== 'undefined' ? localStorage.getItem(TRAY_FLOAT_SIZE_KEY) : null); } catch { return DEFAULT_TRAY_FLOAT_SIZE; }
}

// This local finder changes only the camera and selected outline, never room state.
export function MobileTray({state,getTable,onClose,edges=false}:{state:PuzzleState;getTable:()=>PuzzleTable|null;onClose:()=>void;edges?:boolean}) {
 const [page,setPage]=useState(0),[selected,setSelected]=useState<number|null>(null),[notice,setNotice]=useState('');
 const [trayHand,setTrayHand]=useState<TrayHand>(readStoredTrayHand);
 const [trayMode,setTrayMode]=useState<TrayLandscapeMode>(readStoredTrayMode);
 const [floatSize,setFloatSize]=useState<number>(readStoredFloatSize);
 const [floatOffset,setFloatOffset]=useState<{x:number;y:number}>({x:0,y:0});
 const dragRef=useRef<{id:number;x:number;y:number;ox:number;oy:number}|null>(null);
 const table=getTable();
 const groups=state.groups.filter(group=>!group.locked&&(!edges||group.pieces.some(id=>table?.pieces[id]?.border)));
 const pages=Math.max(1,Math.ceil(groups.length/24)),current=Math.min(page,pages-1);
 const visible=groups.slice(current*24,current*24+24);
 const toggleHand=()=>{
  const next=flipTrayHand(trayHand);
  setTrayHand(next);
  try{localStorage?.setItem(TRAY_HAND_KEY,next);}catch{}
  setNotice(next==='left'?'翻页已换到左边（左手顺手）':'翻页已换到右边（右手顺手）');
 };
 const toggleMode=()=>{
  const next=flipTrayLandscapeMode(trayMode);
  setTrayMode(next);
  try{localStorage?.setItem(TRAY_LANDSCAPE_MODE_KEY,next);}catch{}
  setNotice(next==='float'?'已切为自由悬浮小框，可拖动与调大小':'已固定在屏幕下方');
 };
 const onSizeInput=(raw:number)=>{
  const next=normalizeTrayFloatSize(raw/100);
  setFloatSize(next);
  try{localStorage?.setItem(TRAY_FLOAT_SIZE_KEY,String(next));}catch{}
 };
 const onHeadingDown=(e:ReactPointerEvent<HTMLDivElement>)=>{
  if(trayMode!=='float'||(e.target as HTMLElement|null)?.closest('button'))return;
  dragRef.current={id:e.pointerId,x:e.clientX,y:e.clientY,ox:floatOffset.x,oy:floatOffset.y};
  e.currentTarget.setPointerCapture?.(e.pointerId);
 };
 const onHeadingMove=(e:ReactPointerEvent<HTMLDivElement>)=>{
  const d=dragRef.current;if(!d||d.id!==e.pointerId)return;
  const maxX=typeof window!=='undefined'?Math.max(80,window.innerWidth*.6):240;
  const maxY=typeof window!=='undefined'?Math.max(80,window.innerHeight*.55):180;
  setFloatOffset({x:Math.max(-maxX,Math.min(40,d.ox+e.clientX-d.x)),y:Math.max(-maxY,Math.min(20,d.oy+e.clientY-d.y))});
 };
 const onHeadingUp=(e:ReactPointerEvent<HTMLDivElement>)=>{if(dragRef.current?.id===e.pointerId)dragRef.current=null;};
 const trayStyle=trayMode==='float'?({'--tray-float-width':`${Math.round(244+floatSize*240)}px`,'--tray-float-height':`${Math.round(160+floatSize*74)}px`,'--tray-float-x':`${floatOffset.x}px`,'--tray-float-y':`${floatOffset.y}px`} as CSSProperties):undefined;
 return <aside className="mobile-piece-tray" data-tray-hand={trayHand} data-tray-mode={trayMode} style={trayStyle} aria-label="可选碎片托盘">
  <div className="mobile-tray-heading" onPointerDown={onHeadingDown} onPointerMove={onHeadingMove} onPointerUp={onHeadingUp} onPointerCancel={onHeadingUp}>
   <button type="button" className="mobile-tray-close" onClick={onClose} aria-label="关闭碎片托盘"><X size={17}/></button>
   <button type="button" className="mobile-tray-hand" onClick={toggleHand} aria-label={trayHand==='left'?'切换右手翻页':'切换左手翻页'}><ArrowLeftRight size={12}/><span>{trayHand==='left'?'换右手':'换左手'}</span></button>
   <button type="button" className="mobile-tray-mode" onClick={toggleMode} aria-label={trayMode==='float'?'切换为固定底部':'切换为悬浮小框'}><span>{trayMode==='float'?'固底':'悬浮框'}</span></button>
   <strong>{trayMode==='float'&&<GripHorizontal size={12} aria-hidden="true"/>}碎片托盘 <small>{groups.length}组</small></strong>
   <span>点选定位</span>
  </div>
  <div className="mobile-tray-scroller">{visible.map(group=><button type="button" key={group.id} className={selected===group.id?'is-selected':''} aria-label={`定位拼块${group.pieces[0]+1}${group.pieces.length>1?'，组合'+group.pieces.length+'片':''}`} onClick={()=>{const engine=getTable();if(engine?.focusMobilePiece(group.pieces[0],trayMode==='float'?48:210)){setSelected(group.id);setNotice('已定位，直接拖动画布中的拼块');}else setNotice('这块刚被拼好，请选择其他碎片');}}><PieceThumbnail table={table} pieceId={group.pieces[0]}/>{group.pieces.length>1&&<small>×{group.pieces.length}</small>}</button>)}{!groups.length&&<p>所有拼块都已归位</p>}</div>
  <div className="mobile-tray-pagination">
   <span role="status">{notice||'已隐藏桌面散片 · 定位仅显当前块'}</span>
   <div className="mobile-tray-pager">
    <button type="button" className="mobile-tray-prev" aria-label="上一组碎片" disabled={current===0} onClick={()=>setPage(current-1)}><ChevronLeft size={16}/></button>
    <output>{current+1}/{pages}</output>
    <button type="button" className="mobile-tray-next" aria-label="下一组碎片" disabled={current>=pages-1} onClick={()=>setPage(current+1)}><span>下页</span><ChevronRight size={15}/></button>
   </div>
  </div>
  {trayMode==='float'&&<div className="mobile-tray-float-bar"><label><span>大小</span><input type="range" className="mobile-tray-size" min={0} max={100} value={Math.round(floatSize*100)} onChange={e=>onSizeInput(Number(e.target.value))} aria-label="调整悬浮小框大小"/></label></div>}
 </aside>;
}

function PieceThumbnail({table,pieceId}:{table:PuzzleTable|null;pieceId:number}) {
 const canvas=useRef<HTMLCanvasElement>(null);
 useEffect(()=>{const target=canvas.current,piece=table?.pieces[pieceId];if(!target||!table||!piece)return;const context=target.getContext('2d');if(!context)return;const size=112,w=table.board.width/table.state.cols,h=table.board.height/table.state.rows,pad=Math.min(w,h)*.28,scale=(size-8)/Math.max(w+pad*2,h+pad*2);target.width=size;target.height=size;context.clearRect(0,0,size,size);context.translate((size-w*scale)/2,(size-h*scale)/2);context.scale(scale,scale);context.save();context.clip(table.paths[pieceId]);drawPiecePicture(context,table.picture,piece,table.state.cols,table.state.rows,table.board.width,table.board.height);context.restore();context.strokeStyle='#895c5b';context.lineWidth=1.2/scale;context.stroke(table.paths[pieceId]);},[table,pieceId]);
 return <canvas ref={canvas} aria-hidden="true"/>;
}
