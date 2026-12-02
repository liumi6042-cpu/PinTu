import type {Input,Rect} from '../ports';
import {
 DEFAULT_DRAG_OFFSET,
 DRAG_OFFSET_DIRECTIONS,
 DRAG_OFFSET_MAX,
 DRAG_OFFSET_MIN,
 DRAG_OFFSET_PRESETS,
 computeDragOffsetScreen,
 dragOffsetTierLabel,
 matchingDragOffsetPreset,
 normalizeDragOffsetDistance,
 type DragOffsetConfig,
} from '../drag-offset';
import {boardThemeColors} from '../theme';
import {roomRoundPath} from '../room-chrome';
import {type AppHost,clamp,inside} from './shared';

export type DragOffsetModalState={
 firstTime:boolean;
 draft:DragOffsetConfig;
 padRect:Rect;
 sliderRect:Rect;
 sliderTrackRect:Rect;
 activeControl:null|{kind:'pad';pointer:number}|{kind:'slider';pointer:number};
 fingerNorm:{x:number;y:number}|null;
 tried:boolean;
};

export function createDragOffsetModalState(initial:DragOffsetConfig,firstTime:boolean):DragOffsetModalState{
 return {
  firstTime,
  draft:{...initial},
  padRect:{x:0,y:0,w:0,h:0},
  sliderRect:{x:0,y:0,w:0,h:0},
  sliderTrackRect:{x:0,y:0,w:0,h:0},
  activeControl:null,
  fingerNorm:null,
  tried:false,
 };
}

function updatePadFinger(state:DragOffsetModalState,x:number,y:number){
 const r=state.padRect;
 if(r.w<=0||r.h<=0)return;
 state.fingerNorm={
  x:clamp((x-r.x)/r.w,.08,.92),
  y:clamp((y-r.y)/r.h,.14,.92),
 };
}

function updateSliderDistance(state:DragOffsetModalState,x:number){
 const track=state.sliderTrackRect.w>0?state.sliderTrackRect:state.sliderRect;
 if(track.w<=0)return;
 const ratio=clamp((x-track.x)/track.w,0,1);
 state.draft.distance=normalizeDragOffsetDistance(DRAG_OFFSET_MIN+ratio*(DRAG_OFFSET_MAX-DRAG_OFFSET_MIN));
}

/** Draw a recognizable classic puzzle piece silhouette centered at (cx, cy). */
function traceDemoPiece(c:CanvasRenderingContext2D,cx:number,cy:number,size:number){
 const h=size/2,tab=size*.24,neck=size*.11;
 const left=cx-h,right=cx+h,top=cy-h,bottom=cy+h;
 c.beginPath();
 c.moveTo(left,top);
 // Top edge: outward tab
 c.lineTo(cx-neck,top);
 c.bezierCurveTo(cx-neck,top-tab*.45,cx-tab*.82,top-tab,cx,top-tab);
 c.bezierCurveTo(cx+tab*.82,top-tab,cx+neck,top-tab*.45,cx+neck,top);
 c.lineTo(right,top);
 // Right edge: outward tab
 c.lineTo(right,cy-neck);
 c.bezierCurveTo(right+tab*.45,cy-neck,right+tab,cy-tab*.82,right+tab,cy);
 c.bezierCurveTo(right+tab,cy+tab*.82,right+tab*.45,cy+neck,right,cy+neck);
 c.lineTo(right,bottom);
 // Bottom edge: inward blank
 c.lineTo(cx+neck,bottom);
 c.bezierCurveTo(cx+neck,bottom-tab*.4,cx+tab*.78,bottom-tab*.88,cx,bottom-tab*.88);
 c.bezierCurveTo(cx-tab*.78,bottom-tab*.88,cx-neck,bottom-tab*.4,cx-neck,bottom);
 c.lineTo(left,bottom);
 // Left edge: gentle inward blank
 c.lineTo(left,cy+neck);
 c.bezierCurveTo(left+tab*.4,cy+neck,left+tab*.85,cy+tab*.78,left+tab*.85,cy);
 c.bezierCurveTo(left+tab*.85,cy-tab*.78,left+tab*.4,cy-neck,left,cy-neck);
 c.closePath();
}

