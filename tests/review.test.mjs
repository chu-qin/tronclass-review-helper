import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { lessons, day, displayLessonTitle, locate, parseLocal, safeFile, syncTarget, cameras } from "../review-model.js";
import {pageTask} from "../page-task.js";
const t=Date.UTC(2024,0,1,1);
function row(i,from,to,classes=["A"]){return {activityId:String(i),courseId:"42",classes,start:t+from*60000,end:t+to*60000};}
function ids(rows,overrides){return lessons(rows,overrides).map(g=>g.map(r=>r.activityId));}
test("按东八区日期、课程、班级和含端点的间隔配对",()=>{
  const a=row(1,0,45);for(const gap of [4,5,6])assert.deepEqual(ids([row(2,45+gap,95),a,a]),[["1","2"]]);
  for(const b of [row(2,48,95),row(2,52,95),row(2,50,95,["B"]),{...row(2,50,95),courseId:"99"}]) assert.deepEqual(ids([a,b]),[["1"],["2"]]);
  assert.equal(day("2024-01-01T16:01:00Z"),"2024-01-02");
  assert.equal(day("2024-01-02 00:01:00"),"2024-01-02");
  assert.equal(ids([row(1,840,898),row(2,903,930)]).length,2);
});
test("三课时、重叠、缺时间均保留为单节；手工拆分与配对可恢复",()=>{
  const rows=[row(1,0,45),row(2,50,95),row(3,100,140)];
  assert.deepEqual(ids(rows),[["1"],["2"],["3"]]);
  assert.deepEqual(ids(rows,{"1":"2","2":"1"}),[["1","2"],["3"]]);
  assert.deepEqual(ids(rows.slice(0,2),{"1":null,"2":null}),[["1"],["2"]]);
  assert.equal(ids([rows[0],rows[1],row(3,51,99)]).length,3);
  assert.equal(ids([rows[0],{...rows[1],end:null}]).length,2);
});
test("实际课时边界、超长拖动、偏移和上下限",()=>{
  assert.deepEqual(locate(95,[45,50]),{index:1,time:50});assert.deepEqual(locate(45,[45,50]),{index:1,time:0});
  assert.deepEqual(locate(900,[null,50]),{index:0,time:900});
  assert.equal(syncTarget(1,-2,20),0);assert.equal(syncTarget(19,2,20),20);
});
test("离线清单只接受本目录的 MP4，保留机位及偏移",()=>{
  const parts=[{title:"第一课时",files:{INSTRUCTOR:"教师 (1).mp4"},offset:0.5,silent:[]}];
  assert.equal(parseLocal({format:"tronclass-review/1",parts})[0].offset,.5);
  for(const bad of ["../a.mp4","C:\\a.mp4","https://example.org/a.mp4","x.m3u8","file.mp4?token=t"])assert.equal(safeFile(bad),false);
  assert.throws(()=>parseLocal({format:"tronclass-review/1",parts:[{files:{OTHER:"x.mp4"}}]}));
});
test("播放复用活动授权，丢弃异常地址和无关机位",async()=>{
  const a={id:12,course_id:42,type:"lesson",published:true,is_started:true,is_closed:false,data:{allow_download:true,download_setting:"ALLOWALL"},
    video_suite:{videos:[{camera_type:"ENCODER",file_url:"https://files.example/s.mp4",mute:true},{camera_type:"INSTRUCTOR",file_url:"https://files.example/t.mp4"},
      {camera_type:"STUDENTS",file_url:"https://files.example/u.mp4"}]}};
  const run=()=>vm.runInNewContext("("+pageTask.toString()+")(request)",{
    request:{action:"playback",kind:"lesson",activityId:"12"},location:{href:"https://course.example/course/42/content"},document:{},URL,URLSearchParams,
    fetch:async()=>Response.json(a),AbortController,setTimeout,clearTimeout});
  const r=await run();assert.deepEqual(Array.from(r.tracks,t=>t.camera),cameras);assert.equal(r.tracks[0].silent,true);
  a.video_suite.videos[0].file_url="https://files.example/s.m3u8";assert.equal((await run()).tracks.length,1);
  a.data.allow_download=false;assert.equal((await run()).ok,false);
});

