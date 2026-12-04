import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as turn,setTimeout as wait} from 'node:timers/promises';
import {PuzzleBoard,DRAG_SLOP,TRAY_STRIP_PX,TRAY_LIFT_MS} from '../mobile/puzzle-board.ts';
import {createFittedPuzzle,createPuzzle,placedCount} from '../lib/puzzle-engine.ts';
import {RoomClient} from '../lib/room-client.ts';
import {makeRoom,addMember,applyAction,snapshot,PHOTO_IDS} from '../lib/room-engine.ts';
import {supportsPieceCount} from '../lib/piece-policy.ts';
import {createOfflineRoomServer} from '../lib/offline-play.ts';

/** A recording 2D context: calls are logged, and every globalAlpha assignment is kept. */
function platform(){
 const commands=[],alphas=[],ctx=new Proxy({isPointInPath:()=>true,measureText:text=>({width:text.length*8})},{get:(target,name)=>name in target?target[name]:(...args)=>commands.push([name,...args]),set:(target,name,value)=>{if(name==='globalAlpha')alphas.push(value);target[name]=value;return true;}});
 const canvas=()=>({width:1,height:1,getContext:()=>ctx}),noop=()=>()=>{};
 return {commands,alphas,ctx,canvas:canvas(),createCanvas:canvas,createImage:()=>({naturalWidth:800,naturalHeight:600,set src(value){queueMicrotask(()=>this.onload());}}),onHide:noop,onShow:noop,frame:()=>1,cancelFrame(){},config:{id:'taptap'}};
}
const until=async condition=>{for(let i=0;i<300;i++){if(condition())return;await turn();}assert.fail('did not settle');};
const down=(board,points,changed=points)=>board.input({type:'down',points,changed});
const move=(board,points,changed=points)=>board.input({type:'move',points,changed});
const up=(board,points,changed)=>board.input({type:'up',points,changed});
const groupOf=(board,id)=>board.state.groups.find(g=>g.id===id);
const unit=board=>({w:board.board.width/board.state.cols,h:board.board.height/board.state.rows});
/** Screen point of a tray cell (page-relative index) and the group it shows. */
function cell(board,index=0,id=1){
 const v=board.trayLayout(),group=v.groups[board.trayPage*v.pageSize+index];
 return {group,point:{id,x:v.r.x+8+(index%v.columns+.5)*v.cellW,y:v.r.y+v.top+(Math.floor(index/v.columns)+.5)*v.cellH}};
}
/** Screen point of the centre of piece `piece`, placed at offset dx/dy. */
function screenOf(board,piece,dx=0,dy=0,id=1){
 const {w,h}=unit(board),c=board.camera,col=piece%board.state.cols,row=Math.floor(piece/board.state.cols);
 return {id,x:board.rect.x+c.x+(board.board.x+(col+.5)*w+dx)*c.z,y:board.rect.y+c.y+(board.board.y+(row+.5)*h+dy)*c.z};
}
/** Lifts a cell's group out of the tray and returns it with the finger now on the table. */
function pullOut(board,index=0){
 const {group,point}=cell(board,index),origin={dx:group.dx,dy:group.dy};
 down(board,[point]);const lifted={...point,y:point.y-DRAG_SLOP-4};move(board,[lifted]);
 return {group,origin,point,lifted};
}
async function boardFixture({network}={}){
 const p=platform(),state=createFittedPuzzle('test',8,6,123),board=new PuzzleBoard(p,state,()=>{}),events=[],notices=[];
 board.setRect({x:10,y:80,w:390,h:700});await board.setImage('test.png');board.networkReady=true;board.onNotice=text=>notices.push(text);
 board.network=network??{canAcquire:()=>true,acquire:async id=>(events.push(['claim',id]),true),move:(id,dx,dy)=>events.push(['move',id,dx,dy]),drop:async(id,dx,dy)=>events.push(['drop',id,dx,dy]),release:id=>events.push(['release',id])};
 board.trayOpen=true;board.draw(p.ctx);
 return {p,state,board,events,notices};
}

test('a tap on a tray cell still only locates the group, and the transparent header stays clear of hint text',async()=>{
 const {p,board,events,state}=await boardFixture(),before=JSON.stringify(state.groups),{group,point}=cell(board,2);
 assert.equal(p.commands.some(([name,text])=>name==='fillText'&&(text==='点选定位 · 拖出放置'||text==='横划翻页')),false,'transparent docked header omits blocking center hint text');
 down(board,[point]);move(board,[{...point,x:point.x+3}]);up(board,[],[{...point,x:point.x+3}]);
 assert.deepEqual(events,[],'no claim, move or drop');assert.equal(JSON.stringify(state.groups),before);
 assert.equal(board.focusedPiece,group.pieces[0]);assert.equal(board.trayLayout().r.h>TRAY_STRIP_PX,true);
 board.destroy();
});

