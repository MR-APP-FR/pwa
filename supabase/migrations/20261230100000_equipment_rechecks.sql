create table public.equipment_recheck (
 id bigint generated always as identity primary key,
 site_id int not null references public.site(id), equipment_id int not null,
 subject_name text not null, prompt text not null check(length(trim(prompt)) between 1 and 300),
 requested_at timestamptz not null default now(), requested_by uuid default auth.uid(),
 ticket_ids bigint[] not null default '{}', check_id bigint references public.equipment_check(id),
 answered_at timestamptz, answered_by int, answer jsonb,
 cancelled_at timestamptz, cancelled_by uuid
);
create unique index recheck_pending on public.equipment_recheck(site_id,equipment_id)
 where check_id is null and cancelled_at is null;
alter table public.equipment_recheck enable row level security;
revoke all on public.equipment_recheck from anon,authenticated;
grant select on public.equipment_recheck to authenticated;
create policy recheck_read on public.equipment_recheck for select to authenticated using(public.is_admin());

create function public.request_recheck(p_site int,p_subject int,p_prompt text)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare subject text; r public.equipment_recheck;
begin
 if public.is_admin() is not true then raise exception 'Accès refusé'; end if;
 if p_subject=0 then subject:='Manège général';
 else select name into subject from public.sujets where id=p_subject and site_id=p_site and state;
 end if;
 if subject is null then raise exception 'Sujet indisponible'; end if;
 insert into public.equipment_recheck(site_id,equipment_id,subject_name,prompt,ticket_ids)
 values(p_site,p_subject,subject,trim(p_prompt),array(select id from public.intervention where site_id=p_site
 and equipment_id=p_subject and status<>'cloturee' order by id)) returning * into r;
 insert into public.intervention_event(intervention_id,kind,body,payload)
 select unnest(r.ticket_ids),'comment','Vérification demandée à l’ouverture · '||r.prompt,
 jsonb_build_object('recheck',r.id,'admin',r.requested_by);
end $$;

create function public.cancel_recheck(p_id bigint)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.equipment_recheck;
begin
 if public.is_admin() is not true then raise exception 'Accès refusé'; end if;
 update public.equipment_recheck set cancelled_at=now(),cancelled_by=auth.uid()
 where id=p_id and check_id is null and cancelled_at is null returning * into r;
 if not found then raise exception 'Demande déjà traitée'; end if;
 insert into public.intervention_event(intervention_id,kind,body,payload)
 select unnest(r.ticket_ids),'comment','Demande de vérification annulée',jsonb_build_object('recheck',r.id,'admin',auth.uid());
end $$;

create function public.pending_rechecks(p_site int,p_day date)
returns table(id bigint,equipment_id int,prompt text)
language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
 perform public.assert_employee_on_site_mission(p_site,p_day);
 return query select r.id,r.equipment_id,r.prompt from public.equipment_recheck r
 where r.site_id=p_site and r.check_id is null and r.cancelled_at is null
 and p_day >= (r.requested_at at time zone 'Europe/Paris')::date;
end $$;
revoke all on function public.request_recheck(int,int,text),public.cancel_recheck(bigint),public.pending_rechecks(int,date) from public,anon;
grant execute on function public.request_recheck(int,int,text),public.cancel_recheck(bigint),public.pending_rechecks(int,date) to authenticated;

