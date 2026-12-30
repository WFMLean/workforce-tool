CREATE OR REPLACE FUNCTION public.wft_feed_now(acc text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare t timestamptz; w timestamptz;
begin
  if coalesce(public.wft_role(), '') not in ('Admin', 'RTA', 'Team lead') or not public.wft_scope_ok(acc) then return 'denied'; end if;
  if not exists (select 1 from public.wft_accounts where id = acc and not archived and coalesce(team_id, '') <> '') then return 'no team'; end if;
  select tried_at, wanted_at into t, w from public.wft_shifts_feed where account_id = acc;
  if w is not null then return 'queued'; end if;
  if t is not null and t > now() - interval '2 minutes' then return 'busy'; end if;
  if not pg_try_advisory_xact_lock(174629, 1) or public.wft_feed_busy() then
    insert into public.wft_shifts_feed (account_id, wanted_at) values (acc, now()) on conflict (account_id) do update set wanted_at = now();
    return 'queued';
  end if;
  perform public.wft_feed_start(acc);
  return 'started';
end $function$
;

CREATE OR REPLACE FUNCTION public.wft_feed_tick()
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a text; w record; code integer;
begin
 if not pg_try_advisory_xact_lock(174629, 1) then return null; end if;
 -- A killed worker cannot write a failure itself. Recover only reads someone already requested.
 for w in select fw.* from public.wft_feed_work fw where fw.status='running' and
  (fw.updated_at<now()-interval '150 seconds' or exists(select 1 from net._http_response r where r.id=fw.request_id and (r.status_code>=500 or r.timed_out))) for update loop
  select status_code into code from net._http_response where id=w.request_id;
  update public.wft_feed_work set status=case when retries<2 then 'retry' else 'failed' end,retries=retries+1,claimed=false,updated_at=now() where account_id=w.account_id;
  update public.wft_shifts_feed set ok=false,error=case when w.retries<2 then 'Reader interrupted; retry queued' else 'Reader interrupted after 3 attempts; refresh to resume' end,wanted_at=case when w.retries<2 then now() else null end,tried_at='-infinity'::timestamptz where account_id=w.account_id;
  insert into public.wft_flow_events(run_id,account_id,team_id,action,status,message) values(w.run_id,w.account_id,(w.sources->w.step)->>'teamId','Worker',case when w.retries<2 then 'Retry queued' else 'Failed' end,'Reader stopped before saving'||case when code is null then '' else ' (HTTP '||code||')' end);
 end loop;
 if public.wft_feed_busy() then return null;end if;
 select ac.id into a from public.wft_accounts ac join public.wft_shifts_feed f on f.account_id=ac.id where not ac.archived and coalesce(ac.team_id,'')<>'' and f.wanted_at<=now() order by f.wanted_at,ac.id limit 1;
 if a is null then return null;end if;return public.wft_feed_start(a);
end $function$
;