test('a long press lifts the cell, and then any movement pulls the group out',async()=>{
 const {p,board,events}=await boardFixture(),full=board.trayLayout().r,{group,point}=cell(board,3);
 down(board,[point]);await wait(TRAY_LIFT_MS+40);
 p.commands.length=0;board.draw(p.ctx);assert.equal(board.trayTouch.lifted,true,'the cell is lifted');
 move(board,[{...point,x:point.x+2}]);assert.deepEqual(events[0],['claim',group.id],'two pixels are enough once lifted');
 assert.ok(board.trayDrag,'enters tray drag-out mode');assert.deepEqual(board.trayLayout().r,full,'return zone keeps full tray size');up(board,[],[{...point,x:point.x+2}]);await turn();
 assert.equal(events.at(-1)[0],'drop');board.destroy();
});

test('a long press released without moving puts nothing down and does not locate; a quick tap still locates',async()=>{
 const {board,events,state}=await boardFixture(),before=JSON.stringify(state.groups),camera={...board.camera},{group,point}=cell(board,1);
 down(board,[point]);await wait(TRAY_LIFT_MS+40);up(board,[],[point]);await turn();
 assert.deepEqual(events,[]);assert.equal(JSON.stringify(state.groups),before);assert.deepEqual(board.camera,camera,'no locate');assert.equal(board.focusedPiece,null);
 down(board,[point]);await wait(TRAY_LIFT_MS/3);up(board,[],[point]);await wait(TRAY_LIFT_MS);
 assert.equal(board.focusedPiece,group.pieces[0],'the quick tap locates');assert.deepEqual(events,[]);assert.equal(board.trayTouch,null);
 board.destroy();
});

test('a second finger or a cancelled touch stops the long press',async()=>{
 const {board,events}=await boardFixture(),{point}=cell(board,0),other={id:2,x:board.rect.x+200,y:board.rect.y+100};
 down(board,[point]);await wait(TRAY_LIFT_MS/3);down(board,[point,other],[other]);await wait(TRAY_LIFT_MS);
 assert.notEqual(board.trayTouch?.lifted,true,'a pinch never lifts');move(board,[{...point,x:point.x+2},other],[{...point,x:point.x+2}]);assert.deepEqual(events,[]);
 up(board,[],[point,other]);
 down(board,[point]);board.input({type:'cancel',points:[],changed:[]});await wait(TRAY_LIFT_MS+40);
 assert.equal(board.trayTouch,null);assert.deepEqual(events,[]);board.destroy();
});

test('sliding off a cell pulls the group out under the finger, keeps a full-size return zone, and drops where it is let go',async()=>{
 const {board,events}=await boardFixture();board.trayPage=1;const full=board.trayLayout().r,{group,lifted}=pullOut(board,1);
 assert.deepEqual(events[0],['claim',group.id]);
 const held=screenOf(board,group.pieces[0],groupOf(board,group.id).dx,groupOf(board,group.id).dy);
 assert.ok(Math.abs(held.x-lifted.x)<.01&&Math.abs(held.y-lifted.y)<.01,'the cell piece sits centred under the finger');
 assert.ok(board.trayDrag,'tray drag active');
 assert.deepEqual(board.trayLayout().r,full,'return zone keeps full tray height and bottom');
 const there={...lifted,x:board.rect.x+120,y:board.rect.y+150};move(board,[there]);
 const g=groupOf(board,group.id),at=screenOf(board,group.pieces[0],g.dx,g.dy);assert.ok(Math.abs(at.x-there.x)<.01&&Math.abs(at.y-there.y)<.01,'the group follows the finger');
 up(board,[],[there]);await turn();
 assert.deepEqual(events.at(-1),['drop',group.id,groupOf(board,group.id).dx,groupOf(board,group.id).dy]);
 assert.deepEqual(board.trayLayout().r,full,'the tray opens again at full height');assert.equal(board.trayPage,1,'on the same page');
 board.destroy();
});