-- Only an answer carrying the displayed request ID can consume it.
do $$
declare src text:=pg_get_functiondef('public.capture_equipment_check()'::regprocedure);
begin
 if position('''disabled'',excluded' in src)=0 then raise exception 'Unexpected inspection function'; end if;
 execute replace(src,'''disabled'',excluded','''disabled'',excluded,''recheck'',item->''recheck''');
end $$;
create function public.record_recheck() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare a jsonb; r public.equipment_recheck; summary text;
begin
 for a in select value from jsonb_array_elements(new.results) where value->>'recheck' is not null loop
  update public.equipment_recheck set answered_at=now(),answered_by=new.user_id,check_id=new.id,answer=a
   where id::text=a->>'recheck' and site_id=new.site_id and equipment_id=(a->>'id')::int
   and check_id is null and cancelled_at is null and new.day>=(requested_at at time zone 'Europe/Paris')::date
   returning * into r;
  if not found then continue; end if;
  summary:=case a->>'state' when 'ok' then 'OK · validation direction requise'
   when 'unknown' then 'Impossible à vérifier' else (select string_agg(value,', ') from jsonb_array_elements_text(a->'labels')) end;
  insert into public.intervention_event(intervention_id,actor_user_id,kind,body,payload)
   select t.id,new.user_id,'comment','Contre-vérification · '||summary||coalesce(' · '||nullif(a->>'note',''),''),
    jsonb_build_object('recheck',r.id,'check',new.id,'result',a)
   from public.intervention t where t.id=any(r.ticket_ids) and t.site_id=new.site_id;
 end loop;
 return new;
end $$;
revoke all on function public.record_recheck() from public,anon,authenticated;
create trigger record_recheck after insert on public.equipment_check for each row
 when(new.phase='opening') execute function public.record_recheck();

-- Sevran: redundant generic text on the same form as two specific entries.
with archived as (
 update public.intervention i set archived_reason='Même formulaire que #611 et #612',status='cloturee'
 where id=610 and site_id=18 and daily_info_id=2596 and equipment_id=0 and description='En panne'
 and status='signalee' and fault_code='inspect' and assignee_user_id is null and scheduled_at is null and active_visit_id is null
 and (select count(*) from public.intervention where (id,equipment_id) in ((611,128),(612,135))
 and site_id=18 and daily_info_id=2596 and status<>'cloturee' and description='En panne')=2 returning id
)
insert into public.intervention_event(intervention_id,kind,body,payload)
 select unnest(array[610,611,612]),'comment','Doublon général #610 archivé · sujets conservés #611 et #612',
 jsonb_build_object('source',2596,'archived',id) from archived;

with prompts(site,subject,question) as (values
 (19,0,'Précisez lesquels des deux chevaux nécessitent une fixation et quelle toupie a une attache cassée. Indiquez leur emplacement en commentaire.'),
 (27,90,'Quel défaut observez-vous sur le cochon ? Précisez le mouvement concerné.'),
 (36,18,'Quel défaut observez-vous sur l’avion ?'),
 (36,19,'Quel défaut observez-vous sur la moto rouge ?'),
 (37,13,'La baleine bleue fonctionne-t-elle ? Précisez le défaut observé.'),
 (27,91,'Précisez si la Batterie est à l’arrêt ou si la descente est intermittente.'),
 (27,84,'Le volant de la baleine est-il toujours desserré ? Signalez aussi tout autre défaut.'),
 (301,202,'Quelles ampoules sont concernées ? Précisez leur emplacement et le défaut.'),
 (33,37,'Quel défaut observez-vous sur cet avion ? Précisez le mouvement concerné.'),
 (28,76,'Une fuite d’huile et une panne ont été signalées sur le Nautilus. Indiquez ce qui reste visible sans le mettre en marche.'),
 (24,94,'Quel défaut observez-vous sur la soucoupe ?'),
 (24,96,'Quel défaut observez-vous sur l’hélicoptère bleu ?'),
 (18,128,'Quelle fonction de Dingo est en panne ?'),
 (18,135,'Quelle fonction du bateau pirate est en panne ?'),
 (206,208,'L’avion ne monte-t-il toujours pas ? Précisez si un autre défaut est visible.')
), requests as (
 insert into public.equipment_recheck(site_id,equipment_id,subject_name,prompt,ticket_ids)
 select p.site,p.subject,coalesce(s.name,'Manège général'),p.question,array_agg(i.id order by i.id)
 from prompts p join public.intervention i on i.site_id=p.site and i.equipment_id=p.subject and i.status<>'cloturee'
 left join public.sujets s on s.site_id=p.site and s.id=p.subject and s.state
 where (p.subject=0 or s.id is not null) and i.id in (102,107,273,274,454,489,490,494,516,517,542,551,584,585,611,612,626,550,602,634,255)
 group by p.site,p.subject,s.name,p.question having bool_or(i.review_reason is not null) returning *
)
insert into public.intervention_event(intervention_id,kind,body,payload)
 select unnest(ticket_ids),'comment','Vérification demandée à l’ouverture · '||prompt,
 jsonb_build_object('recheck',id,'related',ticket_ids,'source','legacy_review') from requests;
notify pgrst,'reload schema';
