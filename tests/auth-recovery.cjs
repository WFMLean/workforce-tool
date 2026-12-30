const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const html=fs.readFileSync('index.html','utf8');
const begin=html.indexOf('let dbRefreshingSession = null;'),end=html.indexOf('function dbClient() {',begin);
assert(begin>0&&end>begin);
const source=html.slice(begin,end)+'\n;({dbAuthenticatedFetch})';
function setup({mode='expired',switchUser=false,refreshFails=false}={}){
 const calls=[],counts={refresh:0},DB={profile:{id:'u1'}};
 DB.sb={auth:{refreshSession:async()=>{counts.refresh++;await new Promise(r=>setImmediate(r));if(switchUser)DB.profile={id:'u2'};return refreshFails?{error:{message:'Session revoked'}}:{data:{session:{access_token:'fresh-test-token',user:{id:switchUser?'u2':'u1'}}}};}}};
 const fetch=async(input,init)=>{const req=new Request(input,init);calls.push({url:req.url,auth:req.headers.get('Authorization'),body:await req.text()});
  if(mode==='success'||req.headers.get('Authorization')==='Bearer fresh-test-token')return new Response('{"saved":true}',{status:200});
  if(mode==='rls')return new Response('{"code":"42501"}',{status:403});
  if(mode==='network')throw Error('Network failed');
  if(mode==='other401')return new Response('{"message":"Not authorized for this action"}',{status:401});
  return new Response('{"code":"PGRST303","message":"JWT expired"}',{status:401});};
 const ctx=vm.createContext({DB,CONN:{dbUrl:'https://project.example'},URL,Request,Response,Headers,fetch,Promise});
 return {f:vm.runInContext(source,ctx).dbAuthenticatedFetch,calls,counts,DB};
}
const request=t=>t.f('https://project.example/rest/v1/wft_schedule',{method:'POST',headers:{Authorization:'Bearer expired-test-token','Content-Type':'application/json'},body:'{"account_id":"CRN","start_min":480}'});
(async()=>{
 let t=setup();const r=await request(t);assert.equal(r.status,200);assert.equal(t.counts.refresh,1);assert.equal(t.calls.length,2);assert.equal(t.calls[0].body,t.calls[1].body);assert.equal(t.calls[1].auth,'Bearer fresh-test-token');
 t=setup();await Promise.all([request(t),request(t),request(t)]);assert.equal(t.counts.refresh,1,'concurrent failures share one renewal');assert.equal(t.calls.length,6);
 for(const mode of ['rls','other401']){t=setup({mode});const r=await request(t);assert.equal(r.status,mode==='rls'?403:401);assert.equal(t.counts.refresh,0);assert.equal(t.calls.length,1);}
 t=setup({mode:'network'});await assert.rejects(request(t));assert.equal(t.counts.refresh,0);assert.equal(t.calls.length,1,'ambiguous network write not replayed');
 t=setup({switchUser:true});assert.equal((await request(t)).status,401);assert.equal(t.calls.length,1,'old writes cannot run as another user');
 t=setup();t.DB.profile=null;assert.equal((await request(t)).status,401);assert.equal(t.counts.refresh,0,'no replay without known user identity');
 t=setup({refreshFails:true});assert.equal((await request(t)).status,401);assert.equal(t.calls.length,1,'revoked session remains rejected');
 t=setup();await t.f('https://project.example/auth/v1/token',{method:'POST',body:'test'});assert.equal(t.counts.refresh,0,'auth request is not intercepted recursively');
 t=setup();await t.f('https://other.example/rest/v1/test');assert.equal(t.counts.refresh,0,'credentials are not renewed or replayed to another origin');
 assert(html.includes('global:{ fetch:dbAuthenticatedFetch }'));
 console.log('PASS expired JWT recovery, single renewal, identical write body, RLS/401/network refusal, user switching, revoked sessions and origin/auth isolation');
})().catch(e=>{console.error(e);process.exit(1)});
