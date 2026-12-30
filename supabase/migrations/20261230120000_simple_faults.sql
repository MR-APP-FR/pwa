-- Preserve the historical direction of travel. New reports use the neutral lift category.
insert into public.equipment_fault(code,scope,label,label_en) values ('lift','subject','Élévateur','Lift');
update public.sujets set disabled_faults=array_append(disabled_faults,'lift')
 where disabled_faults @> array['up','down'] and not ('lift'=any(disabled_faults));
alter table public.intervention add column report_count integer not null default 1 check(report_count>=1);
with repeats as (
 select intervention_id,count(*) as n from public.intervention_event
 where (kind='comment' and body like 'Signalé à nouveau · %') or payload ? 'previous' and body like 'Requalification à l’ouverture · %'
 group by intervention_id)
update public.intervention i set report_count=1+r.n from repeats r where i.id=r.intervention_id;

CREATE OR REPLACE FUNCTION public.capture_equipment_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
 opening boolean := tg_table_name='opening_form';
 payload jsonb := new.equipment_report;
 item jsonb; sid int; subject_name text; excluded text[]; seen int[]:='{}';
 code_value text; reason text; label_value text; ticket bigint; ids bigint[]; labels text[];
 request_key bigint; linked bigint[]; original record; reused bigint[]; added bigint[];
 result jsonb:='[]'; msg text;
