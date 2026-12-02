import {createFittedPuzzle,MAX_FITTED_PIECES,shuffleLoose,type PuzzleState} from './puzzle-engine';
import {gridForDimensions} from './piece-policy';
import {applySoloDrop} from './solo-play';
import type {RoomPhoto,RoomSnapshot} from './room-engine';
import type {RoomClientDependencies,RoomTicket} from './room-client';

export const LOCAL_TEST_PIECES=1000;

const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const object=(v:any):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const clone=<T>(v:T):T=>JSON.parse(JSON.stringify(v));

export type LocalTestPhoto=RoomPhoto&{width?:number;height?:number};
export type LocalTestRoomSnapshot=RoomSnapshot&{offline:true;localTest:true;requestedPieces:number};
export type LocalTestRoomInput={
 photo:LocalTestPhoto;
 pieces?:number;
 playerName?:string;
 title?:string;
};

type MemoryRoom={
 id:string;
 token:string;
 playerId:string;
 playerName:string;
 title:string;
 photo:LocalTestPhoto;
 pieces:number;
 puzzle:PuzzleState;
 revision:number;
 startedAt:number|null;
 completedAt:number|null;
 createdAt:number;
};

/** Picks a square-piece grid near `count` (up to MAX_FITTED_PIECES) matching the picture ratio.
 * Unlike normal rooms, falls back without the 30px clarity floor so smaller pictures can still be benchmarked. */
export function localTestGrid(width?:number,height?:number,count=LOCAL_TEST_PIECES):{cols:number;rows:number;count:number}{
 const targetCount=Math.max(12,Math.min(MAX_FITTED_PIECES,Math.round(count)||LOCAL_TEST_PIECES));
 if(Number.isFinite(width)&&Number.isFinite(height)&&width!>0&&height!>0){
  const standard=gridForDimensions(width!,height!,targetCount);
  if(standard)return {cols:standard.cols,rows:standard.rows,count:standard.count};
  const ratio=width!/height!;
  const span=Math.ceil(Math.sqrt(targetCount*Math.max(ratio,1/ratio)))*2+4;
  let best:{cols:number;rows:number;score:number}|null=null;
  for(let rows=2;rows<=span;rows++){
   for(let cols=2;cols<=span;cols++){
    const total=cols*rows;
    if(total<12||total>MAX_FITTED_PIECES||Math.abs(total-targetCount)>targetCount*0.15)continue;
    const gridRatio=cols/rows,retained=ratio>gridRatio?gridRatio/ratio:ratio/gridRatio;
    const score=Math.abs(total-targetCount)/targetCount+(1-retained)*2.6;
    if(!best||score<best.score-1e-9)best={cols,rows,score};
   }
  }
  if(best)return {cols:best.cols,rows:best.rows,count:best.cols*best.rows};
 }
 return {cols:40,rows:25,count:1000};
}

function buildPuzzle(imageId:string,grid:{cols:number;rows:number},seed:number):PuzzleState{
 try{return createFittedPuzzle(imageId,grid.cols,grid.rows,seed);}
 catch{return createFittedPuzzle(imageId,40,25,seed);}
}

/** Pure in-memory room server for admin-only local 1000-piece clarity and smoothness tests.
 * Never writes to localStorage or calls the network; leaving clears all memory. */