function drawLiveTestPad(host:AppHost,state:DragOffsetModalState,r:Rect,compact:boolean){
 const s=host.stage,c=s.ctx,colors=host.colors,table=boardThemeColors(s.theme);
 const draft=state.draft,off=draft.direction==='off';
 const pieceSize=compact?34:38;

 c.save();
 roomRoundPath(c,r,10);
 c.fillStyle=table.paper;
 c.fill();
 c.strokeStyle=colors.line;
 c.lineWidth=1.5;
 c.stroke();
 c.clip();

 // Subtle dot grid so movement feels grounded like a puzzle board.
 c.fillStyle=colors.line;
 c.globalAlpha=.32;
 for(let gx=r.x+16;gx<r.x+r.w-8;gx+=20){
  for(let gy=r.y+16;gy<r.y+r.h-8;gy+=20){
   c.beginPath();c.arc(gx,gy,1.2,0,Math.PI*2);c.fill();
  }
 }
 c.globalAlpha=1;

 // Fingertip position (resting demo spot or player's dragged spot).
 const fx=state.fingerNorm?r.x+state.fingerNorm.x*r.w:r.x+r.w*(draft.direction==='up-left'?.56:draft.direction==='up-right'?.44:.5);
 const fy=state.fingerNorm?r.y+state.fingerNorm.y*r.h:r.y+r.h*(off?.56:.78);

 // Compute true preview offset (no miniature edge clamping so player feels real chosen distance),
 // then keep piece cleanly inside the pad viewport.
 const offset=computeDragOffsetScreen(draft);
 const margin=pieceSize*.68;
 const px=clamp(fx+offset.x,r.x+margin,r.x+r.w-margin);
 const py=clamp(fy+offset.y,r.y+margin+14,r.y+r.h-margin);

 // Target slot in the upper middle of the pad.
 const tx=r.x+r.w*.5;
 const ty=r.y+Math.max(margin+20,r.h*.34);
 const aligned=(state.tried||state.activeControl?.kind==='pad')&&Math.hypot(px-tx,py-ty)<=14;

 // Dashed target outline.
 c.save();
 traceDemoPiece(c,tx,ty,pieceSize);
 c.fillStyle=aligned?colors.gold:colors.cream;
 c.globalAlpha=aligned?.28:.2;
 c.fill();
 c.globalAlpha=aligned?.95:.65;
 c.strokeStyle=aligned?colors.gold:colors.muted;
 c.lineWidth=aligned?2.2:1.5;
 if(typeof c.setLineDash==='function')c.setLineDash([4,3]);
 c.stroke();
 c.restore();

 // Dashed offset connector from fingertip to lifted piece.
 if(!off&&Math.hypot(px-fx,py-fy)>4){
  c.save();
  c.strokeStyle=colors.berry;
  c.globalAlpha=.55;
  c.lineWidth=1.5;
  if(typeof c.setLineDash==='function')c.setLineDash([3,3]);
  c.beginPath();c.moveTo(fx,fy);c.lineTo(px,py);c.stroke();
  c.restore();
 }

 // Lifted puzzle piece with drop shadow.
 c.save();
 traceDemoPiece(c,px+2,py+4,pieceSize);
 c.fillStyle='rgba(46,28,22,0.22)';
 c.fill();
 traceDemoPiece(c,px,py,pieceSize);
 c.fillStyle=aligned?colors.gold:colors.rose;
 c.fill();
 c.strokeStyle=aligned?colors.ink:colors.berry;
 c.lineWidth=2;
 c.stroke();
 // Tiny glossy inner accent so the piece reads crisply in both light and dark themes.
 c.fillStyle='#ffffff';
 c.globalAlpha=.28;
 c.beginPath();c.arc(px-pieceSize*.14,py-pieceSize*.12,pieceSize*.13,0,Math.PI*2);c.fill();
 c.restore();

 // Virtual cursor (player's equipped decoration or crisp arrow) + pinpoint at the exact shifted spot (px, py).
 const equipped=host.client?.profile?.collection?.equipped??null;
 if(equipped&&typeof s.decoration==='function'){
  s.decoration(equipped,{x:px,y:py,w:22,h:22});
 }else{
  c.save();c.translate(px,py);
  c.beginPath();c.moveTo(1,1);c.lineTo(1,16);c.lineTo(5,12);c.lineTo(8.5,19.5);c.lineTo(12,18);c.lineTo(8.5,11);c.lineTo(15,11);c.closePath();
  c.fillStyle=colors.berry;c.fill();c.strokeStyle=colors.onAccent;c.lineWidth=1.2;c.stroke();
  c.restore();
 }
 if(!off){
  c.save();
  c.beginPath();c.arc(px,py,3.6,0,Math.PI*2);c.fillStyle='rgba(255,250,244,0.92)';c.fill();
  c.beginPath();c.arc(px,py,2,0,Math.PI*2);c.fillStyle=colors.berry;c.fill();
  c.restore();
 }

 // Fingertip indicator drawn AFTER piece so "关闭" visually demonstrates finger occlusion.
 const dragging=state.activeControl?.kind==='pad';
 const fingerR=dragging?19:16;
 c.save();
 c.beginPath();c.arc(fx,fy,fingerR,0,Math.PI*2);
 c.fillStyle=off?'rgba(210,124,116,0.52)':'rgba(186,102,126,0.22)';
 c.fill();
 c.lineWidth=dragging?2.2:1.6;
 c.strokeStyle=colors.berry;
 if(!dragging&&typeof c.setLineDash==='function')c.setLineDash([3,2]);
 c.stroke();
 if(typeof c.setLineDash==='function')c.setLineDash([]);
 c.beginPath();c.arc(fx,fy,3.2,0,Math.PI*2);
 c.fillStyle=colors.berry;
 c.fill();
 c.restore();

 // Tiny fingertip caption below the circle (when room allows).
 const fingerLabel='手指';
 const lw=s.measure(fingerLabel,10,700);
 const ly=fy+fingerR+3;
 if(ly+12<r.y+r.h-3){
  s.text(fingerLabel,clamp(fx-lw/2,r.x+6,r.x+r.w-lw-6),ly,10,colors.muted,700);
 }

 // Top status pill inside pad.
 const prompt=dragging?'拖动中 · 试试对准虚线框':off?'按住这里试拖 · 当前贴指拖动':'按住这里试拖拼块';
 s.text(prompt,r.x+10,r.y+7,11,colors.muted,600,r.w-(aligned?78:20));
 if(aligned){
  const badge='✓ 已对准',bw=s.measure(badge,10,750)+12,bx=r.x+r.w-bw-8,by=r.y+5;
  c.save();
  roomRoundPath(c,{x:bx,y:by,w:bw,h:18},9);
  c.fillStyle=colors.gold;
  c.fill();
  c.restore();
  s.text(badge,bx+6,by+3,10,colors.onAccent,750);
 }

 c.restore();
}

