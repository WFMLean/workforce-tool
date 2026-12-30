// Workforce Tool · shifts-feed (deployed 2026-11-13; see SHIFTS-FEED-PLAN.md)
// Called by the scheduled pg_cron queue (wft_feed_tick) and by the tool's Refresh button (wft_feed_now). Since 2026-11-16 this is the
// tool's ONLY Shifts reader. Reads Teams Shifts through the existing Power Automate reader flow (link stored in wft_settings 'readUrl') and
// saves a fresh snapshot in wft_shifts_feed. Read-only towards Shifts.
// Window: 7 days back → 36 days ahead. Prefer one paginated read per source/checkpoint.
// If it reaches the 5,000-item safety ceiling, subdivide with one-day overlaps and deduplicate IDs.
// Never save a capped or incomplete schedule. Limit 150 s; reads stop at 135 s.
import { createClient } from "jsr:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const DAY = 864e5, iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
const safeError=(e:unknown)=>String(e instanceof Error?e.message:e).replace(/https?:\/\/[^\s]+/g,'[connection URL]').slice(0,500);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

// Every read stops at the deadline (135 s after the call started) so the function can still save an error row before the
// platform's 150 s limit cuts it off (2026-11-13: NFI BOG timed out silently while Power Automate answered in 60-80 s per read).
async function reader(url: string, body: Record<string, unknown>, deadline: number) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), Math.max(1_000, deadline - Date.now()));
  try {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
    if (!r.ok) throw new Error(`reader returned ${r.status} for ${body.action}`);
    return await r.json();
  } catch (e) {
    if (ctl.signal.aborted) throw new Error(`Power Automate reader too slow (${body.action} request deadline reached)`);
    throw e;
  } finally { clearTimeout(t); }
}

