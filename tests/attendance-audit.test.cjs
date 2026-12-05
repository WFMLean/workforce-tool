'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const cp = require('node:child_process');
const root = path.join(__dirname,'..');
const app = fs.readFileSync(path.join(root,'index.html'),'utf8');
const scripts = [...app.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x=>x[1]);
const fixtureScript = `
  const W = window.WF;
  const agent = W.AG.find(a=>a.acc==='CRN'&&!a.inactive&&!W.leaderIds().has(a.id));
  const day = Array.from({length:20},(_,i)=>W.addD(W.TODAY,-(i+2))).find(d=>W.sched(agent,d).working&&!W.sched(agent,d).absence);
  agent.real=true;
  const shift=W.sched(agent,day);
  const evidence = (sessions) => W.applyClockins([{person_id:agent.id,d:day,sessions,source:'Synthetic'}]);
  const daily = () => W.dailyOut(day,{acc:agent.acc}).rows.find(x=>x.a.id===agent.id);
  const adh = () => W.adh(agent,day);
`;
function core() {
  const c=vm.createContext({window:{},console,setTimeout:()=>0,clearTimeout:()=>{}});
  vm.runInContext(scripts[0],c);
  vm.runInContext(fixtureScript,c);
  return text=>vm.runInContext(text,c);
}
if(process.argv[2]==='timezone-probe') {
  const run=core();
  console.log(run(`JSON.stringify((()=>{
    W.importLogins([{id:agent.id,start:W.loginStamp('2026-11-24T14:00:00Z'),end:W.loginStamp('2026-11-24T15:00:00Z')}],'Synthetic UTC');
    return W.clockRow(W.kOf(agent.id,'2026-11-24'),'Synthetic UTC').sessions;
  })())`));
} else {
test('app, configuration and EID sample JavaScript parse',()=>{
  scripts.forEach(x=>new vm.Script(x));
  new vm.Script(fs.readFileSync(path.join(root,'config.js'),'utf8'));
  [...fs.readFileSync(path.join(root,'attendance-eid-sample/index.html'),'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)].forEach(x=>new vm.Script(x[1]));
});
test('account-only coverage is not attendance; explicit empty person-day is',()=>{
  const run=core();
  run(`W.LOGIN_COVER.add(agent.acc+'|'+day)`);
  assert.equal(run(`daily().status`),'missing');
  assert.equal(run(`adh()`),null);
  assert.equal(run(`W.adhStats({acc:agent.acc,from:day,to:day}).byAg.find(x=>x.a===agent).span`),0);
  run('evidence([])');
  assert.equal(run('daily().status'),'absent');
  assert.equal(run('adh().noLogin'),true);
  assert.equal(run('adh().pct'),0);
});
test('unknown logout records the login without inventing hours',()=>{
  const run=core();
  run(`W.importLogins([{id:agent.id,start:{d:day,m:shift.s},end:null}],'Synthetic')`);
  assert.equal(run('daily().status'),'present');
  assert.equal(run('daily().actualLogout'),'Not verified');
  assert.equal(run('daily().loggedMinutes'),null);
  assert.equal(run('adh()'),null);
  assert.equal(run(`W.adhStats({acc:agent.acc,from:day,to:day}).byAg.find(x=>x.a===agent).incomplete`),1);
  assert.equal(run(`W.buildFacts(day,day,[agent.acc]).find(x=>x.person_id===agent.id).last_logout`),null);
  run('evidence([[shift.s,shift.s+1]])');
  assert.equal(run('daily().loggedMinutes'),null);
  run('evidence([[shift.s,shift.s+1,false]])');
  assert.equal(run('daily().loggedMinutes'),1);
  assert.equal(run('adh().log'),1);
});
test('login outside scheduled work is not present in the Daily Out totals',()=>{
  const run=core();
  run('evidence([[shift.e+15,shift.e+45,false]])');
  assert.equal(run('daily().status'),'outside');
  assert.equal(run('adh().inA'),0);
  assert.equal(run('adh().noLogin'),false);
});
test('same UTC timestamp is 09:00 in Bogotá from three workstation zones',()=>{
  for(const TZ of ['UTC','Asia/Manila','America/Bogota']){
    const out=cp.execFileSync(process.execPath,[__filename,'timezone-probe'],{env:{...process.env,TZ},encoding:'utf8'});
    assert.deepEqual(JSON.parse(out),[[540,600,false]],TZ);
  }
});
test('a wall-clock overnight login keeps its start date and next-day end',()=>{
  const run=core();
  const out=run(`JSON.stringify((()=>{
    const d='2026-01-12';
    W.importLogins([{id:agent.id,start:W.loginStamp('22:30',d),end:W.loginStamp('6:30 AM',d)}],'Synthetic overnight');
    return W.clockRow(W.kOf(agent.id,d),'Synthetic').sessions;
  })())`);
  assert.deepEqual(JSON.parse(out),[[1350,1830,false]]);
  assert.equal(run(`W.loginStamp('2026-02-30 07:00')`),null);
  assert.equal(run(`W.loginStamp('07:00')`),null);
  assert.equal(run('W.loginStamp(.5)'),null);
  assert.equal(run(`W.loginStamp(.5,'2026-01-12').m`),720);
  assert.equal(run(`W.loginStamp(46034.5).m`),720);
});
test('ambiguous names are not attached to the wrong employee',()=>{
  const run=core();
  assert.equal(run(`(()=>{
    const other=W.AG.find(a=>a.id!==agent.id&&!a.inactive);other.name=agent.name;
    const match=W.loginImportMatcher();
    return match({name:agent.name})===null&&match({id:agent.id})===agent&&match({id:agent.id,email:other.email})===null;
  })()`),true);
});
test('report filters match email; summaries reconcile and include upcoming',()=>{
  const run=core();
  const data=run(`JSON.stringify((()=>{
    const states=['absent','waiting','missing','outside','leave','present','upcoming'];
    const sample=states.map(status=>({a:{...agent,name:'Agent case '+status},status,d:day,zone:'America/Bogota',shift:shift.code}));
    const r={rows:sample,date:day,scheduled:7,noLogin:2,missing:1,outside:1,leave:1,present:1,upcoming:1};
    const email=W.dailyOutEmail(r,{}, {mode:'noLogin'}).text;
    return {selected:W.dailyFiltered(r,'noLogin').map(x=>x.status),defaults:W.dailyFiltered(r).map(x=>x.status),all:W.dailyFiltered(r,'all').length,email};
  })())`);
  const result=JSON.parse(data);
  assert.deepEqual(result.selected,['absent','waiting']);
  assert.deepEqual(result.defaults,['absent','waiting','missing','outside']);
  assert.equal(result.all,7);
  assert.match(result.email,/Scheduled: 7 .*Upcoming: 1/);
  assert.match(result.email,/Agent case absent/);
  assert.doesNotMatch(result.email,/Agent case missing/);
});
test('a local PTO decision and flow acceptance are not Shifts confirmation',()=>{
  const run=core();
  assert.equal(run(`W.requestDecisionLabel({status:'Approved',shiftsId:'synthetic'})`),'Approved locally');
  assert.match(run(`W.requestSyncNote({status:'Approved',shiftsId:'synthetic'},{status:'Accepted'})`),/verify the final decision/i);
  assert.match(run(`W.requestSyncNote({status:'Approved',shiftsId:'synthetic'},{status:'Failed',msg:'Synthetic failure'})`),/not confirmed: Synthetic failure/);
  assert.equal(run(`W.requestDecisionLabel({status:'Denied',shiftsDecision:'verified'})`),'Denied in Shifts');
  assert.match(run(`W.requestSyncNote({status:'Denied',shiftsId:'synthetic',shiftsDecision:'verified'})`),/confirmed by the Teams Shifts feed/);
});

test('partial and repeated ACD uploads preserve other verified sessions',()=>{
  const run=core();
  const out=run(`JSON.stringify((()=>{
    const row=(a,b)=>({id:agent.id,start:{d:day,m:shift.s+a},end:{d:day,m:shift.s+b}});
    W.importLogins([row(0,60),row(180,240)],'Complete');
    const initial=adh().log;
    for(let i=0;i<10;i++) W.importLogins([row(180,240)],'Partial');
    return [initial,adh().log,W.clockRow(W.kOf(agent.id,day)).sessions.length];
  })())`);
  assert.deepEqual(JSON.parse(out),[120,120,2]);
});
test('partial Shifts exports and repeated uploads keep verified sessions',()=>{
  const run=core();
  const out=run(`JSON.stringify((()=>{
    const row=(a,b)=>({name:agent.name,d:day,cin:[day,shift.s+a],cout:[day,shift.s+b]});
    W.importClockins([row(0,60),row(180,240)],agent.acc,'Full');
    for(let i=0;i<10;i++) W.importClockins([row(180,240)],agent.acc,'Partial');
    return [adh().log,W.clockRow(W.kOf(agent.id,day)).sessions.length];
  })())`);
  assert.deepEqual(JSON.parse(out),[120,2]);
});
test('selected account rejects handles outside its scope',()=>{
  const run=core();
  const result=run(`JSON.stringify((()=>{
    const other=W.AG.find(a=>a.acc!==agent.acc&&!a.inactive);
    const record=a=>({id:a.id,start:{d:day,m:shift.s},end:{d:day,m:shift.s+60}});
    const res=W.importLogins([record(agent),record(other)],'Crane only',a=>a.acc===agent.acc);
    return [res.matched,res.unmatched.length];
  })())`);
  assert.deepEqual(JSON.parse(result),[1,1]);
});
test('mobile navigation, data clipping safeguards and report evidence are wired',()=>{
  assert.match(app,/aria-controls="workforce-nav"/);
  assert.match(app,/\.app>\.side\.mobile-open\{display:flex/);
  assert.match(app,/\.tw\{max-width:100%;overflow-x:auto\}/);
  assert.match(app,/Attendance incomplete/);
  assert.doesNotMatch(app,/everyone accounted for|Teams alert sent to/);
  assert.match(app,/function dailyVisibleRows\(r\)\{return W\.dailyFiltered/);
});


test('future shift before grace is not shown as missing on the live floor',()=>{
  const run=core();
  const state=run(`(()=>{
    W.setDisplayZone(W.zoneOf(agent)); W.setFloor(day,Math.max(0,shift.s-10));
    return W.live().find(x=>x.a===agent)?.st;
  })()`);
  assert.equal(state,'upcoming');
});
test('unrecognized navigation roles receive only start and help',()=>{
  const declaration=app.match(/const roleCan = [^;]+;/)?.[0];
  assert.ok(declaration);
  const p={ROLE_PAGES:{RTA:['overview'],'Team lead':['requests']}};
  assert.equal(vm.runInNewContext(declaration+" roleCan('RTA','overview') && roleCan('Admin','users') && !roleCan('Unknown','users') && !roleCan('constructor','users') && roleCan('Unknown','help')",p),true);
});

}
