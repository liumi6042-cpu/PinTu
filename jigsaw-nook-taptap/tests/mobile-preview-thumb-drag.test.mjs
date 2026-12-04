import test from 'node:test';
import assert from 'node:assert/strict';
import {PuzzleBoard,DRAG_SLOP} from '../mobile/puzzle-board.ts';
import {createFittedPuzzle} from '../lib/puzzle-engine.ts';

function platform(){
 const commands=[],ctx=new Proxy({isPointInPath:()=>true,measureText:text=>({width:text.length*8})},{get:(target,name)=>name in target?target[name]:(...args)=>commands.push([name,...args]),set:(target,name,value)=>{target[name]=value;return true;}});
 const canvas=()=>({width:1,height:1,getContext:()=>ctx}),noop=()=>()=>{};
 return {commands,ctx,canvas:canvas(),createCanvas:canvas,createImage:()=>({naturalWidth:1200,naturalHeight:900,set src(value){queueMicrotask(()=>this.onload());}}),onHide:noop,onShow:noop,frame:()=>1,cancelFrame(){},config:{id:'taptap'}};
}

async function setup({rect={x:0,y:80,w:900,h:600},topInset=6,landscape=false}={}){
 const p=platform(),state=createFittedPuzzle('test',8,6,123),board=new PuzzleBoard(p,state,()=>{}),events=[];
 board.setRect(rect);await board.setImage('test.png');board.networkReady=true;
 board.phoneLandscapeRoom=landscape;board.previewTopInset=topInset;
 board.network={canAcquire:()=>true,acquire:async id=>(events.push(['claim',id]),true),move(){},drop:async id=>events.push(['drop',id]),release:id=>events.push(['release',id])};
 board.showPreview=true;board.draw(p.ctx);
 return {p,state,board,events};
}

const down=(board,p)=>board.input({type:'down',points:[p],changed:[p]});
const move=(board,p)=>board.input({type:'move',points:[p],changed:[p]});
const up=(board,p)=>board.input({type:'up',points:[],changed:[p]});
const within=(a,r)=>a.x>=r.x-.01&&a.y>=r.y-.01&&a.x+a.w<=r.x+r.w+.01&&a.y+a.h<=r.y+r.h+.01;

test('原图小窗 can be dragged anywhere inside the room screen, clamps to bounds, and still zooms on tap',async()=>{
 const {p,board,events}=await setup();
 const initial={...board.previewThumb};
 assert.ok(initial&&within(initial,board.rect),'starts in default top-right corner inside the room');
 const start={id:1,x:initial.x+initial.w/2,y:initial.y+initial.h/2},camera={...board.camera};

 // Drag to bottom-left inside the room.
 assert.equal(down(board,start),true);
 const target={id:1,x:140,y:540};
 assert.equal(move(board,target),true);
 assert.equal(up(board,target),true);
 board.draw(p.ctx);
 assert.equal(board.previewZoomed,false,'dragging never opens the zoomed preview');
 assert.deepEqual(board.camera,camera,'dragging the thumbnail never pans the table');
 assert.deepEqual(events,[],'dragging the thumbnail never grabs a piece');
 const moved={...board.previewThumb};
 assert.ok(Math.abs(moved.x-(initial.x+target.x-start.x))<.01&&Math.abs(moved.y-(initial.y+target.y-start.y))<.01,'moved to the exact dragged spot');

 // Short tap (< DRAG_SLOP) at the new position opens zoomed preview; closing keeps the new position.
 const tapStart={id:2,x:moved.x+moved.w/2,y:moved.y+moved.h/2},tapEnd={id:2,x:tapStart.x+DRAG_SLOP/2,y:tapStart.y};
 assert.equal(down(board,tapStart),true);assert.equal(move(board,tapEnd),true);assert.equal(up(board,tapEnd),true);
 assert.equal(board.previewZoomed,true,'tap at moved spot opens large preview');
 board.closePreviewZoom();board.draw(p.ctx);
 assert.deepEqual(board.previewThumb,moved,'closing large preview restores the dragged spot');

 // Dragging past all four edges clamps cleanly inside the room bounds (6 pt inset).
 const dragTo=(dx,dy)=>{
  const cur={...board.previewThumb},s={id:3,x:cur.x+cur.w/2,y:cur.y+cur.h/2},e={id:3,x:s.x+dx,y:s.y+dy};
  down(board,s);move(board,e);up(board,e);board.draw(p.ctx);return {...board.previewThumb};
 };
 const topLeft=dragTo(-2000,-2000);
 assert.equal(topLeft.x,board.rect.x+6);assert.equal(topLeft.y,board.rect.y+6);
 const bottomRight=dragTo(3000,3000);
 assert.ok(Math.abs(bottomRight.x-(board.rect.x+board.rect.w-bottomRight.w-6))<.01);
 assert.ok(Math.abs(bottomRight.y-(board.rect.y+board.rect.h-bottomRight.h-6))<.01);
 board.destroy();
});