test('letting go anywhere in the full-size return zone (upper edge or swiped below) puts the group back on its own spot without drop assist',async()=>{
 for(const rect of [{x:10,y:80,w:390,h:700},{x:0,y:77,w:1024,h:691}]){
  const p=platform(),state=createFittedPuzzle('test',8,6,123),board=new PuzzleBoard(p,state,()=>{}),events=[];
  board.setRect(rect);await board.setImage('test.png');board.networkReady=true;
  if(rect.w>rect.h)board.trayBottomInset=6;
  board.network={canAcquire:()=>true,acquire:async id=>(events.push(['claim',id]),true),move:(id,dx,dy)=>events.push(['move',id,dx,dy]),drop:async(id,dx,dy)=>events.push(['drop',id,dx,dy]),release:id=>events.push(['release',id])};
  board.trayOpen=true;board.draw(p.ctx);
  const full=board.trayLayout().r;
  assert.ok(full.h>TRAY_STRIP_PX*2,'full return zone is much larger than old 28px strip');

  // 1. Pull up above the tray, then swipe slightly down into the TOP of the full return zone (well above old 28px strip).
  const first=pullOut(board,0),above={...first.lifted,y:rect.y+120};
  move(board,[above]);
  p.commands.length=0;board.draw(p.ctx);
  assert.ok(p.commands.some(([name,text])=>name==='fillText'&&text==='↓ 拖回此处 · 放回托盘'),'shows calm return prompt while dragging above the zone');
  const topEdge={...first.lifted,x:full.x+full.w/2,y:full.y+10};
  assert.ok(topEdge.y<full.y+full.h-TRAY_STRIP_PX-20,'release spot is high inside the full tray zone, far above the old strip');
  move(board,[topEdge]);
  p.commands.length=0;board.draw(p.ctx);
  assert.ok(p.commands.some(([name,text])=>name==='fillText'&&text==='↓ 松手放回托盘'),'highlights return zone immediately when finger enters its top edge');
  // Verify the dragged piece is drawn AFTER the return zone text so it stays vivid on top.
  const returnTextIdx=p.commands.findIndex(([name,text])=>name==='fillText'&&text==='↓ 松手放回托盘');
  const pieceDrawAfter=p.commands.slice(returnTextIdx+1).some(([name])=>name==='drawImage');
  assert.equal(pieceDrawAfter,true,'dragged piece renders on top of the translucent return zone');
  up(board,[],[topEdge]);await turn();
  assert.deepEqual({dx:groupOf(board,first.group.id).dx,dy:groupOf(board,first.group.id).dy},first.origin,'upper-edge drop returns to origin');
  assert.deepEqual(events.at(-1),['drop',first.group.id,first.origin.dx,first.origin.dy]);
  assert.equal(board.trayDrag,null);

  // 2. Fast downward swipe that overshoots past the tray bottom into the bottom margin also returns cleanly to origin.
  const second=pullOut(board,1);
  move(board,[{...second.lifted,y:rect.y+120}]);
  const overshoot={...second.lifted,x:full.x+full.w/2,y:full.y+full.h+24};
  move(board,[overshoot]);up(board,[],[overshoot]);await turn();
  assert.deepEqual({dx:groupOf(board,second.group.id).dx,dy:groupOf(board,second.group.id).dy},second.origin,'overshooting downward below the tray still returns to origin');
  assert.deepEqual(events.at(-1),['drop',second.group.id,second.origin.dx,second.origin.dy]);
  board.destroy();
 }
});

test('a group held by another player is dimmed in the tray, can be located but not pulled out',async()=>{
 const {p,board,events,notices,state}=await boardFixture(),{group}=cell(board,0);
 board.syncRemote({...state,groups:state.groups.map(g=>({...g,pieces:[...g.pieces]}))},{[group.id]:{name:'小满',color:'#88aaee'}},new Set(),false);
 p.alphas.length=0;board.draw(p.ctx);assert.ok(p.alphas.includes(.35),'the held cell is drawn faded');
 const {point}=cell(board,0);down(board,[point]);assert.equal(notices.at(-1),'小满 正在移动这组拼块','told on press');
 move(board,[{...point,y:point.y-30}]);up(board,[],[{...point,y:point.y-30}]);
 assert.deepEqual(events,[],'never claimed');board.destroy();
});

test('a refused claim springs the group back to its spot and restores the tray; a busy room refuses up front',async()=>{
 let answer;const events=[],network={canAcquire:()=>true,acquire:id=>(events.push(['claim',id]),new Promise(resolve=>{answer=resolve;})),move(){},drop:async(id)=>events.push(['drop',id]),release(){}};
 const {board,notices}=await boardFixture({network}),{group,origin,lifted}=pullOut(board,0);
 move(board,[{...lifted,y:lifted.y-60}]);answer(false);await turn();
 assert.deepEqual({dx:groupOf(board,group.id).dx,dy:groupOf(board,group.id).dy},origin);assert.equal(notices.at(-1),'这组拼块没能确认，已恢复服务器位置');
 assert.ok(board.trayLayout().r.h>TRAY_STRIP_PX);up(board,[],[{...lifted,y:lifted.y-60}]);await turn();
 assert.deepEqual(events,[['claim',group.id]],'nothing is dropped after the refusal');
 network.canAcquire=()=>false;const second=pullOut(board,1);
 assert.equal(notices.at(-1),'正在同步拼块位置，请稍候');assert.deepEqual({dx:groupOf(board,second.group.id).dx,dy:groupOf(board,second.group.id).dy},second.origin);
 assert.equal(events.length,1);board.destroy();
});

test('a second finger pans while the pulled-out group stays held, and a cancelled touch drops it where it lies',async()=>{
 const {board,events}=await boardFixture(),{group,lifted}=pullOut(board,0),there={...lifted,y:board.rect.y+200};move(board,[there]);
 const b={id:2,x:board.rect.x+300,y:board.rect.y+100},camera={...board.camera};down(board,[there,b],[b]);
 move(board,[there,{...b,x:b.x-40,y:b.y+25}],[{...b,x:b.x-40,y:b.y+25}]);
 assert.equal(board.camera.z,camera.z);assert.notDeepEqual([board.camera.x,board.camera.y],[camera.x,camera.y],'the second finger pans');
 const g=groupOf(board,group.id),at=screenOf(board,group.pieces[0],g.dx,g.dy);assert.ok(Math.abs(at.x-there.x)<.01&&Math.abs(at.y-there.y)<.01,'still under the holding finger');
 board.input({type:'cancel',points:[],changed:[]});await turn();
 assert.deepEqual(events.at(-1),['drop',group.id,groupOf(board,group.id).dx,groupOf(board,group.id).dy]);assert.ok(board.trayLayout().r.h>TRAY_STRIP_PX);
 board.destroy();
});