// Drive the production event handlers with deterministic media clocks and a simulated Chrome service worker.
async function player(resolver) {
  class Element {
    constructor(tag){this.tag=tag;this.children=[];this.events={};this.style={};this.dataset={};this.value="";this.paused=true;this.readyState=4;this.currentTime=0;this.duration=600;}
    getAnimations(){return [];} getBoundingClientRect(){return {width:0,height:0,x:0,y:0};}
    setAttribute(k,v){this[k]=v;} removeAttribute(k){delete this[k];}
    replaceChildren(...e){this.children=e;}append(...e){this.children.push(...e);}
    querySelectorAll(tag){return this.children.filter(c=>c.tag===tag);}
    addEventListener(name,fn){(this.events[name]??=[]).push(fn);}
    fire(name){for(const fn of this.events[name]||[])fn();}
    play(){this.paused=false;this.fire("playing");return Promise.resolve();}
    pause(){this.paused=true;this.fire("pause");}load(){}
  }
  const html=readFileSync(new URL("../review.html",import.meta.url),"utf8");
  const nodes=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],Object.assign(new Element(m[1]),{id:m[1]})]));
  nodes.rate.value="1";nodes.layout.value="pair";nodes.auto.checked=true;
  const storage={},calls=[],timers=[];
  const fixture=[row(1,0,45),row(2,50,95),row(3,180,225)].map(p=>({...p,title:p.activityId,supported:true}));
  const source=readFileSync(new URL("../review.js",import.meta.url),"utf8").replace(/^import .*?;\s*/,"");
  const api={pageUrl:"https://course.example/course/42/content",courseId:"42",rows:fixture};
  const chrome={runtime:{async sendMessage(m){calls.push(m);const custom=resolver?.(m); if(custom) return await custom;return m.type==="CATALOG"?{ok:true,...api}:{ok:true,tracks:cameras.map(c=>({camera:c,url:"https://media.example/"+m.activityId+c+".mp4",silent:c==="ENCODER"}))};}},
    storage:{local:{get:async()=>storage,set:async v=>Object.assign(storage,v),remove:async k=>delete storage[k]}}};
  const model=await import("../review-model.js");
  const window=new Element("window");
  vm.runInNewContext(source,{...model,window,document:{querySelectorAll:selector=>selector==="[id]" ? Object.values(nodes) : [],addEventListener(){},createElement:t=>new Element(t)},
    chrome,clearTimeout,setTimeout,ResizeObserver:class {observe(){}},matchMedia:()=>({matches:false,addEventListener(){}}),confirm:()=>true,location:{hash:"#1"},URL,setInterval:fn=>timers.push(fn),AbortController,structuredClone,console});
  const flush=()=>new Promise(resolve=>setImmediate(resolve));await flush();
  const media=()=>nodes.screen.children;
  return {nodes,calls,storage,timers,media,flush,chrome,window};
}
test("实际播放器事件绑定：单音轨、换画面不换源、十分钟仿真、跨课时拖动与连播",async()=>{
  const {nodes,calls,timers,media,flush}=await player();
  const [clock,secondary]=media();clock.fire("loadedmetadata");
  assert.equal(clock.muted,false);assert.equal(secondary.muted,true);await clock.play();
  assert.equal(clock.className,"secondary");nodes.swap.onclick();assert.equal(clock.className,"primary");assert.equal(media()[0],clock);
  const deltas=[];for(let i=0;i<3000;i++){
    clock.currentTime+=.2;secondary.currentTime+=.20018;timers[0]();deltas.push(Math.abs(clock.currentTime-secondary.currentTime));
  }
  assert.ok(deltas.sort((a,b)=>a-b)[Math.floor(.95*deltas.length)]<=.25);
  clock.pause();assert.equal(secondary.paused,true);clock.fire("ended");await flush();
  assert.equal(calls.at(-1).activityId,"2");media()[0].fire("loadedmetadata");
  nodes.seek.value="120";nodes.seek.onchange();await flush();assert.equal(calls.at(-1).activityId,"1");
  media()[0].fire("loadedmetadata");assert.equal(media()[0].currentTime,120);
  nodes.next.onclick();await flush();assert.equal(calls.at(-1).activityId,"3");
  assert.equal(clock.src,undefined);
});