function drawDistanceSlider(host:AppHost,state:DragOffsetModalState,r:Rect){
 const s=host.stage,c=s.ctx,colors=host.colors;
 const disabled=state.draft.direction==='off';
 const padX=14;
 const track:Rect={x:r.x+padX,y:r.y+Math.round(r.h/2)-4,w:Math.max(40,r.w-padX*2),h:8};
 state.sliderRect={...r};
 state.sliderTrackRect=track;

 const ratio=clamp((state.draft.distance-DRAG_OFFSET_MIN)/(DRAG_OFFSET_MAX-DRAG_OFFSET_MIN),0,1);
 const knobX=track.x+ratio*track.w;
 const knobY=track.y+track.h/2;
 const active=state.activeControl?.kind==='slider';

 c.save();
 // Base rail
 roomRoundPath(c,track,4);
 c.fillStyle=disabled?colors.line:colors.placeholder;
 c.globalAlpha=disabled?.45:1;
 c.fill();

 // Filled progress
 if(!disabled&&ratio>0){
  const fillW=Math.max(8,knobX-track.x);
  roomRoundPath(c,{x:track.x,y:track.y,w:fillW,h:track.h},4);
  c.fillStyle=colors.berry;
  c.fill();
 }

 // Tick marks for the 3 presets (近 / 适中 / 远)
 for(const preset of DRAG_OFFSET_PRESETS){
  const pr=(preset.distance-DRAG_OFFSET_MIN)/(DRAG_OFFSET_MAX-DRAG_OFFSET_MIN);
  const tx=track.x+pr*track.w;
  c.beginPath();
  c.arc(tx,knobY,2.4,0,Math.PI*2);
  c.fillStyle=disabled?colors.disabled:tx<=knobX?colors.onAccent:colors.muted;
  c.globalAlpha=disabled?.4:.7;
  c.fill();
 }
 c.globalAlpha=1;

 // Knob shadow & handle
 const knobR=active?13:11;
 c.beginPath();c.arc(knobX,knobY+2,knobR,0,Math.PI*2);
 c.fillStyle='rgba(46,28,22,0.18)';
 c.fill();

 c.beginPath();c.arc(knobX,knobY,knobR,0,Math.PI*2);
 c.fillStyle=disabled?colors.cream:colors.onAccent;
 c.fill();
 c.lineWidth=active?3:2.4;
 c.strokeStyle=disabled?colors.disabled:colors.berry;
 c.stroke();

 c.beginPath();c.arc(knobX,knobY,3.2,0,Math.PI*2);
 c.fillStyle=disabled?colors.disabled:colors.berry;
 c.fill();
 c.restore();
}