// The real RoomClient against the room engine, the device-only solo mode and the offline room server.
const roomId='a'.repeat(32),playerId='b'.repeat(32),token='c'.repeat(32);
const storage=()=>{const values=new Map();return {values,get:k=>values.get(k)??null,set:(k,v)=>values.set(k,v),remove:k=>values.delete(k)};};
let serial=100;const randomId=()=>(++serial).toString(16).padStart(32,'0');
async function attach(t,ticket,deps){
 const p=platform(),board=new PuzzleBoard(p,structuredClone(ticket.room.puzzle),()=>{});board.setRect({x:0,y:60,w:390,h:760});await board.setImage('test.png');
 const client=new RoomClient(ticket,{randomId,emit(){},hidden:()=>false,now:()=>Date.now(),performanceNow:()=>Date.now(),...deps});
 const detach=client.attach(board);t.after(()=>{detach();board.destroy();});board.networkReady=true;await until(()=>!client.polling);
 board.trayOpen=true;board.draw(p.ctx);return {board,client};
}
/** The tray index of a single loose piece whose own spot is above the tray. */
function topPiece(board){const v=board.trayLayout();return v.groups.findIndex(g=>g.pieces.length===1&&Math.floor(g.pieces[0]/board.state.cols)<2&&v.groups.indexOf(g)<v.pageSize);}
function roomFixture(t,solo){
 const image=PHOTO_IDS.find(id=>supportsPieceCount(id,108)),room=makeRoom(roomId,image,108,Date.now());room.puzzle=createPuzzle('seaside',12,9,123);
 const member=addMember(room,playerId,'玩家','digest',Date.now()),ticket={token,playerId,room:snapshot(room,Date.now())},requests=[],store=storage();
 const fetch=async(url,init)=>{const action=init?.body?JSON.parse(init.body):null;requests.push(action);
  if(action?.type==='batch'){for(const op of action.ops){applyAction(room,member,{type:'claim',groupId:op.groupId},Date.now());applyAction(room,member,{type:'drop',groupId:op.groupId,dx:op.dx,dy:op.dy,seq:1},Date.now());}return Response.json({...snapshot(room,Date.now()),soloBatch:{applied:action.ops.map(op=>op.requestId),skipped:[],stopped:null},mobileContributions:[]});}
  if(action&&action.type!=='leave'){applyAction(room,member,action,Date.now());room.revision++;}return Response.json(snapshot(room,Date.now()));};
 return {room,ticket,requests,deps:{fetch,storage:store,...(solo?{solo:{enabled:()=>true,storage:store,energy:()=>null}}:{})}};
}

test('in a shared room the pull-out is an ordinary claim, move and drop, and the strip returns the room position',async t=>{
 const f=roomFixture(t,false),{board,client}=await attach(t,f.ticket,f.deps);assert.equal(client.localPlay,false);
 const {group,origin,lifted}=pullOut(board,0),there={...lifted,x:board.rect.x+200,y:board.rect.y+180};move(board,[there]);
 await until(()=>f.requests.some(a=>a?.type==='claim'));up(board,[],[there]);
 await until(()=>f.requests.some(a=>a?.type==='drop')&&!Object.keys(f.room.leases).length);
 const kept=groupOf(board,group.id),server=f.room.puzzle.groups.find(g=>g.id===group.id);
 assert.deepEqual({dx:server.dx,dy:server.dy},{dx:kept.dx,dy:kept.dy});assert.notDeepEqual({dx:server.dx,dy:server.dy},origin);
 assert.ok(f.requests.some(a=>a?.type==='claim'&&a.groupId===group.id)&&f.requests.some(a=>a?.type==='drop'&&a.groupId===group.id));
 const second=pullOut(board,1);move(board,[{...second.lifted,y:board.rect.y+150}]);const strip=board.trayLayout().r,back={...second.lifted,x:strip.x+20,y:strip.y+10};move(board,[back]);
 await until(()=>f.requests.filter(a=>a?.type==='claim').length===2);up(board,[],[back]);
 await until(()=>f.requests.filter(a=>a?.type==='drop').length===2&&!Object.keys(f.room.leases).length);
 const returned=f.room.puzzle.groups.find(g=>g.id===second.group.id);assert.deepEqual({dx:returned.dx,dy:returned.dy},second.origin);
});

test('in solo local play the pull-out places the piece on the device without any request',async t=>{
 const f=roomFixture(t,true),{board,client}=await attach(t,f.ticket,f.deps);assert.equal(client.localPlay,true);
 const index=topPiece(board);assert.ok(index>=0);const sent=f.requests.length,{group,lifted}=pullOut(board,index);
 const home=screenOf(board,group.pieces[0]);move(board,[{...lifted,...home,id:lifted.id}]);up(board,[],[{...home,id:lifted.id}]);
 await until(()=>board.state.groups.find(g=>g.pieces.includes(group.pieces[0]))?.locked===true);
 assert.equal(f.requests.slice(sent).filter(a=>a&&a.type!=='batch'&&a.type!=='heartbeat').length,0,'no claim/move/drop request');
 assert.equal(client.pendingSoloOps>=1,true);
});

