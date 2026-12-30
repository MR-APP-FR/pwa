-- Legacy forms without equipment_report continue to work during staggered rollout.
create table public.equipment_fault (
 code text primary key, scope text not null check(scope in ('subject','site','both')),
 label text not null, label_en text not null, position int generated always as identity
);
insert into public.equipment_fault(code,scope,label,label_en) values
 ('up','subject','Élévateur · ne monte pas','Lift does not go up'),
 ('down','subject','Élévateur · ne descend pas','Lift does not go down'),
 ('motion','subject','Balancement / mouvement bloqué','Rocking / movement blocked'),
 ('light','both','Lumière en panne','Light not working'),
 ('cover','subject','Cabochon cassé ou absent','Broken or missing light cover'),
 ('wheel','subject','Volant cassé ou absent','Broken or missing steering wheel'),
 ('handle','subject','Guidon cassé ou absent','Broken or missing handlebar'),
 ('belt','subject','Ceinture abîmée ou absente','Damaged or missing belt'),
 ('noise','both','Bruit inhabituel','Unusual noise'),
 ('part','both','Pièce cassée ou manquante','Broken or missing part'),
 ('rotation','site','Rotation arrêtée','Ride stopped'),
 ('speed','site','Vitesse anormale','Abnormal speed'),
 ('timer','site','Minuterie','Timer'),
 ('music','site','Musique','Music'),
 ('pompon','site','Pompon','Tassel'),
 ('curtain','site','Rideau / bâche','Curtain / cover'),
 ('door','site','Porte / serrure','Door / lock'),
 ('power','site','Électricité','Power'),
 ('structure','site','Structure','Structure'),
 ('other','both','Autre problème technique','Other technical issue');
alter table public.sujets add column disabled_faults text[] not null default '{}'
 check (not ('other'=any(disabled_faults)) and array_position(disabled_faults,null) is null);
drop policy if exists "sujets employee insert own site" on public.sujets;
create policy sujets_admin_insert on public.sujets for insert to authenticated with check(public.is_admin());
alter table public.intervention add column fault_code text references public.equipment_fault(code),
 add column equipment_id integer;
-- Zero is reserved for the whole site. Preserve historical ticket descriptions and subject IDs.
update public.intervention set fault_code=case id when 617 then 'up' when 616 then 'motion' else 'light' end,
 equipment_id=case id when 617 then 38 when 616 then 39 else 0 end
 where site_id=33 and status <> 'cloturee' and
 (id,description) in ((617,'Monte pas'),(616,'Bouge pas'),(614,'Pas de lumière'));
-- Keep a snapshot even when a subject is later renamed or removed in the CRM.
create table public.equipment_config_event (
 id bigint generated always as identity primary key,
 actor uuid default auth.uid(), created_at timestamptz not null default now(),
 before_row jsonb, after_row jsonb
);
alter table public.equipment_config_event enable row level security;
revoke all on public.equipment_config_event from anon, authenticated;
grant select on public.equipment_config_event to authenticated;
create policy config_read on public.equipment_config_event for select to authenticated using(public.is_admin());
create function public.audit_equipment_config() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if tg_op <> 'UPDATE' or old is distinct from new then
  insert into public.equipment_config_event(before_row,after_row) values(to_jsonb(old),to_jsonb(new));
 end if;
 return null;
end $$;
revoke all on function public.audit_equipment_config() from public,anon,authenticated;
create trigger equipment_config after insert or update or delete on public.sujets
 for each row execute function public.audit_equipment_config();

-- Only exact, reviewed non-equipment entries are archived. No deletion.
update public.sujets set state=false where state and (id,name) in
 ((206,'Un Rideau s’est cassé'),(210,'Manege'),(209,'Manege'),(207,'Le manège fait du bruit'),
  (205,'Le manège grince beaucoup'),(194,'Manège grince'),(196,'Non'),
  (204,'je ne c pas si corail et venu hier c’est pas moi qui a travailler'),
  (200,'L’attache d’une des toupies est cassé.'));
create unique index intervention_open_fault on public.intervention(site_id,equipment_id,fault_code)
 where status <> 'cloturee' and fault_code is not null;
alter table public.opening_form add column equipment_report jsonb;
alter table public.closing_form add column equipment_report jsonb;
create table public.equipment_check (
 id bigint generated always as identity primary key,
 site_id integer not null references public.site(id), day date not null,
 phase text not null, user_id integer not null references public."user"(id),
 created_at timestamptz not null default now(), results jsonb not null
);
create index equipment_check_site_day on public.equipment_check(site_id,day desc);
alter table public.equipment_check enable row level security;
alter table public.equipment_fault enable row level security;
revoke all on public.equipment_check,public.equipment_fault from anon, authenticated;
grant select on public.equipment_check,public.equipment_fault to authenticated;
create policy faults_read on public.equipment_fault for select to authenticated using(true);
create policy checks_read on public.equipment_check for select to authenticated
 using (public.is_admin() or user_id=public.current_employee_id());

