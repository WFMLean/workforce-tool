'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const script=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
function sandbox(){
 const c=vm.createContext({window:{},console,setTimeout:()=>0,clearTimeout:()=>{}});
 vm.runInContext(script,c);
 vm.runInContext(`const W=window.WF, agent=W.AG.find(a=>a.acc==='CRN'&&!a.inactive), date=W.range(W.addD(W.TODAY,-21),W.addD(W.TODAY,-2)).find(d=>W.sched(agent,d).working&&!W.sched(agent,d).absence&&W.sched(agent,d).e-W.sched(agent,d).s>150), sh=W.sched(agent,date);`,c);
 return (src)=>vm.runInContext(src,c);
}
test('selected Teams comparison never falls back to another account while loading',()=>{
 const decl=html.match(/const compareAccount = [^;]+;/)[0];
 assert.equal(vm.runInNewContext(decl+" compareAccount('CRN','ACE',['ACE'],['RIV'])"),'CRN');
 assert.equal(vm.runInNewContext(decl+" compareAccount('all','ACE',['CRN','ACE'],['RIV'])"),'ACE');
 assert.equal(vm.runInNewContext(decl+" compareAccount('all','ACE',[],[])"),'');
});
test('Shifts sync percentage is unavailable when zero person-days checked',()=>{
 const dec=html.match(/const compareMatchPct = [^;]+;/)[0];
 assert.equal(vm.runInNewContext(dec+' compareMatchPct(0,0)'),null);
 assert.equal(vm.runInNewContext(dec+' compareMatchPct(3,4)'),75);
});
test('invalid activity windows, overlap, off-day, and malformed paid flags are blocked',()=>{
 const run=sandbox();
 assert.throws(()=>run("W.validateActivities([[sh.s-15,sh.s+15,'break',true]],sh.code)"),/inside the shift/i);
 assert.throws(()=>run("W.validateActivities([[sh.s,sh.s+30,'break',true],[sh.s+15,sh.s+45,'break',true]],sh.code)"),/overlap/i);
 assert.throws(()=>run("W.validateActivities([[sh.s,sh.s+15,'break',true]],'OFF')"),/day off/i);
 assert.throws(()=>run("W.validateActivities([[sh.s,sh.s+15,'break','true']],sh.code)"),/paid must be true or false/i);
});
test('unpaid lunch reduces paid time without subtracting paid breaks',()=>{
 const run=sandbox();
 assert.equal(run(`W.activityPaidMin(sh.code,[[sh.s+15,sh.s+30,'break',true],[sh.s+60,sh.s+120,'lunch',false]])`),run('sh.e-sh.s-60'));
});
test('absence reason settings reject invalid and duplicate entries',()=>{
 const run=sandbox();
 assert.throws(()=>run("W.addReason({k:'',code:'?'})"),/name|code/i);
 run("W.addReason({k:'Synthetic check',code:'ZZT9',type:'planned',slot:true})");
 assert.throws(()=>run("W.addReason({k:'Synthetic duplicate',code:'ZZT9'})"),/already used/i);
 assert.equal(run("W.RCFG['Synthetic check'].slot"),true);
});
test('changing selected attendance source does not fabricate missing clock-ins',()=>{
 const run=sandbox();
 run("agent.real=true; W.setCfg('loginSource','Imported ACD export');");
 assert.equal(run("W.loginKnown(agent,date)"),false);
 assert.equal(run("W.adh(agent,date)"),null);
});
test('invalid Teams identifier is distinguishable from a valid mapped identifier locally',()=>{
 const run=sandbox();
 assert.equal(!!run("W.parseTeamId('not-an-id')"),false);
 assert.equal(!!run("W.parseTeamId('12345678-1234-4234-8234-123456789abc')"),true);
});
test('leave balance preview rejects invalid values without increasing accepted rows',()=>{
 const run=sandbox(), fn=html.match(/function parseBalanceRows\(rows,acc\) \{[\s\S]+?\n\}/)[0];
 const outcome=JSON.parse(run(fn+`
 const reason=Object.keys(W.RCFG)[0];
 const good={email:agent.email,reason,balance:'2',unit:'days','as of':'2026-12-04'};
 const v=parseBalanceRows([good,good,{...good,balance:'-3'},{...good,unit:'week'},{...good,'as of':'2026-02-30'},{...good,email:'nobody@example.invalid'}],agent.acc);
 JSON.stringify([v.valid.length,v.errors.length]);`));
 assert.deepEqual(outcome,[1,5]);
});
test('tardiness settings distinguish strict and inclusive grace boundaries',()=>{
 const run=sandbox();
 run("W.setCfg('grace',5);W.setCfg('lateRule','gt');");
 assert.equal(run('W.isLate(5)'),false);assert.equal(run('W.isLate(6)'),true);
 run("W.setCfg('lateRule','gte');");
 assert.equal(run('W.isLate(5)'),true);assert.equal(run('W.isLate(null)'),false);
});
test('changing a viewing clock does not alter scheduling zone or UTC shift instant',()=>{
 const run=sandbox();
 const first=run('W.toUtcMs(agent,date,sh.s)');
 run("W.setDisplayZone('Asia/Manila');");
 assert.equal(run('W.toUtcMs(agent,date,sh.s)'),first);
 assert.equal(run('W.floor.zone'),'Asia/Manila');
});
test('read enablement and send preview/live/off remain distinct',()=>{
 const decl=html.match(/function sendState\(id\) \{[\s\S]+?\n\}/)[0];
 const context={pilotCfg:()=>({accounts:['CRN','LIVE'],mode:{CRN:'dry'}}),readAccs:()=>['CRN','READ'],W:{TEAM_MAP:[],ACC:{CRN:{teamId:'12345678-1234-4234-8234-123456789abc'},LIVE:{},READ:{}}},GUIDRX:/^[0-9a-f-]{36}$/i};
 const out=JSON.parse(vm.runInNewContext(decl+" JSON.stringify(['CRN','LIVE','READ'].map(sendState))",context));
 assert.deepEqual(out,[{read:true,mode:'preview',team:true},{read:false,mode:'live',team:false},{read:true,mode:'off',team:false}]);
});
test('mocked flow error or missing snapshot never confirms a publish',async()=>{
 const decl=html.match(/async function pubLanded\(payload\) \{[\s\S]+?\n\}/)[0];
 const mock=async(response,want)=>await vm.runInNewContext(decl+' pubLanded(payload)',{pubCall:async x=>{assert.equal(x.action,'preview');return response;},W:{shiftSignature:s=>s.key},payload:{shifts:want}});
 assert.equal(await mock({ok:false,b:{}},[]),null);
 assert.equal(await mock({ok:true,b:{}},[]),null);
 assert.equal(await mock({ok:true,b:{existingShifts:[]}},[]),true);
 assert.equal(await mock({ok:true,b:{existingShifts:[{sharedShift:{key:'a'}}]}},[{key:'b'}]),false);
 assert.equal(await mock({ok:true,b:{existingShifts:[{sharedShift:{key:'a'}}]}},[{key:'a'}]),true);
});