export function drawDragOffsetPanel(this:AppHost){
 const s=this.stage,v=this.currentViewport(),colors=this.colors;
 const state=(this.dragOffsetModal as DragOffsetModalState|null)??(this.dragOffsetModal=createDragOffsetModalState(this.dragOffsetConfig??DEFAULT_DRAG_OFFSET,false));
 const landscape=s.w>s.h&&s.h<540;
 const availH=Math.max(250,s.h-v.top-v.bottom-(landscape?14:22));
 const w=landscape?Math.min(s.w-24,660):Math.min(s.w-26,430);
 const h=landscape?Math.min(availH,344):Math.min(availH,538);
 const x=Math.round((s.w-w)/2);
 const y=Math.round(v.top+Math.max(6,(s.h-v.top-v.bottom-h)/2));

 s.ctx.fillStyle=colors.overlay;s.ctx.fillRect(0,0,s.w,s.h);
 s.hit({x:0,y:0,w:s.w,h:s.h},()=>{});
 s.panel({x,y,w,h});
 this.modalArea={x,y,w,h};this.modalExtent=0;this.modalScroll=0;

 const left=x+18,innerW=w-36;
 const off=state.draft.direction==='off';
 const dirOptions=DRAG_OFFSET_DIRECTIONS.map(item=>[item.id,item.label] as const);
 const matchedPreset=off?null:matchingDragOffsetPreset(state.draft.distance);

 // Header + close button
 if(landscape){
  s.text('拖动防遮挡',left,y+12,17,colors.ink,800,120);
  s.text('点击和拖动光标自动偏移，避开手指',left+104,y+16,11,colors.muted,500,innerW-140);
  s.button({x:x+w-38,y:y+8,w:28,h:28},'',()=>this.closeModal());
  s.icon('close',{x:x+w-35,y:y+11,w:22,h:22},colors.ink);
  s.ctx.fillStyle=colors.line;s.ctx.fillRect(left,y+42,innerW,1);

  const bodyY=y+50,bodyH=h-62;
  const padW=Math.round((innerW-14)*.43);
  state.padRect={x:left,y:bodyY,w:padW,h:bodyH};
  drawLiveTestPad(this,state,state.padRect,true);

  const ctrlX=left+padW+14,ctrlW=innerW-padW-14;
  let cy=bodyY;
  s.text('偏移方向',ctrlX,cy,12,colors.ink,750);cy+=19;
  s.segments({x:ctrlX,y:cy,w:ctrlW,h:34},dirOptions,state.draft.direction,next=>{
   state.draft.direction=next;
   this.invalidate();
  });
  cy+=42;

  s.text('偏移距离',ctrlX,cy,12,colors.ink,750);
  const valText=off?'已关闭':dragOffsetTierLabel(state.draft.distance)+' · '+state.draft.distance;
  s.text(valText,ctrlX+ctrlW-s.measure(valText,12,750),cy,12,off?colors.muted:colors.berry,750);
  cy+=20;

  const pGap=8,pW=(ctrlW-pGap*2)/3;
  DRAG_OFFSET_PRESETS.forEach((preset,index)=>{
   const pr={x:ctrlX+index*(pW+pGap),y:cy,w:pW,h:30};
   s.button(pr,preset.label,()=>{
    state.draft.distance=preset.distance;
    this.invalidate();
   },{tone:matchedPreset===preset.id?'berry':'cream',disabled:off,fontSize:12});
  });
  cy+=36;

  drawDistanceSlider(this,state,{x:ctrlX,y:cy,w:ctrlW,h:34});
  cy+=38;

  s.text('之后随时可在「设置」或房间「更多」里修改',ctrlX,cy,11,colors.muted,500,ctrlW);

  const btnH=38,btnY=bodyY+bodyH-btnH;
  const leftW=Math.floor((ctrlW-10)*(state.firstTime?.43:.38)),rightW=ctrlW-leftW-10;
  if(state.firstTime){
   s.button({x:ctrlX,y:btnY,w:leftW,h:btnH},'关闭防遮挡',()=>this.applyDragOffset({direction:'off',distance:state.draft.distance}),{tone:'cream',fontSize:13});
   s.button({x:ctrlX+leftW+10,y:btnY,w:rightW,h:btnH},'确认使用',()=>this.applyDragOffset(state.draft),{tone:'berry',fontSize:14});
  }else{
   s.button({x:ctrlX,y:btnY,w:leftW,h:btnH},'恢复默认',()=>{state.draft={...DEFAULT_DRAG_OFFSET};this.invalidate();},{tone:'cream',fontSize:13});
   s.button({x:ctrlX+leftW+10,y:btnY,w:rightW,h:btnH},'保存设置',()=>this.applyDragOffset(state.draft),{tone:'berry',fontSize:14});
  }
  return;
 }

 // Portrait / Tablet layout
 s.text('拖动防遮挡',left,y+14,19,colors.ink,800,innerW-40);
 s.text('点击和拖动光标自动偏移，用光标对准抓拼块',left,y+39,12,colors.muted,500,innerW-40);
 s.button({x:x+w-42,y:y+12,w:30,h:30},'',()=>this.closeModal());
 s.icon('close',{x:x+w-39,y:y+15,w:24,h:24},colors.ink);
 s.ctx.fillStyle=colors.line;s.ctx.fillRect(left,y+60,innerW,1);

 const btnH=42,btnY=y+h-btnH-14;
 const controlsReserve=206;
 const padY=y+68;
 const padH=clamp(btnY-controlsReserve-padY-12,110,176);
 state.padRect={x:left,y:padY,w:innerW,h:padH};
 drawLiveTestPad(this,state,state.padRect,padH<136);

 let cy=padY+padH+12;
 s.text('偏移方向',left,cy,13,colors.ink,750);cy+=21;
 s.segments({x:left,y:cy,w:innerW,h:36},dirOptions,state.draft.direction,next=>{
  state.draft.direction=next;
  this.invalidate();
 });
 cy+=46;

 s.text('偏移距离',left,cy,13,colors.ink,750);
 const valText=off?'已关闭':dragOffsetTierLabel(state.draft.distance)+' · '+state.draft.distance;
 s.text(valText,left+innerW-s.measure(valText,13,750),cy,13,off?colors.muted:colors.berry,750);
 cy+=22;

 const pGap=8,pW=(innerW-pGap*2)/3;
 DRAG_OFFSET_PRESETS.forEach((preset,index)=>{
  const pr={x:left+index*(pW+pGap),y:cy,w:pW,h:34};
  s.button(pr,preset.label,()=>{
   state.draft.distance=preset.distance;
   this.invalidate();
  },{tone:matchedPreset===preset.id?'berry':'cream',disabled:off,fontSize:13});
 });
 cy+=42;

 drawDistanceSlider(this,state,{x:left,y:cy,w:innerW,h:36});
 cy+=42;

 const note='之后随时可在「设置」或房间「更多」里调整';
 s.text(note,x+(w-s.measure(note,11,500))/2,Math.min(cy,btnY-20),11,colors.muted,500,innerW);

 const leftW=Math.floor((innerW-10)*(state.firstTime?.42:.38)),rightW=innerW-leftW-10;
 if(state.firstTime){
  s.button({x:left,y:btnY,w:leftW,h:btnH},'关闭防遮挡',()=>this.applyDragOffset({direction:'off',distance:state.draft.distance}),{tone:'cream',fontSize:14});
  s.button({x:left+leftW+10,y:btnY,w:rightW,h:btnH},'确认使用',()=>this.applyDragOffset(state.draft),{tone:'berry',fontSize:15});
 }else{
  s.button({x:left,y:btnY,w:leftW,h:btnH},'恢复默认',()=>{state.draft={...DEFAULT_DRAG_OFFSET};this.invalidate();},{tone:'cream',fontSize:14});
  s.button({x:left+leftW+10,y:btnY,w:rightW,h:btnH},'保存设置',()=>this.applyDragOffset(state.draft),{tone:'berry',fontSize:15});
 }
}