create function public.capture_equipment_check() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
 opening boolean := tg_table_name='opening_form';
 payload jsonb := new.equipment_report;
 item jsonb; sid int; subject_name text; excluded text[]; seen int[]:='{}';
 code_value text; reason text; label_value text; ticket bigint; ids bigint[]; labels text[];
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
    or coalesce(item->>'state','') not in ('ok','fault','unknown')
    or (not opening and item->>'state'<>'fault')
    or (item->>'state'='fault')<>(jsonb_array_length(item->'codes')>0)
    or (item->>'state'='unknown' and reason='')
    or jsonb_array_length(item->'codes')<>(select count(distinct value) from jsonb_array_elements_text(item->'codes'))
    then raise exception 'Contrôle incomplet ou invalide'; end if;
  seen:=array_append(seen,sid);
  if sid=0 then subject_name:='Manège général'; excluded:='{}';
  else
   select name,disabled_faults into subject_name,excluded from public.sujets
    where id=sid and site_id=new.site_id and state;
   if not found then raise exception 'Sujet modifié, actualisez la page'; end if;
  end if;
  ids:='{}'; labels:='{}';
  for code_value in select jsonb_array_elements_text(item->'codes') loop
   select label into label_value from public.equipment_fault where code=code_value and
    scope in ('both',case when sid=0 then 'site' else 'subject' end);
   if not found or code_value=any(excluded) or (code_value='other' and reason='') then
    raise exception 'Motif manquant ou indisponible'; end if;
   msg:=label_value || case when reason<>'' then ' · '||reason else '' end;
   select id into ticket from public.intervention where site_id=new.site_id and equipment_id=sid
     and fault_code=code_value and status<>'cloturee' for update;
   if ticket is null then
    insert into public.intervention(site_id,reported_by,reported_at,description,sujet_ids,pannes_autre,urgent,status,equipment_id,fault_code)
     values(new.site_id,new.user_id,now(),msg,case when sid=0 then '{}'::integer[] else array[sid] end,msg,false,'signalee',sid,code_value)
     returning id into ticket;
    insert into public.intervention_event(intervention_id,actor_user_id,kind,body) values(ticket,new.user_id,'created',msg);
   else
    insert into public.intervention_event(intervention_id,actor_user_id,kind,body)
     values(ticket,new.user_id,'comment','Signalé à nouveau · '||msg);
   end if;
   ids:=array_append(ids,ticket);
   labels:=array_append(labels,label_value);
  end loop;
  result:=result||jsonb_build_object('id',sid,'name',subject_name,'state',item->>'state','note',reason,
   'codes',item->'codes','tickets',ids,'labels',labels,'disabled',excluded);
 end loop;
 if opening and (not (0=any(seen)) or exists(select 1 from public.sujets where site_id=new.site_id and state and not(id=any(seen))))
 then raise exception 'Vérifiez chaque sujet et le manège'; end if;
 insert into public.equipment_check(site_id,day,phase,user_id,results)
 values(new.site_id,new.date,case when opening then 'opening' else 'closing' end,new.user_id,result);
 return new;
end $$;
revoke execute on function public.capture_equipment_check() from public, anon, authenticated;
create trigger opening_equipment after insert or update of equipment_report on public.opening_form
 for each row execute function public.capture_equipment_check();
create trigger closing_equipment after insert or update of equipment_report on public.closing_form
 for each row execute function public.capture_equipment_check();

-- Older PWA clients must not close or replace structured faults.
do $$
declare src text;
begin
 src:=pg_get_functiondef('public.create_intervention_from_panne()'::regprocedure);
 if position('WHERE i.site_id = NEW.site_id' in src)=0 then raise exception 'Legacy trigger changed'; end if;
 execute replace(src,'WHERE i.site_id = NEW.site_id','WHERE i.fault_code IS NULL AND i.site_id = NEW.site_id');
 src:=pg_get_functiondef('public.resolve_pannes_from_opening(integer,date,bigint[])'::regprocedure);
 if position('WHERE i.id = ANY (p_intervention_ids)' in src)=0 then raise exception 'Legacy resolver changed'; end if;
 execute replace(src,'WHERE i.id = ANY (p_intervention_ids)','WHERE i.fault_code IS NULL AND i.id = ANY (p_intervention_ids)');
end $$;
notify pgrst,'reload schema';

create function public.open_equipment_faults(p_site_id int,p_date date)
returns table(equipment_id int,code text,description text)
language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
 perform public.assert_employee_on_site_mission(p_site_id,p_date);
 return query select coalesce(i.equipment_id,i.sujet_ids[1],0),i.fault_code,i.description
 from public.intervention i where i.site_id=p_site_id and i.status<>'cloturee'
 and (i.fault_code is not null or i.daily_info_id is not null);
end $$;
revoke all on function public.open_equipment_faults(int,date) from public,anon;
grant execute on function public.open_equipment_faults(int,date) to authenticated;
