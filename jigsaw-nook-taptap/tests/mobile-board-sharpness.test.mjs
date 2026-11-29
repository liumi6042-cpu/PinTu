import test from 'node:test';
import assert from 'node:assert/strict';
import {
 PuzzleBoard,
 ATLAS_MAX_SIDE,
 PLACED_LAYER_MAX_PIXELS,
 PLACED_LAYER_MAX_SIDE,
} from '../mobile/puzzle-board.ts';
import {createFittedPuzzle} from '../lib/puzzle-engine.ts';

function makeEnv(iw,ih,dpr=2){
 const draws=[],canvases=[];
 const makeCtx=(owner)=>{
  const stack=[];
  const state={
   globalAlpha:1,globalCompositeOperation:'source-over',shadowBlur:0,shadowColor:'rgba(0, 0, 0, 0)',
   filter:'none',imageSmoothingEnabled:true,imageSmoothingQuality:'low',
   fillStyle:'',strokeStyle:'',lineWidth:1,lineJoin:'miter',lineCap:'butt',
   textBaseline:'alphabetic',textAlign:'start',font:'12px sans-serif',
  };
  const ctx=new Proxy({
   ...state,
   canvas:owner,
   save(){stack.push(Object.fromEntries(Object.keys(state).map(k=>[k,ctx[k]])));},
   restore(){const prev=stack.pop();if(prev)Object.assign(ctx,prev);},
   getTransform:()=>({a:dpr,b:0,c:0,d:dpr,e:0,f:0}),
   setTransform(){},
   getLineDash:()=>[],
   setLineDash(){},
   isPointInPath:()=>true,
   measureText:t=>({width:String(t).length*8}),
   createLinearGradient:()=>({addColorStop(){}}),
   createRadialGradient:()=>({addColorStop(){}}),
   drawImage(source,...args){draws.push({owner,source,args,quality:ctx.imageSmoothingQuality,smoothing:ctx.imageSmoothingEnabled});},
  },{get:(target,key)=>key in target?target[key]:()=>{},set:(target,key,value)=>(target[key]=value,true)});
  return ctx;
 };
 const createCanvas=()=>{
  const canvas={width:1,height:1,getContext(){return ctx;}};
  const ctx=makeCtx(canvas);
  canvases.push(canvas);
  return canvas;
 };
 const main=createCanvas();
 main.width=Math.round(390*dpr);main.height=Math.round(700*dpr);
 const platform={
  config:{id:'taptap'},
  canvas:main,
  createCanvas,
  createImage:()=>({naturalWidth:iw,naturalHeight:ih,set src(_v){queueMicrotask(()=>this.onload());}}),
  onHide:()=>()=>{},
  onShow:()=>()=>{},
  frame:()=>1,
  cancelFrame(){},
 };
 return {platform,main,ctx:main.getContext('2d'),draws,canvases};
}

test('makeAtlas unlocks native-density scaling for portrait and 4K artwork while staying within 4096 texture bounds',async()=>{
 for(const [label,cols,rows,iw,ih,minScale]of [
  ['玻璃罐海港 108片 竖版',9,12,1824,2432,2.5],
  ['玻璃罐海港 300片 竖版',15,20,1824,2432,2.4],
  ['玻璃罐海港 500片 竖版',20,25,1824,2432,2.2],
  ['4K 竖版 108片',8,14,2160,3840,2.8],
  ['4K 横版 108片',14,8,3840,2160,2.2],
  ['2K 横版 108片',12,9,2560,1920,1.9],
 ]){
  const env=makeEnv(iw,ih,2),board=new PuzzleBoard(env.platform,createFittedPuzzle('test',cols,rows,42),()=>{});
  try{
   await board.setImage('hd.webp');
   assert.ok(board.tile.scale>=minScale,`${label}: expected scale >= ${minScale}, got ${board.tile.scale}`);
   assert.ok(board.atlas.width<=ATLAS_MAX_SIDE&&board.atlas.height<=ATLAS_MAX_SIDE,`${label}: atlas ${board.atlas.width}x${board.atlas.height} exceeds ${ATLAS_MAX_SIDE}`);
  }finally{board.destroy();}
 }

 // Small 800x600 artwork stays at 1.5x without wasteful upscaling.
 const smallEnv=makeEnv(800,600,2),smallBoard=new PuzzleBoard(smallEnv.platform,createFittedPuzzle('small',12,9,42),()=>{});
 try{
  await smallBoard.setImage('small.webp');
  assert.equal(smallBoard.tile.scale,1.5);
 }finally{smallBoard.destroy();}
});