begin
 if payload is null then return new; end if;
 if tg_op='UPDATE' and old.equipment_report=payload and old.user_id=new.user_id then return new; end if;
 if new.user_id is distinct from public.current_employee_id() or new.user_id is null or
 not exists(select 1 from public.planning p where p.site_id=new.site_id
 and p.year=extract(year from new.date) and p.month=extract(month from new.date)
 and p.day=extract(day from new.date) and not coalesce(p.closed,false)
 and new.user_id in (p.user_id,p.double_id)) then raise exception 'Mission invalide'; end if;
 if jsonb_typeof(payload)<>'array' or jsonb_array_length(payload)>500 then raise exception 'Contrôle invalide'; end if;
 perform pg_advisory_xact_lock(37422,new.site_id);
 for item in select value from jsonb_array_elements(payload) loop
  sid:=(item->>'id')::int;
  reason:=trim(coalesce(item->>'note',''));
  if jsonb_typeof(item->'id') is distinct from 'number' or sid is null or sid<0 or sid=any(seen) or length(reason)>500
    or jsonb_typeof(item->'codes') is distinct from 'array'
    or coalesce(item->>'state','') not in ('ok','fault','unknown','unreported')
    or (not opening and item->>'state'<>'fault')
    or (item->>'state'='fault')<>(jsonb_array_length(item->'codes')>0)
    or (item->>'state'='unreported' and (item->>'recheck' is not null or reason<>''))
    or jsonb_array_length(item->'codes')<>(select count(distinct value) from jsonb_array_elements_text(item->'codes'))
    then raise exception 'Contrôle incomplet ou invalide'; end if;
  seen:=array_append(seen,sid);
  if sid=0 then subject_name:='Manège général'; excluded:='{}';
  else
   select name,disabled_faults into subject_name,excluded from public.sujets
    where id=sid and site_id=new.site_id and state;
   if not found then raise exception 'Sujet modifié, actualisez la page'; end if;
  end if;
  -- An omitted item is neither a positive check nor a response to an outstanding request.
  if item->>'state'='unreported' then continue; end if;
  -- Lock the displayed request before matching. A stale answer cannot consume a new request.
  request_key:=null; linked:='{}'; reused:='{}'; added:='{}';
  if opening and item->>'state'='fault' and item->>'recheck' is not null then
   select r.id,r.ticket_ids into request_key,linked from public.equipment_recheck r
    where r.site_id=new.site_id and r.equipment_id=sid and r.id::text=item->>'recheck'
      and r.check_id is null and r.cancelled_at is null
      and new.date >= (r.requested_at at time zone 'Europe/Paris')::date for update;
  end if;
  ids:='{}'; labels:='{}';
  for code_value in select jsonb_array_elements_text(item->'codes') loop
   select label into label_value from public.equipment_fault where code=code_value and code<>'inspect' and
    scope in ('both',case when sid=0 then 'site' else 'subject' end);
   if not found or code_value=any(excluded) or (code_value='other' and reason='') then
    raise exception 'Motif manquant ou indisponible'; end if;
   msg:=label_value || case when reason<>'' then ' · '||reason else '' end;
   select id into ticket from public.intervention where site_id=new.site_id and equipment_id=sid
     and fault_code=code_value and (code_value<>'other' or lower(btrim(pannes_autre))=lower(btrim(msg))) and status<>'cloturee' for update;
   if ticket is null and code_value in ('lift','up','down') then
    select i.id into ticket from public.intervention i where i.site_id=new.site_id and i.equipment_id=sid
     and i.status<>'cloturee' and ((code_value='lift' and i.fault_code in ('up','down'))
       or (code_value in ('up','down') and i.fault_code='lift'))
     order by i.reported_at,i.id limit 1 for update;
   end if;
   -- Keep exact matches first. Never overwrite a precise fault or a selected generic code.
   if ticket is null and request_key is not null and sid>0 then
    select i.id,i.description,i.fault_code,i.review_reason,i.pannes_autre into original
     from public.intervention i where i.id=any(linked) and i.site_id=new.site_id
      and i.equipment_id=sid and i.status<>'cloturee' and i.archived_reason is null
      and i.review_reason is not null and i.fault_code in ('inspect','stopped')
      and not ((item->'codes') ? i.fault_code)
     order by (i.fault_code='inspect') desc,i.id limit 1 for update;
    if found then
     begin
      update public.intervention set fault_code=code_value,pannes_autre=msg,review_reason=null,report_count=report_count+1
       where id=original.id returning id into ticket;
      insert into public.intervention_event(intervention_id,actor_user_id,kind,body,payload)
       values(ticket,new.user_id,'comment','Requalification à l’ouverture · '||msg,
        jsonb_build_object('recheck',request_key,'previous',to_jsonb(original),'code',code_value,
           'detail',msg,'equipment_id',sid,'day',new.date));
      reused:=array_append(reused,ticket);
     exception when unique_violation then
      -- A simultaneous manual classification may have taken this key.
      ticket:=null;
     end;
    end if;
   end if;
   if ticket is null then
    insert into public.intervention(site_id,reported_by,reported_at,description,sujet_ids,pannes_autre,urgent,status,equipment_id,fault_code)
     values(new.site_id,new.user_id,now(),msg,case when sid=0 then '{}'::integer[] else array[sid] end,msg,false,'signalee',sid,code_value)
     on conflict do nothing returning id into ticket;
    if ticket is null then
     select id into strict ticket from public.intervention where site_id=new.site_id and equipment_id=sid
       and fault_code=code_value and (code_value<>'other' or lower(btrim(pannes_autre))=lower(btrim(msg)))
       and status<>'cloturee' for update;
    else
     added:=array_append(added,ticket);
     insert into public.intervention_event(intervention_id,actor_user_id,kind,body) values(ticket,new.user_id,'created',msg);
    end if;
   end if;
   if not (ticket=any(reused) or ticket=any(added)) then
    update public.intervention set report_count=report_count+1 where id=ticket;
    insert into public.intervention_event(intervention_id,actor_user_id,kind,body)
     values(ticket,new.user_id,'comment','Signalé à nouveau · '||msg);
   end if;
   ids:=array_append(ids,ticket);
   labels:=array_append(labels,label_value);
  end loop;
  result:=result||jsonb_build_object('id',sid,'name',subject_name,'state',item->>'state','note',reason,
   'codes',item->'codes','tickets',ids,'requalified',reused,'created',added,'labels',labels,'disabled',excluded,'recheck',item->'recheck');
 end loop;
 if opening and (not (0=any(seen)) or exists(select 1 from public.sujets where site_id=new.site_id and state and not(id=any(seen))))
 then raise exception 'Vérifiez chaque sujet et le manège'; end if;
 insert into public.equipment_check(site_id,day,phase,user_id,results)
 values(new.site_id,new.date,case when opening then 'opening' else 'closing' end,new.user_id,result);
 return new;
end $function$;
notify pgrst,'reload schema';
