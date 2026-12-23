const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{stripTypeScriptTypes}=require('node:module');
const source=process.argv[2]||'supabase/functions/shifts-feed/index.ts';
const code=stripTypeScriptTypes(fs.readFileSync(source,'utf8')).replace(/^import .*?;\s*$/m,'');
const sources=Array.from({length:6},(_,windowIndex)=>({teamId:'crane',team:'Crane',windowIndex}));
async function run(step,{cap=false,fail=false,denied=false}={}){
 let handler;const calls=[],steps=[];let now=Date.parse('2026-12-23T00:00:00Z');
 class Clock extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
 const prior=Array.from({length:step},(_,i)=>({from:new Date(now-7*864e5+i*7*864e5).toISOString(),to:new Date(now+(i*7+1)*864e5).toISOString(),groups:[{id:'g'}],members:[{id:'u',name:'Agent'}],shifts:[{id:'shared',userId:'u',start:'2026-12-22T23:00:00Z',end:'2026-12-23T08:00:00Z'}],timeOff:[],reasons:[],requests:i===0?[{id:'req'}]:[],swaps:[],offers:[]}));
 const sb={rpc:async(n,a)=>n==='wft_feed_secret_ok'?{data:!denied}:n==='wft_feed_claim'?{data:{run_id:'r',step,sources,parts:prior,started_at:'2026-12-23T00:00:00Z'}}:n==='wft_feed_step'?(steps.push(a),{data:a.final_payload?'saved':'continued'}):Promise.reject(Error(n)),from:t=>t==='wft_flow_events'?{insert:async()=>({error:null})}:{select:()=>({eq:()=>({maybeSingle:async()=>({data:{value:{url:'https://reader.invalid'}}})})})}};
 const ctx={Request,Response,Blob,CompressionStream,DecompressionStream,Uint8Array,AbortController,Date:Clock,Set,Map,JSON,String,Math,btoa,atob,console,createClient:()=>sb,Deno:{env:{get:()=>''},serve:f=>handler=f},setTimeout:(f,ms)=>{if(ms<10000){now+=ms;queueMicrotask(f);}return 0;},clearTimeout:()=>{},fetch:async(u,o)=>{const b=JSON.parse(o.body);calls.push(b);if(fail)return new Response('{}',{status:504});return new Response(JSON.stringify(b.action==='readteam'?{groups:[{id:'g'}],members:[{id:'u',name:'Agent'}],shifts:cap?Array.from({length:5000},(_,i)=>({id:String(i)})):[{id:'shared',userId:'u',start:'2026-12-22T23:00:00Z',end:'2026-12-23T08:00:00Z'}],timeOff:[],reasons:[]}:b.action==='readrequests'?{requests:[{id:'req'}]}:{swaps:[],offers:[]}));}};
 vm.createContext(ctx);vm.runInContext(code,ctx);const res=await handler(new Request('https://edge.invalid',{method:'POST',headers:{'x-feed-secret':'test'},body:JSON.stringify({account:'CRN'})}));return {status:res.status,body:await res.json(),calls,steps};
}
(async()=>{
 const a=await run(0),reads=a.calls.filter(c=>c.action==='readteam');assert.equal(reads.length,7,'one weekly checkpoint uses seven bounded reads');assert(reads.every(c=>Date.parse(c.winTo)-Date.parse(c.winFrom)<=2*864e5));assert(reads.every(c=>c.names===false));assert.equal(a.body.status,'continued');assert(!a.steps.some(s=>s.final_payload),'partial checkpoint cannot replace live feed');
 const b=await run(5);assert.equal(b.body.status,'saved');assert.equal(b.steps[0].final_payload.shifts.length,1,'overlap and checkpoint duplicates deduplicated');assert.equal(b.steps[0].final_payload.sources.length,1,'one actual team remains one team');assert.equal(b.steps[0].final_payload.requests.length,1,'first checkpoint requests retained');assert.equal(b.calls.length,7,'later checkpoints do not reread requests/swaps');
 const c=await run(0,{cap:true});assert(c.steps.some(s=>s.failure));assert(!c.steps.some(s=>s.final_payload||s.part),'capped response must not save');
 const d=await run(0,{fail:true});assert(d.steps.some(s=>s.failure));assert(!d.steps.some(s=>s.final_payload||s.part));
 const e=await run(0,{denied:true});assert.equal(e.status,403);assert.equal(e.calls.length,0);
 console.log('PASS bounded weekly checkpoints, overlap, resume, atomic completion, deduplication, request preservation, cap/error refusal and authentication');
})().catch(e=>{console.error(e);process.exit(1)});
