CREATE OR REPLACE FUNCTION public.wft_feed_step(acc text, rid uuid, idx integer, part jsonb DEFAULT NULL::jsonb, failure text DEFAULT NULL::text, final_payload jsonb DEFAULT NULL::jsonb, win_from timestamp with time zone DEFAULT NULL::timestamp with time zone, win_to timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare w public.wft_feed_work; next_request_id bigint;
begin
 select * into w from public.wft_feed_work where account_id=acc for update;
 if w.run_id is distinct from rid or w.step<>idx or w.status<>'running' or not w.claimed then return 'obsolete'; end if;
 if failure is not null then
   update public.wft_feed_work set status=case when retries<2 then 'retry' else 'failed' end,retries=retries+1,updated_at=now() where account_id=acc;
   update public.wft_shifts_feed set ok=false,error=left(case when w.retries<2 then 'Retry queued: ' else '' end||failure,500),tried_at=now(),wanted_at=case when w.retries<2 then now()+interval '3 minutes' else null end where account_id=acc;
   insert into public.wft_flow_events(run_id,account_id,action,status,message) values(rid,acc,'Snapshot',case when w.retries<2 then 'Retry queued' else 'Failed' end,left(failure,500)); return 'failed';
 end if;
 if final_payload is not null then
   insert into public.wft_shifts_feed(account_id,payload,read_from,read_to,read_at,tried_at,secs,ok,error)
   values(acc,final_payload,win_from,win_to,now(),now(),extract(epoch from now()-w.started_at)::integer,true,null)
   on conflict(account_id) do update set payload=excluded.payload,read_from=excluded.read_from,read_to=excluded.read_to,read_at=excluded.read_at,tried_at=excluded.tried_at,secs=excluded.secs,ok=true,error=null;
   update public.wft_feed_work set status='complete',parts='[]',updated_at=now() where account_id=acc;
   insert into public.wft_flow_events(run_id,account_id,action,status,duration_ms,message) values(rid,acc,'Snapshot','Saved',(extract(epoch from now()-w.started_at)*1000)::integer,(select count(distinct x->>'teamId') from jsonb_array_elements(w.sources) x)||' team(s), '||jsonb_array_length(w.sources)||' checkpoint(s)'); return 'saved';
 end if;
 if idx+1>=jsonb_array_length(w.sources) then raise exception 'missing final snapshot'; end if;
 update public.wft_feed_work set parts=parts||jsonb_build_array(part),step=step+1,claimed=false,retries=0,updated_at=now() where account_id=acc;
 update public.wft_shifts_feed set tried_at=now() where account_id=acc;
 select net.http_post(url:='https://ekqgmvcrnosrqsnuagyi.supabase.co/functions/v1/shifts-feed',headers:=jsonb_build_object('Content-Type','application/json','x-feed-secret',(select decrypted_secret from vault.decrypted_secrets where name='shifts_feed_secret')),body:=jsonb_build_object('account',acc,'run',rid,'step',idx+1),timeout_milliseconds:=150000) into next_request_id;
 update public.wft_feed_work set request_id=next_request_id where account_id=acc;
 return 'continued';
end $function$
;