test('placedLayer renders assembled pieces at native 1:1 resolution up to 2K+ and stays within memory bounds on 4K',async()=>{
 // Portrait 1824x2432 (玻璃罐海港): placedLayer should be exact 1824x2432 instead of 675x900.
 {
  const env=makeEnv(1824,2432,2),state=createFittedPuzzle('harbor',9,12,11);
  state.groups[0].locked=true;state.groups[0].dx=0;state.groups[0].dy=0;
  const board=new PuzzleBoard(env.platform,state,()=>{});
  try{
   board.setRect({x:0,y:0,w:390,h:700});
   await board.setImage('harbor.webp');
   board.draw(env.ctx);
   assert.equal(board.placedSurface.canvas.width,1824);
   assert.equal(board.placedSurface.canvas.height,2432);
  }finally{board.destroy();}
 }

 // 2K 2560x1920 landscape: exact 1:1 native placedLayer.
 {
  const env=makeEnv(2560,1920,2),state=createFittedPuzzle('land2k',12,9,11);
  state.groups[0].locked=true;state.groups[0].dx=0;state.groups[0].dy=0;
  const board=new PuzzleBoard(env.platform,state,()=>{});
  try{
   board.setRect({x:0,y:0,w:390,h:700});
   await board.setImage('land2k.webp');
   board.draw(env.ctx);
   assert.equal(board.placedSurface.canvas.width,2560);
   assert.equal(board.placedSurface.canvas.height,1920);
  }finally{board.destroy();}
 }

 // 4K 2160x3840 portrait: capped cleanly within PLACED_LAYER_MAX_SIDE and PLACED_LAYER_MAX_PIXELS.
 {
  const env=makeEnv(2160,3840,2),state=createFittedPuzzle('port4k',8,14,11);
  state.groups[0].locked=true;state.groups[0].dx=0;state.groups[0].dy=0;
  const board=new PuzzleBoard(env.platform,state,()=>{});
  try{
   board.setRect({x:0,y:0,w:390,h:700});
   await board.setImage('port4k.webp');
   board.draw(env.ctx);
   const {width,height}=board.placedSurface.canvas;
   assert.ok(width<=PLACED_LAYER_MAX_SIDE&&height<=PLACED_LAYER_MAX_SIDE,`4K placedLayer side ${width}x${height} within ${PLACED_LAYER_MAX_SIDE}`);
   assert.ok(width*height<=PLACED_LAYER_MAX_PIXELS+4096,`4K placedLayer pixels ${width*height} bounded`);
   assert.ok(height>=2500,`4K portrait placedLayer height ${height} stays high-res`);
  }finally{board.destroy();}
 }
});