test('in an offline room the pull-out drops onto its spot and counts',async t=>{
 const catalog={schema:'jigsaw-offline/v1',seriesTitle:'拾光物语',firstClearEnergy:30,chapters:[{id:'ch-z',title:'第一章',albumId:'story-z',levels:[{id:'ch-z-1',imageId:'a',title:'一',pieces:12,cols:4,rows:3,line:'故事'}]}],free:[],photos:{a:{id:'a',title:'画',category:'故事',src:'/a.webp',thumbSrc:'/a-thumb.webp',width:1600,height:1200,artwork:{revision:'r',src:'/a.webp',thumbSrc:'/a-thumb.webp',width:1600,height:1200}}}};
 const server=createOfflineRoomServer({catalog,storage:storage(),now:()=>Date.now(),randomId}),ticket=server.createRoom({kind:'level',levelId:'ch-z-1'});
 const {board,client}=await attach(t,ticket,{fetch:server.fetch});assert.equal(client.localPlay,false);
 const index=topPiece(board);assert.ok(index>=0);const {group,lifted}=pullOut(board,index),home=screenOf(board,group.pieces[0],5,-4);
 move(board,[{...home,id:lifted.id}]);up(board,[],[{...home,id:lifted.id}]);
 await until(()=>placedCount(client.snapshot.puzzle)===1);assert.equal(client.snapshot.puzzle.groups.find(g=>g.pieces.includes(group.pieces[0])).locked,true);
});

test('placing, merging, or dragging a tray-focused piece clears its outline and locked pieces never render an outline',async()=>{
 const {p,board,state}=await boardFixture();
 const strokes=[];
 const origStroke=p.ctx.stroke;
 p.ctx.stroke=(...args)=>{strokes.push(p.ctx.strokeStyle);return origStroke(...args);};
 const {group,point}=cell(board,0),pieceId=group.pieces[0];

 // 1. Tapping a tray cell focuses the piece and draws a focus outline while loose.
 down(board,[point]);up(board,[],[point]);
 assert.equal(board.focusedPiece,pieceId);
 strokes.length=0;board.draw(p.ctx);
 assert.ok(strokes.includes('#cb7f90'),'loose focused piece draws focus outline');

 // 2. Locking the piece via syncRemote clears focusedPiece and stops drawing the focus outline.
 const lockedState=structuredClone(state);
 const lockedGroup=lockedState.groups.find(g=>g.id===group.id);
 lockedGroup.dx=0;lockedGroup.dy=0;lockedGroup.locked=true;
 board.syncRemote(lockedState,{},new Set(),false);
 assert.equal(board.focusedPiece,null,'locking clears focusedPiece');
 strokes.length=0;board.draw(p.ctx);
 assert.equal(strokes.includes('#cb7f90'),false,'placed piece does not draw focus outline');

 // 3. Even if focusedPiece or owners somehow still reference a locked piece, draw() clears focus and draws zero outlines on it.
 board.focusedPiece=pieceId;
 board.owners={[group.id]:{name:'队友',color:'#88aaee'}};
 strokes.length=0;board.draw(p.ctx);
 assert.equal(board.focusedPiece,null,'draw() prunes focus pointing to a locked piece');
 assert.equal(strokes.includes('#cb7f90'),false,'no focus stroke on locked group');
 assert.equal(strokes.includes('#88aaee'),false,'no owner stroke on locked group');

 // 4. Merging a focused loose piece into a bigger unlocked group clears focusedPiece.
 const looseA=board.state.groups.find(g=>!g.locked&&g.pieces.length===1);
 const looseB=board.state.groups.find(g=>!g.locked&&g.id!==looseA.id);
 board.focusMobilePiece(looseA.pieces[0]);
 assert.equal(board.focusedPiece,looseA.pieces[0]);
 const mergedState=structuredClone(board.state);
 const mergedTarget=mergedState.groups.find(g=>g.id===looseA.id);
 mergedTarget.pieces.push(...looseB.pieces);
 mergedState.groups=mergedState.groups.filter(g=>g.id!==looseB.id);
 board.syncRemote(mergedState,{},new Set(),false);
 assert.equal(board.focusedPiece,null,'merging into a larger group clears focusedPiece');

 // 5. Dragging and dropping a focused piece clears focusedPiece on drop commit.
 const looseC=board.state.groups.find(g=>!g.locked&&g.pieces.length===1);
 board.focusMobilePiece(looseC.pieces[0]);
 assert.equal(board.focusedPiece,looseC.pieces[0]);
 const cPt=screenOf(board,looseC.pieces[0],looseC.dx,looseC.dy);
 down(board,[cPt]);
 const moved={...cPt,x:cPt.x+DRAG_SLOP+10};
 move(board,[moved]);
 up(board,[],[moved]);
 assert.equal(board.focusedPiece,null,'dropping a dragged focused piece clears focusedPiece');
 board.destroy();
});