export function inputDragOffsetPanel(this:AppHost,input:Input):boolean{
 if(input.type==='wheel')return true;
 const state=this.dragOffsetModal as DragOffsetModalState|null;
 if(!state)return this.stage.input(input);
 if(input.type==='cancel'){
  state.activeControl=null;
  this.invalidate();
  return this.stage.input(input);
 }
 const point=input.changed[0]??input.points[0];
 if(!point)return this.stage.input(input);

 if(state.activeControl){
  const active=state.activeControl;
  if(input.type==='move'){
   const tracked=input.points.find(p=>p.id===active.pointer)??point;
   if(active.kind==='pad')updatePadFinger(state,tracked.x,tracked.y);
   else updateSliderDistance(state,tracked.x);
   this.invalidate();
   return true;
  }
  if(input.type==='up'){
   const ended=input.changed.some(p=>p.id===active.pointer)||!input.points.some(p=>p.id===active.pointer);
   if(ended){
    if(active.kind==='pad')updatePadFinger(state,point.x,point.y);
    else updateSliderDistance(state,point.x);
    state.activeControl=null;
    this.invalidate();
   }
   return true;
  }
 }

 if(input.type==='down'){
  if(state.padRect.w>0&&inside(state.padRect,point.x,point.y)){
   this.stage.input({type:'cancel',points:[],changed:[]});
   state.activeControl={kind:'pad',pointer:point.id};
   state.tried=true;
   updatePadFinger(state,point.x,point.y);
   this.invalidate();
   return true;
  }
  if(state.draft.direction!=='off'&&state.sliderRect.w>0&&inside(state.sliderRect,point.x,point.y)){
   this.stage.input({type:'cancel',points:[],changed:[]});
   state.activeControl={kind:'slider',pointer:point.id};
   updateSliderDistance(state,point.x);
   this.invalidate();
   return true;
  }
 }

 return this.stage.input(input);
}