test('zoomed-in loose pieces overpaint from full-resolution picture on settled frames, pause during pan/pinch, and cap huge drags',async()=>{
 const env=makeEnv(1824,2432,2),state=createFittedPuzzle('harbor',9,12,77);
 // Keep one loose piece right at board center so it is guaranteed visible when zoomed in.
 const target=state.groups[0];
 target.dx=0;target.dy=0;
 for(let i=1;i<state.groups.length;i++){state.groups[i].dx=-5000;state.groups[i].dy=-5000;}
 const board=new PuzzleBoard(env.platform,state,()=>{});
 try{
  board.setRect({x:0,y:0,w:390,h:700});
  await board.setImage('harbor.webp');
  const cx=board.board.x+board.board.width/18,cy=board.board.y+board.board.height/24;

  // 1. Zoomed out (z=0.5, dpr=2 => backing scale 1.0 <= atlas scale ~2.64): atlas only, no live picture overpaint.
  board.camera={x:195-cx*.5,y:350-cy*.5,z:.5};
  env.draws.length=0;
  board.draw(env.ctx);
  assert.equal(env.draws.filter(d=>d.owner===env.main&&d.source===board.atlas).length,1);
  assert.equal(env.draws.filter(d=>d.owner===env.main&&d.source===board.picture).length,0);
  assert.equal(env.ctx.imageSmoothingQuality,'low','caller smoothing quality is restored after draw');

  // 2. Zoomed in (z=2.0, dpr=2 => backing scale 4.0 > atlas scale * 1.1): blits atlas shadow + crisp picture body.
  board.camera={x:195-cx*2,y:350-cy*2,z:2};
  env.draws.length=0;
  board.draw(env.ctx);
  const atlasDraws=env.draws.filter(d=>d.owner===env.main&&d.source===board.atlas);
  const crispDraws=env.draws.filter(d=>d.owner===env.main&&d.source===board.picture);
  assert.equal(atlasDraws.length,1,'keeps pre-baked contact shadow from atlas');
  assert.equal(crispDraws.length,1,'overpaints crisp native picture inside piece path');
  assert.equal(crispDraws[0].quality,'high','crisp overpaint uses high smoothing quality');
  assert.equal(env.ctx.imageSmoothingQuality,'low','caller smoothing quality stays untouched');

  // 3. During active pan gesture: crisp overpaint is paused to keep 60fps gesture caching fast.
  board.pan={pointer:1,x:100,y:100,cx:board.camera.x,cy:board.camera.y};
  env.draws.length=0;
  board.draw(env.ctx);
  assert.equal(env.draws.filter(d=>d.source===board.picture).length,0,'active pan uses atlas only');
  board.pan=null;board.releaseGestureSurface();

  // 4. Huge dragged group (> 24 pieces): live moving draw uses atlas to keep drag at 60fps.
  const huge={id:999,pieces:Array.from({length:30},(_,i)=>i),dx:0,dy:0,locked:false};
  board.state.groups=[huge];
  board.drag={id:huge.id,pointer:1,x:0,y:0,dx:0,dy:0,serial:1,sx:100,sy:100,live:true,at:0,lastInputAt:0};
  env.draws.length=0;
  board.draw(env.ctx);
  assert.equal(env.draws.filter(d=>d.owner===env.main&&d.source===board.picture).length,0,'huge live dragged group (>24 pieces) stays on atlas');
 }finally{board.destroy();}
});

test('fade story variant keeps faded loose pieces grey even when zoomed in',async()=>{
 const env=makeEnv(1824,2432,2),state=createFittedPuzzle('fade-story',6,8,99);
 const target=state.groups[0];
 target.dx=0;target.dy=0;
 for(let i=1;i<state.groups.length;i++){state.groups[i].dx=-5000;state.groups[i].dy=-5000;}
 const board=new PuzzleBoard(env.platform,state,()=>{});
 try{
  board.setRect({x:0,y:0,w:390,h:700});
  await board.setImage('harbor.webp');
  board.grayAtlas=env.platform.createCanvas();
  board.variant={kind:'fade'};
  const cx=board.board.x+board.board.width/12,cy=board.board.y+board.board.height/16;
  board.camera={x:195-cx*2.5,y:350-cy*2.5,z:2.5};
  env.draws.length=0;
  board.draw(env.ctx);
  assert.equal(env.draws.filter(d=>d.owner===env.main&&d.source===board.grayAtlas).length,1,'faded piece draws from grayAtlas');
  assert.equal(env.draws.filter(d=>d.owner===env.main&&d.source===board.picture).length,0,'faded piece is not overwritten by crisp color picture');
 }finally{board.destroy();}
});