test('RoomClient strips stale server leases on locked groups so placed pieces never keep teammate outlines',async t=>{
 const f=roomFixture(t,false);
 const otherId='d'.repeat(32);
 addMember(f.room,otherId,'小满','digest2',Date.now());
 const target=f.room.puzzle.groups[0];
 target.dx=0;target.dy=0;target.locked=true;
 // Simulate a stale server lease lingering on an already-locked group.
 f.room.leases[target.id]={playerId:otherId,until:Date.now()+60_000};
 const ticket={token,playerId,room:snapshot(f.room,Date.now())};
 const {board}=await attach(t,ticket,f.deps);
 assert.equal(board.owners[target.id],undefined,'locked group is excluded from board.owners even if server leases contains it');
});

test('equipped cursor decoration hides the default pointer arrow and aligns its top-left tip to the cursor point',async()=>{
 const {p,board,state}=await boardFixture();
 const drawn=[];
 board.drawDecoration=(value,r)=>drawn.push({value,r});
 const paw={id:'cat-paw',title:'猫爪',artKey:'paw',color:'#f0a0a8'};
 const world={x:board.board.x+board.board.width/2,y:board.board.y+board.board.height/2};
 const screen=board.worldToScreen(world);
 const hasArrow=()=>p.commands.some(c=>c[0]==='moveTo'&&c[1]===1&&c[2]===1);

 // 1. Teammate without decoration draws the default arrow pointer and label at x=25.
 board.setCursors([{playerId:'plain',name:'小晴',level:3,color:'#88aaee',decoration:null,updatedAt:Date.now(),...world}]);
 p.commands.length=0;drawn.length=0;board.draw(p.ctx);
 assert.equal(hasArrow(),true,'teammate without decoration keeps the default pointer arrow');
 assert.equal(drawn.length,0);
 const plainText=p.commands.find(c=>c[0]==='fillText'&&c[1]==='小晴 · Lv.3');
 assert.equal(plainText?.[2],25,'plain arrow label stays at x=25');

 // 2. Teammate with cat-paw decoration hides the arrow pointer, aligns top-left tip to cursor point, and shifts label right.
 board.setCursors([{playerId:'cat',name:'阿喵',level:8,color:'#e9a0b1',decoration:paw,updatedAt:Date.now(),...world}]);
 p.commands.length=0;drawn.length=0;board.draw(p.ctx);
 assert.equal(hasArrow(),false,'default pointer arrow is hidden when teammate equips a cursor decoration');
 assert.equal(drawn.length,1);
 assert.ok(Math.abs(drawn[0].r.x-screen.x)<1e-6&&Math.abs(drawn[0].r.y-screen.y)<1e-6,'cat-paw top-left tip aligns to exact cursor point');
 assert.deepEqual([drawn[0].r.w,drawn[0].r.h],[26,26]);
 const catText=p.commands.find(c=>c[0]==='fillText'&&c[1]==='阿喵 · Lv.8');
 assert.equal(catText?.[2],33,'decorated cursor label shifts cleanly right of the 26px decoration');

 // 3. Landscape held-piece fallback (off-screen cursor) also hides the arrow when owner has a decoration and aligns decoration to the arrow anchor.
 board.phoneLandscapeRoom=true;
 board.setCursors([]);
 const held=state.groups.find(g=>!g.locked);
 board.syncRemote(structuredClone(state),{[held.id]:{playerId:'cat',name:'阿喵',color:'#e9a0b1',level:8,decoration:paw}},new Set(),false);
 p.commands.length=0;drawn.length=0;board.draw(p.ctx);
 assert.equal(hasArrow(),false,'landscape held-piece fallback hides default arrow when decoration is equipped');
 assert.equal(drawn.length,1);
 const piece=board.pieces[held.pieces[0]],w=board.board.width/state.cols,h=board.board.height/state.rows;
 const anchor=board.worldToScreen({x:board.board.x+piece.col*w+held.dx,y:board.board.y+piece.row*h+held.dy});
 assert.ok(Math.abs(drawn[0].r.x-anchor.x)<1e-6&&Math.abs(drawn[0].r.y-(anchor.y-7))<1e-6,'landscape held-piece decoration sits right where the arrow anchor was');

 // Without decoration in landscape held-piece fallback, the arrow still renders.
 board.syncRemote(structuredClone(state),{[held.id]:{playerId:'plain',name:'小晴',color:'#88aaee',level:3,decoration:null}},new Set(),false);
 p.commands.length=0;drawn.length=0;board.draw(p.ctx);
 assert.equal(hasArrow(),true,'landscape held-piece fallback without decoration keeps the arrow');
 assert.equal(drawn.length,0);

 // 4. Own cursor decoration also aligns its top-left tip to the pointer point.
 board.phoneLandscapeRoom=false;
 board.syncRemote(structuredClone(state),{},new Set(),false);
 board.selfDecoration=paw;
 board.input({type:'move',points:[],changed:[{id:1,...screen}]});
 const ownScreen=board.worldToScreen(board.screenToWorld(screen));
 drawn.length=0;board.draw(p.ctx);
 assert.equal(drawn.length,1);
 assert.ok(Math.abs(drawn[0].r.x-ownScreen.x)<1e-6&&Math.abs(drawn[0].r.y-ownScreen.y)<1e-6,'own decoration top-left tip aligns to touch/pointer point');
 board.destroy();
});