test("快速切课丢弃迟到的机位；失效地址只重新获取一次并恢复位置",async()=>{
  let release;
  const slow=new Promise(resolve=>release=resolve);
  const {nodes,calls,media,flush}=await player(m=>m.type==="PLAYBACK" && m.activityId==="1" ? slow : null);
  nodes.next.onclick();await flush();assert.match(media()[0].src,/3INSTRUCTOR/);
  release({ok:true,tracks:[{camera:"ENCODER",url:"https://media.example/stale.mp4"}]});await flush();
  assert.match(media()[0].src,/3INSTRUCTOR/);
  let v=media()[0];v.currentTime=84;v.error={code:2};v.fire("error");await flush();
  v=media()[0];v.fire("loadedmetadata");assert.equal(v.currentTime,84);v.error={code:2};v.fire("error");await flush();
  assert.equal(calls.filter(m=>m.activityId==="3").length,2);assert.match(nodes.status.textContent,/原页/);
});
test("离线准备等待 Chrome 最终文件名，清单剔除签名地址与绝对路径",async()=>{
  let id=0, saved;
  const {nodes,chrome,flush,window}=await player(m=>m.type==="BATCH_FILE"?{ok:true,id:++id}:null);
  const listeners=new Set();
  chrome.downloads={onChanged:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)},
    search:async({id})=>[{state:"complete",filename:"C:\\example\\课时"+id+" (1).mp4"}]};
  nodes.camera.value="both";await nodes.prepare.onclick();await flush();
  assert.equal(id,4);assert.equal(listeners.size,0);
  // The save button owns a snapshot of the completed files, independent of later catalog changes.
  const saveButton=nodes.exportStatus.children.at(-1);
  assert.equal(saveButton.textContent,"保存复习清单");
  window.showSaveFilePicker=async()=>({createWritable:async()=>({write:async s=>{saved=s;},close:async()=>{}})});
  await saveButton.onclick();const parts=parseLocal(JSON.parse(saved));
  assert.deepEqual(parts.map(p=>p.files.INSTRUCTOR),["课时2 (1).mp4","课时4 (1).mp4"]);
  assert.doesNotMatch(saved,/https?:|C:|pageUrl|token/i);
});
test("单机位及副画面卡顿时主时钟可继续；课程本地进度可清除",async()=>{
  const {nodes,media,storage,flush}=await player(m=>m.type==="PLAYBACK"&&m.activityId==="3"?{ok:true,tracks:[{camera:"ENCODER",url:"https://media.example/single.mp4",silent:false}]}:null);
  let [main,sub]=media();main.fire("loadedmetadata");await main.play();sub.fire("waiting");
  assert.match(nodes.sync.textContent,/缓冲/);assert.equal(main.paused,false);
  main.currentTime=16;main.pause();assert.ok(JSON.stringify(storage).includes('"time":16'));
  nodes.next.onclick();await flush();assert.equal(media().length,1);assert.equal(nodes.swap.disabled,true);
  await nodes.forget.onclick();await flush();assert.equal(Object.keys(storage).some(k=>k.endsWith(":progress")),false);
});


test("切换发声机位反转偏移并从该机位当前位置继续",async()=>{
  const both=m=>m.type==="PLAYBACK" ? {ok:true,tracks:cameras.map(camera=>({camera,url:"https://media.example/"+camera+".mp4",silent:false}))} : null;
  const {nodes,media,flush}=await player(both);
  const [slides,teacher]=media();slides.fire("loadedmetadata");await slides.play();
  nodes.offset.value="0.5";nodes.offset.onchange();slides.currentTime=8;teacher.currentTime=8.5;
  nodes.sound.value="INSTRUCTOR";nodes.sound.onchange();await flush();
  const [clock,other]=media();clock.fire("loadedmetadata");
  assert.equal(clock.title,"教师");assert.equal(clock.currentTime,8.5);
  assert.equal(Number(nodes.offset.value),-.5);assert.equal(clock.muted,false);assert.equal(other.muted,true);
  assert.equal(clock.paused,false);assert.equal(other.className,"primary");
});

test("目录折叠重复课表前缀，并保留独立课题与旧清单名称",()=>{
  const first={...row(1,0,45),title:"示例课程 A101 2025-10-06 09:00:00-09:45:00"};
  const second={...row(2,50,95),title:"示例课程 A101 2025-10-06 09:50:00-10:35:00"};
  assert.equal(displayLessonTitle([first,second],[first,second],"示例课程 - 畅课"),"09:00–10:35");
  assert.equal(displayLessonTitle([{...first,title:"补码的符号扩展"}],[first,second]),"补码的符号扩展");
  assert.equal(displayLessonTitle([{title:"旧清单"}],[]),"旧清单");
});
