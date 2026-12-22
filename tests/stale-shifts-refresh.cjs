// A cached Shifts snapshot must not erase a schedule verified after that read.
const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const html=fs.readFileSync(process.argv[2]||(fs.existsSync('deploy/index.html')?'deploy/index.html':'index.html'),'utf8');
const core=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const ui=html.slice(html.indexOf('async function dbShiftsCheck('),html.indexOf('\nasync function dbLoadAudit('));
function fixture(readAt,extra={}){
 const c={console,Date,Intl,setTimeout:()=>0,clearTimeout};c.window=c;vm.createContext(c);vm.runInContext(core,c);c.W=c.WF;
 const W=c.W,aId='verified-manila',day='2026-12-23';
 const J={from:'2026-12-20T00:00:00Z',to:'2027-01-04T00:00:00Z',freshFrom:'2026-12-20T00:00:00Z',complete:true,partial:false,members:[{id:aId,name:'Verified Manila',mail:'verified@example.invalid'}],groups:[{id:'g',name:'EU - MNL',active:true,userIds:[aId]}],shifts:[],timeOff:[],reasons:[],requests:[],swaps:[],offers:[],...extra};
 W.loadLiveTeam('CRN',J);
 W.applySavedDays([{person_id:aId,d:day,account_id:'CRN',start_min:0,end_min:540,off:false,shift_note:'00:00–09:00',breaks:[[120,135,'break',true,'Break','Br','yellow'],[240,300,'lunch',false,'Lunch','Lu','blue'],[420,435,'break',true,'Break','Br','yellow']],updated_by:'Shifts',updated_at:'2026-12-22T14:43:48.237Z'}]);
 const writes=[];W.onCell((a,d)=>writes.push(W.dayRow(a,d)));
 Object.assign(c,{DB:{teams:{CRN:{feedAt:readAt,feedOk:true}},lastJ:{CRN:J}},CONN:{pilot:{}},B:{draft:{},brk:{}},TODAY:'2026-12-22',render:()=>{},dbSaveTeamCache:async()=>{}});
 vm.runInContext(ui,c);return {c,W,J,a:W.AGI[aId],day,writes};
}
(async()=>{
 const cases=[
 ['older snapshot preserves verified working day','2026-12-22T14:04:12.844Z',{},true],
 ['unknown snapshot time cannot erase verified working day',undefined,{},true],
 ['partial snapshot cannot erase verified working day','2026-12-22T15:00:00Z',{partial:true},true],
 ['explicitly incomplete snapshot cannot erase verified working day','2026-12-22T15:00:00Z',{complete:false},true],
 ['new complete snapshot can reflect a real deletion','2026-12-22T15:00:00Z',{},false]
 ];
 let failures=0;
 for(const [name,at,extra,working]of cases){try{const f=fixture(at,extra);assert.equal(f.W.sched(f.a,f.day).working,true,'saved schedule is initially present');await f.c.dbShiftsCheck('CRN',f.J,true);assert.equal(f.W.sched(f.a,f.day).working,working,name);if(working)assert.equal(f.writes.filter(r=>r.d===f.day&&r.off).length,0,'must not persist a false Off');else assert.equal(f.W.scheduleKnown(f.a,f.day),false,'no returned shift is not a confirmed rest day');console.log('PASS',name);}catch(e){failures++;console.error('FAIL',name,e.message);}}
 try{const f=fixture('2026-12-22T14:04:12.844Z');assert.equal(f.W.PUBOK[f.a.id+'|'+f.day],Date.parse('2026-12-22T14:43:48.237Z'),'reloading a saved Shifts row preserves its actual verification time');console.log('PASS saved verification timestamp survives reload');}catch(e){failures++;console.error('FAIL verification timestamp',e.message);}
 try{const f=fixture('2026-12-22T15:00:00Z');f.W.applySavedDays([{person_id:f.a.id,d:f.day,start_min:480,end_min:1020,off:false,breaks:[],updated_by:'Admin',updated_at:'2026-12-22T14:44:00Z'}]);f.W.adoptShifts({a:f.a,d:f.day,shifts:[]});assert.equal(f.W.sched(f.a,f.day).working,false);assert.equal(f.W.scheduleKnown(f.a,f.day),false,'verified missing source clears the old manually known flag');f.W.publishDraft([{id:f.a.id,d:f.day,code:'OFF',tag:'OFF'}],'Explicit manual Off');assert.equal(f.W.scheduleKnown(f.a,f.day),true,'a manually plotted Off remains explicit');f.W.editCell(f.a.id,f.day,{code:'OFF',rest:'LSG Rest Day',fromShifts:true});assert.equal(f.W.scheduleKnown(f.a,f.day),true,'a real named rest day remains confirmed');console.log('PASS missing schedule, manual Off and named rest day stay distinct');}catch(e){failures++;console.error('FAIL missing/rest distinction',e.message);}
 try{const f=fixture('2026-12-22T15:00:00Z');f.W.applySavedDays([{person_id:f.a.id,d:f.day,start_min:480,end_min:1020,off:false,updated_by:'Admin',updated_at:'2026-12-22T14:44:00Z'}]);f.W.applySavedDays([{person_id:f.a.id,d:f.day,off:true,breaks:[],updated_by:'Shifts',updated_at:'2026-12-22T15:00:00Z'}]);assert.equal(f.W.scheduleKnown(f.a,f.day),false,'reloading a verified missing source must not retain a manual known flag');console.log('PASS missing-source state survives saved-row reload');}catch(e){failures++;console.error('FAIL missing-source reload',e.message);}
 try{const f=fixture('2026-12-22T15:00:00Z'),J={...f.J,shifts:[{id:'source-note',userId:f.a.id,groupId:'g',start:'2026-12-23T13:00:00Z',end:'2026-12-23T22:00:00Z',label:'Working day',notes:'Approved source schedule note',theme:'blue',activities:[],shared:true}]};f.W.loadLiveTeam('CRN',J);let a=f.W.AGI[f.a.id];assert.equal(f.W.dayRow(a,f.day).shift_note,'Approved source schedule note','live source notes must survive importing the schedule');delete f.W.PUBOK[a.id+'|'+f.day];const changed={...J,shifts:J.shifts.map(s=>({...s,start:'2026-12-23T14:00:00Z',end:'2026-12-23T23:00:00Z'}))};const check=f.W.shiftsCheck('CRN',changed,{from:f.day,to:f.day,keep:true});assert.equal(check.rows[0].side,'shifts','imported source notes are not unsent tool edits');f.W.editCell(a.id,f.day,{shiftNote:'Saved local note'});const saved={...f.W.dayRow(a,f.day),updated_at:'2026-12-22T16:00:00Z'};f.W.loadLiveTeam('CRN',{...J,shifts:J.shifts.map(s=>({...s,notes:'Later source note'}))});f.W.applySavedDays([saved]);a=f.W.AGI[f.a.id];assert.equal(f.W.dayRow(a,f.day).shift_note,'Saved local note','source import followed by saved-day hydration preserves manual notes');console.log('PASS source notes imported and saved manual notes preserved');}catch(e){failures++;console.error('FAIL source-note import',e.message);}
 if(failures)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