/** Place an unrelated loose board group directly underneath a screen point inside the tray. */
function placePieceUnder(board,group,screenPoint){
 const {w,h}=unit(board),piece=group.pieces[0],col=piece%board.state.cols,row=Math.floor(piece/board.state.cols);
 const world=board.world(screenPoint);
 group.dx=world.x-board.board.x-(col+.5)*w;group.dy=world.y-board.board.y-(row+.5)*h;
 return {dx:group.dx,dy:group.dy};
}
function emptyTablePoint(board,id){
 const r=board.rect,tray=board.trayFrame;
 for(let y=r.y+40;y<(tray?tray.y-30:r.y+r.h-40);y+=14)for(let x=r.x+40;x<r.x+r.w-40;x+=14){
  const pt={id,x,y};if(!board.groupAt(pt)&&!board.groupNear(pt))return pt;
 }
 throw Error('no empty point on table');
}

test('tapping or dragging inside the tray never pierces through to pieces underneath — even with grip finger, stale pointer, locked view, or active gesture',async()=>{
 const {board,events,state}=await boardFixture();
 board.trayHidesLoose=false;
 board.viewLocked=true;
 const c0=cell(board,0,2),c1=cell(board,1,3);
 const under=[...state.groups].reverse().find(g=>!g.locked&&g.id!==c0.group.id&&g.id!==c1.group.id);
 const underOrigin=placePieceUnder(board,under,c0.point);
 assert.equal(board.groupAt(c0.point)?.id,under.id,'setup: an unrelated loose piece sits directly under tray cell 0');

 // 1. Holding the tablet bezel with one hand (grip finger -> pointers.size === 1) while tapping and dragging in the tray.
 const bezel={id:1,x:board.rect.x+4,y:board.rect.y+120};
 down(board,[bezel],[bezel]);
 down(board,[bezel,c0.point],[c0.point]);
 up(board,[bezel],[c0.point]);
 assert.deepEqual(events,[],'bezel grip + tray tap never claims the piece underneath the tray');
 assert.deepEqual({dx:under.dx,dy:under.dy},underOrigin,'underlying piece stays untouched');
 assert.equal(board.focusedPiece,c0.group.pieces[0],'tray tap still locates the tapped tray cell');

 // Dragging another cell out while the bezel grip stays down pulls the tray cell, not the piece underneath.
 placePieceUnder(board,under,c1.point);
 const dragStart=cell(board,1,4);
 down(board,[bezel,dragStart.point],[dragStart.point]);
 const lifted={...dragStart.point,y:dragStart.point.y-DRAG_SLOP-12};
 move(board,[bezel,lifted],[lifted]);
 assert.deepEqual(events[0],['claim',dragStart.group.id],'claims the dragged tray cell, not the piece underneath');
 assert.notEqual(events[0][1],under.id);
 up(board,[bezel],[lifted]);await turn();
 up(board,[],[bezel]);
 events.length=0;

 // 2. Stale non-drag pointer (lockedTouch) left in board.pointers after a lost up event: tapping the tray recovers cleanly without clicking through.
 const underOrigin2=placePieceUnder(board,under,c0.point);
 const stale=emptyTablePoint(board,9);
 down(board,[stale],[stale]);
 assert.equal(board.drag,null,'setup: stale touch is a non-drag lockedTouch');
 assert.equal(board.pointers.size,1,'setup: stale pointer lingers in board.pointers');
 // No up for id=9! Next touch lands in tray with points=[p] (different id) and then reused id=9.
 down(board,[c0.point],[c0.point]);up(board,[],[c0.point]);
 assert.deepEqual(events,[],'stale pointer does not cause tray tap to pierce to board piece');
 assert.deepEqual({dx:under.dx,dy:under.dy},underOrigin2);
 down(board,[stale],[stale]);
 const reused={...c0.point,id:9};
 down(board,[reused],[reused]);up(board,[],[reused]);
 assert.deepEqual(events,[],'reused stale pointer id in tray never pierces underneath');

 // 3. Active non-grip board touch (lockedTouch) + second finger inside the tray: tray swallows finger 2 without pinch or piercing.
 const boardTouch=emptyTablePoint(board,11),camBefore={...board.camera};
 down(board,[boardTouch],[boardTouch]);
 const trayFinger={...c0.point,id:12};
 down(board,[boardTouch,trayFinger],[trayFinger]);
 move(board,[boardTouch,{...trayFinger,x:trayFinger.x+30}],[{...trayFinger,x:trayFinger.x+30}]);
 assert.deepEqual(board.camera,camBefore,'second finger inside tray never starts a pinch or pans');
 assert.deepEqual(events,[],'second finger inside tray never claims piece underneath');
 up(board,[boardTouch],[trayFinger]);
 // Moving finger 1 after lifting swallowed finger 2 keeps lockedTouch (still does not pan on locked table).
 move(board,[{...boardTouch,x:boardTouch.x+35}],[{...boardTouch,x:boardTouch.x+35}]);
 assert.deepEqual(board.camera,camBefore,'lifting swallowed tray finger does not break lockedTouch into pan');
 up(board,[],[boardTouch]);

 // 4. Stale trayTouch (lost up on tray) recovers cleanly on the next tray tap.
 down(board,[c0.point],[c0.point]);
 const nextTap={...c1.point,id:15};
 down(board,[nextTap],[nextTap]);up(board,[],[nextTap]);
 assert.equal(board.focusedPiece,c1.group.pieces[0],'stale trayTouch recovers so the next tray tap selects cell 1');
 assert.deepEqual(events,[],'stale trayTouch recovery never leaks to the board');

 board.destroy();
});