export function createLocalTestRoomServer({now,randomId}:{now:()=>number;randomId:()=>string}){
 const freshHex=()=>{
  const raw=String(randomId()||'').replace(/-/g,'').toLowerCase();
  if(hex(raw))return raw;
  let out='';for(let i=0;i<32;i++)out+=Math.floor(Math.random()*16).toString(16);
  return out;
 };
 let current:MemoryRoom|null=null;

 const elapsed=(room:MemoryRoom,time:number)=>room.startedAt===null?0:Math.max(0,(room.completedAt??time)-room.startedAt);
 function snapshot(room:MemoryRoom):LocalTestRoomSnapshot{
  const time=now();
  return clone({
   id:room.id,
   puzzle:{...room.puzzle,elapsed:Math.floor(elapsed(room,time)/1000)},
   revision:room.revision,
   serverTime:time,
   expiresAt:time+24*60*60*1000,
   members:[{id:room.playerId,name:room.playerName,color:'#99caf4',lastSeen:time}],
   leases:{},
   visibility:'solo',
   startedAt:room.startedAt,
   completedAt:room.completedAt,
   title:room.title,
   acceptingNew:false,
   photo:room.photo,
   requestedPieces:room.pieces,
   offline:true,
   localTest:true,
  });
 }

 function applyDrop(room:MemoryRoom,op:any){
  if(!object(op)||!Number.isSafeInteger(op.groupId)||!Number.isFinite(op.dx)||!Number.isFinite(op.dy))return false;
  const result=applySoloDrop(room.puzzle,{groupId:op.groupId,dx:op.dx,dy:op.dy});
  if(!result.applied)return false;
  const time=now();room.puzzle=result.puzzle;if(room.startedAt===null)room.startedAt=time;room.revision++;
  if(result.completed&&room.completedAt===null)room.completedAt=time;
  return true;
 }

 function createRoom(input:LocalTestRoomInput):RoomTicket&{room:LocalTestRoomSnapshot}{
  const pieces=input.pieces??LOCAL_TEST_PIECES;
  const time=now(),grid=localTestGrid(input.photo.width,input.photo.height,pieces);
  const puzzle=buildPuzzle(input.photo.id,grid,time>>>0);
  const room:MemoryRoom={
   id:freshHex(),
   token:freshHex(),
   playerId:freshHex(),
   playerName:input.playerName||'我',
   title:input.title||('[1000片测试] '+input.photo.title),
   photo:{...input.photo},
   pieces,
   puzzle,
   revision:0,
   startedAt:null,
   completedAt:null,
   createdAt:time,
  };
  current=room;
  return {token:room.token,playerId:room.playerId,room:snapshot(room)};
 }

 const fetch:RoomClientDependencies['fetch']=async(url,init)=>{
  const path=String(url).split(/[?#]/,1)[0],match=path.match(/\/api\/rooms\/([a-f0-9]{32})$/);
  const room=match&&current&&current.id===match[1]?current:null;
  if(!room)throw new TypeError('local-test-room');
  const method=(init?.method??'GET').toUpperCase();let extra:Record<string,unknown>={};
  if(method==='POST'){
   let action:any;try{action=JSON.parse(String(init?.body));}catch{throw new TypeError('local-test-room');}
   if(!object(action))throw new TypeError('local-test-room');
   if(action.type==='batch'){
    const applied:string[]=[],skipped:{requestId:string;code:'CONFLICT'}[]=[];
    if(!Array.isArray(action.ops))throw new TypeError('local-test-room');
    for(const op of action.ops){
     if(hex(op?.requestId)&&applyDrop(room,op))applied.push(op.requestId);
     else skipped.push({requestId:op?.requestId,code:'CONFLICT'});
    }
    extra={soloBatch:{applied,skipped,stopped:null},mobileContributions:[]};
   }else if(action.type==='drop'){
    applyDrop(room,action);
   }else if(action.type==='shuffle'){
    const time=now();if(shuffleLoose(room.puzzle,time>>>0))room.revision++;
   }else if(!['heartbeat','leave','claim','move','release'].includes(action.type)){
    throw new TypeError('local-test-room');
   }
  }else if(method!=='GET'){
   throw new TypeError('local-test-room');
  }
  const data={...snapshot(room),...extra};
  return {ok:true,status:200,headers:{get:()=>null},json:async()=>clone(data)};
 };

 return {
  createRoom,
  fetch,
  isRoom:(roomId?:string)=>!!roomId&&current?.id===roomId,
  clear:()=>{current=null;},
 };
}