// Large JSON snapshots can exceed the Data API statement timeout while Postgres stores them.
// Match the existing team-cache format; the tool accepts plain JSON and {gz}.
async function packFeed(payload: Record<string, unknown>) {
  const source = JSON.stringify(payload);
  if (source.length < 1_000_000) return payload;
  const bytes = new Uint8Array(await new Response(new Blob([source]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return { gz: btoa(binary), encoding: "gzip-base64", shiftsCount: (payload.shifts as unknown[]).length, timeOffCount: (payload.timeOff as unknown[]).length };
}

function combineTeamReads(reads: any[]) {
  const out: any={groups:[],members:[],shifts:[],timeOff:[],reasons:[],requests:[],swaps:[],offers:[],sources:[...new Map(reads.map(r=>{const {windowIndex,...source}=r.source;return [source.teamId,source]})).values()]}, seen: any={};
  for(const {source,payload:p} of reads){
    const meta={sourceTeamId:source.teamId,sourceTeam:source.team,sourceSite:source.site,sourceTimeZone:source.timeZone};
    for(const k of ['groups','members','shifts','timeOff','reasons','requests','swaps','offers']){
      if(p[k]===null){out[k]=null;continue;} if(out[k]===null)continue;
      for(const x of p[k]||[]){const key=(k==='members'?'':source.teamId+'|')+(x.id||JSON.stringify(x));const set=seen[k]||(seen[k]=new Set<string>());if(set.has(key))continue;set.add(key);
        out[k].push({...x,...meta,...(k==='groups'?{name:x.name||source.team,originalName:x.name||''}:{})});}
    }
  }
  for(const k of ['from','to']){const a=reads.map(r=>r.payload[k]).filter(Boolean).sort();out[k]=k==='from'?a[0]:a.at(-1);}
  out.requestError=reads.map(r=>r.payload.requestError).filter(Boolean).join('; ');out.swapError=reads.map(r=>r.payload.swapError).filter(Boolean).join('; ');
  return out;
}

async function unpack(p: any) {
 if(!p?.gz)return p; const bytes=Uint8Array.from(atob(p.gz),c=>c.charCodeAt(0));return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
}
Deno.serve(async (req) => {
  // The shared secret lives only in Supabase Vault ('shifts_feed_secret'); pg_cron sends it, the database checks it.
  const given = req.headers.get("x-feed-secret") || "";
  const { data: secretOk } = given ? await sb.rpc("wft_feed_secret_ok", { s: given }) : { data: false };
  if (secretOk !== true) return json({ error: "forbidden" }, 403);
  const { account, run, step:requestedStep=0 } = await req.json().catch(() => ({}));
  if (!/^[A-Z]{2,5}$/.test(String(account || ""))) return json({ error: "account id required" }, 400);
  const t0=Date.now();
  const claim=await sb.rpc('wft_feed_claim',{acc:account,rid:run||null,idx:requestedStep});
  if(claim.error)return json({account,error:'Could not claim read'},500);
  const work=claim.data;if(!work)return json({account,status:'obsolete or already running'},409);
  const step=work.step;
  const source=work.sources[step], acc={team_id:source.teamId};
  const event=async(action:string,status:string,ms?:number,count?:number,message='')=>{
   const r=await sb.from('wft_flow_events').insert({run_id:work.run_id,account_id:account,team_id:source.teamId,action,status,duration_ms:ms,item_count:count,message:safeError(message)});
   if(r.error)throw new Error('Could not save flow event');
  };
  const fail=async(msg:string,status=500)=>{await sb.rpc('wft_feed_step',{acc:account,rid:work.run_id,idx:step,failure:msg.slice(0,500)});return json({account,error:msg},status);};
  const {data:st}=await sb.from('wft_settings').select('value').eq('key','readUrl').maybeSingle();
  const url=(st?.value as {url?:string}|null)?.url;
  if(!acc.team_id)return fail('No source team id',400);
  if(!url)return fail('No reader connection configured',400);
  let callNumber=0,activeReads=0,nextReadAt=0,scheduleFailed=false;const readers:Array<()=>void>=[];const maxReads=1; // keep connector bursts bounded, especially during schedule publishing
  const tracked=async(body:Record<string,unknown>,deadline:number)=>{
   if(activeReads>=maxReads)await new Promise<void>(resolve=>readers.push(resolve));activeReads++;
   try{if(scheduleFailed)throw new Error('Earlier schedule slice failed; checkpoint retry required');const slot=Math.max(Date.now(),nextReadAt);nextReadAt=slot+6000; if(slot>deadline-1000)throw new Error('Reader deadline reached before paced call'); if(slot>Date.now())await new Promise(resolve=>setTimeout(resolve,slot-Date.now())); if(Date.now()>deadline-1000)throw new Error('Reader deadline reached before queued call');
   const action=String(body.action)+(body.action==='readteam'? ' week '+(++callNumber):'');const started=Date.now();
   await event(action,'Started');
   try{const result=await reader(url,{...body,runId:work.run_id,accountId:account},Math.min(deadline,Date.now()+45000));await event(action,'Succeeded',Date.now()-started,(result.shifts||result.requests||result.swaps||[]).length);return result;}
   catch(e){if(body.action==='readteam')scheduleFailed=true;await event(action,'Failed',Date.now()-started,undefined,safeError(e));throw e;}
   }finally{activeReads--;readers.shift()?.();}
  };
  try {
    // 2026-11-16: the server is the tool's only Shifts reader, so it reads what the tool shows: 7 days back → 36 days ahead
    // (6 weekly windows). The days before that build up in the tool's 12-week snapshot from earlier reads.
    const start = Date.UTC(new Date(work.started_at).getUTCFullYear(), new Date(work.started_at).getUTCMonth(), new Date(work.started_at).getUTCDate()) - 7 * DAY;
    const checkpoint=Number.isInteger(source.windowIndex);
    const base=start+(checkpoint?source.windowIndex*7:0)*DAY;
    // Complete paginated reads avoid repeating groups, members and reasons for every date slice.
    // Both Shifts connector list actions must retain Pagination On / threshold 5000.
    let wins = [[base,base+(checkpoint?8:43)*DAY]];
    const deadline = t0 + 135_000;
    const capped=(p:any)=>(p.shifts||[]).length>=5000||(p.timeOff||[]).length>=5000;
    const schedules=async()=>{
      const read=([a,b]:number[])=>tracked({action:"readteam",teamId:acc.team_id,winFrom:iso(a),winTo:iso(b),names:false},deadline);
      let parts=await Promise.all(wins.map(read));
      if(parts.some(capped)){
        wins=checkpoint?[0,1,2,3,4,5,6].map(d=>[base+d*DAY,base+(d+2)*DAY]):[0,7,14,21,28,35].map(d=>[start+d*DAY,start+(d+8)*DAY]);
        await event('Pagination','Subdividing',undefined,undefined,'Complete-page ceiling reached; retrying bounded date slices');
        parts=await Promise.all(wins.map(read));
      }
      if(parts.some(capped))throw new Error('a bounded read hit the 5,000-item limit; snapshot refused');
      return parts;
    };
    const [parts, reqs, swaps] = await Promise.all([
      schedules(),
      (!checkpoint||source.windowIndex===0 ? tracked({ action: "readrequests", teamId: acc.team_id }, deadline).catch((e) => ({ error: safeError(e) })) : Promise.resolve({requests:[]})),
      (!checkpoint||source.windowIndex===0 ? tracked({ action: "readswaps", teamId: acc.team_id }, deadline).catch((e) => ({ error: safeError(e) })) : Promise.resolve({swaps:[],offers:[]})),
    ]);
    const seen = new Set<string>(), keep = (k: string) => !seen.has(k) && !!seen.add(k);
    const payload = {
      ...parts[0],
      shifts: parts.flatMap((p) => p.shifts || []).filter((x: { id?: string; userId: string; start: string; end: string }) => keep("s" + (x.id || x.userId + x.start + x.end))),
      timeOff: parts.flatMap((p) => p.timeOff || []).filter((x: { userId: string; start: string; end: string; reasonId?: string }) => keep("t" + x.userId + x.start + x.end + (x.reasonId || ""))),
      requests: Array.isArray(reqs.requests) ? reqs.requests : null, requestError: reqs.error || "",
      swaps: Array.isArray(swaps.swaps) ? swaps.swaps : null, offers: swaps.offers || [], swapError: swaps.error || "",
      from: iso(wins[0][0]), to: iso(wins[wins.length - 1][1]),
    };
    if (parts.some((p) => (p.shifts || []).length >= 5000 || (p.timeOff || []).length >= 5000)) return fail("a weekly read hit the 5,000-item limit; snapshot refused");
    const part=await packFeed(payload);
    if(step+1<work.sources.length){
      const next=await sb.rpc('wft_feed_step',{acc:account,rid:work.run_id,idx:step,part});if(next.error)throw new Error(next.error.message);
      return json({account,run:work.run_id,completed:step+1,total:work.sources.length,status:next.data});
    }
    const reads=[];for(let i=0;i<work.parts.length;i++)reads.push({source:work.sources[i],payload:await unpack(work.parts[i])});reads.push({source,payload});
    const combined=combineTeamReads(reads), storedPayload=await packFeed(combined);
    const saved=await sb.rpc('wft_feed_step',{acc:account,rid:work.run_id,idx:step,final_payload:storedPayload,win_from:combined.from,win_to:combined.to});
    if(saved.error)throw new Error(saved.error.message);
    return json({account,run:work.run_id,status:saved.data,teams:combined.sources.length,shifts:combined.shifts.length,timeOff:combined.timeOff.length,secs:Math.round((Date.now()-Date.parse(work.started_at))/1000)});
  } catch (e) { return fail(safeError(e)); }
});
