-- Preserve all existing authorization and durable retry behavior.
CREATE OR REPLACE FUNCTION public.wft_feed_claim(acc text, rid uuid DEFAULT NULL::uuid, idx integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare w public.wft_feed_work; src jsonb;
begin
 if rid is null then
   select * into w from public.wft_feed_work where account_id=acc for update;
   if w.status='running' and w.updated_at>now()-interval '150 seconds' then return null; end if;
   select case when jsonb_array_length(team_sources)>0 then team_sources else jsonb_build_array(jsonb_build_object('teamId',team_id,'team',team_name)) end into src from public.wft_accounts where id=acc and not archived;
   if src is null then return null; end if;
   -- Large Crane team: durable weekly checkpoints, each fetched in bounded slices.
   if acc='CRN' then select jsonb_agg(s.item||jsonb_build_object('windowIndex',n.i) order by s.ord,n.i) into src from jsonb_array_elements(src) with ordinality s(item,ord) cross join generate_series(0,5) n(i); end if;
   if w.status in ('retry','failed','running') and w.started_at>now()-interval '1 day' and w.sources=src and jsonb_array_length(w.parts)=w.step then
    update public.wft_feed_work set status='running',claimed=false,request_id=null,retries=case when w.status='failed' then 0 else retries end,updated_at=now() where account_id=acc;idx=w.step;
   else
   insert into public.wft_feed_work(account_id,run_id,sources) values(acc,gen_random_uuid(),src)
   on conflict(account_id) do update set run_id=excluded.run_id,sources=excluded.sources,step=0,parts='[]',status='running',claimed=false,started_at=now(),updated_at=now(),retries=0,request_id=null;
   end if;
 end if;
 update public.wft_feed_work set claimed=true,updated_at=now() where account_id=acc and (rid is null or run_id=rid) and step=idx and status='running' and not claimed returning * into w;
 if w.account_id is null then return null; end if;
 return case when w.step+1=jsonb_array_length(w.sources) then to_jsonb(w) else to_jsonb(w)-'parts' end;
end $function$
;