test('原图小窗 respects the floating landscape header top inset and re-clamps on resize',async()=>{
 const {p,board}=await setup({rect:{x:0,y:0,w:844,h:390},topInset:58,landscape:true});
 const initial={...board.previewThumb},start={id:1,x:initial.x+initial.w/2,y:initial.y+initial.h/2};
 // Try dragging upward into the floating header area and past the left edge.
 down(board,start);move(board,{id:1,x:-40,y:-40});up(board,{id:1,x:-40,y:-40});board.draw(p.ctx);
 assert.equal(board.previewThumb.y,58,'stops below the floating top bar so it cannot get trapped under header buttons');
 assert.equal(board.previewThumb.x,6,'clamps to the left edge');

 // Drag to the right side, then shrink the room (e.g. rotating to portrait or opening tool column).
 const cur={...board.previewThumb},s={id:2,x:cur.x+cur.w/2,y:cur.y+cur.h/2};
 down(board,s);move(board,{id:2,x:760,y:320});up(board,{id:2,x:760,y:320});board.draw(p.ctx);
 assert.ok(board.previewThumb.x>600);
 board.setRect({x:0,y:77,w:390,h:700});board.previewTopInset=6;board.phoneLandscapeRoom=false;board.draw(p.ctx);
 assert.ok(within(board.previewThumb,board.rect),'re-clamps inside the smaller rotated room');
 assert.ok(board.previewThumb.x+board.previewThumb.w<=board.rect.x+board.rect.w-6+.01);
 board.destroy();
});

test('open tray stays on top of an overlapped 原图小窗; closing the tray lets it drag freely and Escape cleanly ends drag',async()=>{
 const {p,board}=await setup({rect:{x:0,y:80,w:900,h:600}});
 board.trayOpen=true;board.draw(p.ctx);
 const tray=board.trayFrame,initial={...board.previewThumb},s={id:1,x:initial.x+initial.w/2,y:initial.y+initial.h/2};
 // Drag the thumbnail down into the open tray area.
 const ontoTray={id:1,x:tray.x+tray.w/2,y:tray.y+tray.h/2};
 down(board,s);move(board,ontoTray);up(board,ontoTray);board.draw(p.ctx);
 const onTray={...board.previewThumb};
 assert.ok(onTray.y+onTray.h>tray.y,'thumbnail can be moved anywhere in the room, including behind the tray');

 // While the open tray covers the thumbnail, touching the overlapped tray area hits the tray rather than the underlying thumbnail.
 const overlapPt={id:2,x:onTray.x+onTray.w/2,y:onTray.y+onTray.h/2};
 down(board,overlapPt);
 assert.equal(board.thumbTouch,null,'overlapped open tray beats the underlying thumbnail on touch');
 assert.notEqual(board.trayTouch,null,'tray handles touches on its visible surface');
 up(board,overlapPt);

 // Closing the tray uncovers the thumbnail so it can be dragged back up, and Escape cleanly ends the drag.
 board.trayOpen=false;board.draw(p.ctx);
 const grab={id:3,x:onTray.x+onTray.w/2,y:onTray.y+onTray.h/2},backUp={id:3,x:grab.x,y:board.rect.y+120};
 down(board,grab);move(board,backUp);
 assert.notEqual(board.thumbTouch,null,'uncovered thumbnail drags cleanly');
 assert.equal(board.drag,null,'dragging thumbnail does not drag board pieces');
 board.input({type:'key',key:'Escape',keyDown:true,points:[],changed:[]});
 assert.equal(board.thumbTouch,null,'Escape cleanly ends an active thumbnail drag');
 board.draw(p.ctx);
 assert.ok(board.previewThumb.y<tray.y,'thumbnail moved cleanly back above the tray');
 board.destroy();
});