test('locked view groupNear never reaches underneath an open tray, and compact bottom-edge tray taps stay inside the tray',async()=>{
 const p=platform(),state=createFittedPuzzle('test',8,6,123),board=new PuzzleBoard(p,state,()=>{}),events=[];
 board.setRect({x:0,y:77,w:1024,h:691});await board.setImage('test.png');board.networkReady=true;
 board.trayBottomInset=6;board.trayHidesLoose=false;board.viewLocked=true;
 board.network={canAcquire:()=>true,acquire:async id=>(events.push(['claim',id]),true),move(){},drop:async(id)=>events.push(['drop',id]),release(){}};
 board.trayOpen=true;board.draw(p.ctx);
 const v=board.trayLayout();assert.equal(v.compact,true,'tablet landscape uses compact 2-row tray');

 // Park EVERY loose piece far away except one whose top edge sits ~8 px INSIDE the opaque pieces card (hidden behind it, within 18 px probe).
 for(const g of state.groups)if(!g.locked){g.dx=-5000;g.dy=-5000;}
 const hidden=state.groups.find(g=>!g.locked),{w:pw,h:ph}=unit(board),pad=Math.min(pw,ph)*.27;
 const halfScreenH=(ph/2+pad)*board.camera.z,probeX=v.r.x+v.r.w/2,cardTop=v.r.y+v.top;
 placePieceUnder(board,hidden,{id:1,x:probeX,y:cardTop+halfScreenH+8});
 const justAboveCard={id:1,x:probeX,y:cardTop-4};
 assert.equal(board.groupAt(justAboveCard),null,'piece is hidden behind the opaque card, not above it');
 assert.equal(board.groupAt({id:1,x:probeX,y:cardTop+12})?.id,hidden.id,'setup: piece sits within groupNear 18 px reach behind the pieces card');
 down(board,[justAboveCard],[justAboveCard]);up(board,[],[justAboveCard]);
 assert.deepEqual(events,[],'groupNear on locked table never grabs a hidden piece behind the opaque pieces card');

 // Meanwhile, a piece clearly visible inside the transparent center header gap CAN be grabbed directly,
 // while tapping the opaque floating pager capsule (even its 1/N center) never pierces through to a piece behind it.
 const gapX=v.r.x+(v.mode.x+v.mode.w+v.swipe.x)/2,gapY=v.r.y+v.top/2;
 placePieceUnder(board,hidden,{id:4,x:gapX,y:gapY});
 down(board,[{id:4,x:gapX,y:gapY}],[{id:4,x:gapX,y:gapY}]);
 assert.deepEqual(events[0],['claim',hidden.id],'tapping a visible piece through the transparent header gap grabs it');
 up(board,[],[{id:4,x:gapX,y:gapY}]);await turn();
 events.length=0;
 const pagerMid={id:5,x:v.r.x+(v.prev.x+v.prev.w+v.next.x)/2,y:v.r.y+v.pager.y+v.pager.h/2};
 placePieceUnder(board,hidden,pagerMid);
 down(board,[pagerMid],[pagerMid]);up(board,[],[pagerMid]);
 assert.deepEqual(events,[],'tapping the opaque floating pager capsule never pierces through to pieces underneath');

 // Tapping near the bottom edge of compact row 1 selects the bottom-row tray piece and never leaks underneath.
 const bottomIndex=v.columns+2,bottomGroup=v.groups[bottomIndex];
 const bottomEdge={id:2,x:v.r.x+8+(2+.5)*v.cellW,y:v.r.y+v.r.h-1};
 placePieceUnder(board,hidden,bottomEdge);
 down(board,[bottomEdge],[bottomEdge]);up(board,[],[bottomEdge]);
 assert.deepEqual(events,[],'compact bottom-edge tray tap never claims underlying board piece');
 assert.equal(board.focusedPiece,bottomGroup.pieces[0],'bottom-edge tap selects the bottom-row tray piece');

 // Tray wins input priority over a rotate button whose hit circle reaches inside the tray.
 board.rotateRect={x:bottomEdge.x,y:bottomEdge.y,r:22};
 const rotateTap={id:3,x:bottomEdge.x,y:bottomEdge.y};
 down(board,[rotateTap],[rotateTap]);
 assert.equal(board.rotateTouch,null,'tray captures tap before a covered rotate button');
 up(board,[],[rotateTap]);
 board.destroy();
});
