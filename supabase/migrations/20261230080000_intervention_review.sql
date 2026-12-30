-- Exact inventory at review, checked against original descriptions. Never create past inspections.
alter table public.intervention add column review_reason text, add column archived_reason text;
insert into public.equipment_fault(code,scope,label,label_en) values
 ('leak','both','Fuite de liquide','Fluid leak'),
 ('loose','both','Fixation desserrée ou instable','Loose or unstable mounting'),
 ('impact','both','Frottement ou choc anormal','Abnormal rubbing or collision'),
 ('sign','site','Pancarte manquante ou abîmée','Missing or damaged sign'),
 ('fastener','both','Attache cassée ou manquante','Broken or missing fastener'),
 ('stopped','subject','Sujet sans fonctionnement','Item not working'),
 ('inspect','both','Symptôme à préciser','Symptom not specified');

-- Keep the diagnostic placeholder for imports only. Collect observable symptoms on new checks.
do $$
declare src text:=pg_get_functiondef('public.capture_equipment_check()'::regprocedure);
begin
 if position('where code=code_value and' in src)=0 then raise exception 'Unexpected inspection function'; end if;
 execute replace(src,'where code=code_value and','where code=code_value and code<>''inspect'' and');
end $$;

create temp table review_map(id bigint primary key,site int,subject int,code text,digest text,detail text,review text) on commit drop;
insert into review_map values
 (102,19,0,'loose','696bc642f7c6d8d9fbe079c399169bbb','Deux chevaux à fixer','Localiser les deux chevaux'),
 (107,27,90,'inspect','97b404bb5424c335176fddb870f8f064',null,'Symptôme à préciser'),
 (214,27,0,'door','ad352e99d64fe0295d77e041a2f40288','Porte de caisse difficile à fermer',null),
 (255,27,84,'wheel','4d3c73040accd2f04550afc146f0cddd','Volant qui se détache',null),
 (273,36,18,'inspect','655bcf4877fb00ede93d027fc35bd4f7',null,'Symptôme à préciser'),
 (274,36,19,'inspect','74a1c1a842e1cb36a27e583cf9ed4e49',null,'Symptôme à préciser'),
 (454,37,13,'stopped','15851dad6acbe764edaa50f0f8528e5a',null,'Fonction défaillante à préciser'),
 (489,27,91,'inspect','f2dc9cbcae7f34b14331a0a4ee2bb880',null,'Symptôme à préciser'),
 (490,27,84,'inspect','12da3886fefafd6e458b8c1d3f3ac2c4',null,'Symptôme à préciser'),
 (494,301,202,'inspect','daeb38f1b243377d21a0885d0ea8dc7c','Ampoules signalées','Localisation et défaut à préciser'),
 (499,37,0,'sign','27f72cd12dd9483609aed03cb9a53d9c','Pancarte « sujet en panne » manquante',null),
 (513,204,0,'light','c8251adbcb6dcf26a1d094a3e377e422','Éclairage partiel du manège',null),
 (516,19,0,'fastener','e8977a5ff549ae133e8986e4c50d98a4','Attache d’une toupie cassée','Identifier la toupie'),
 (517,27,91,'stopped','c3bc3a2f3c16e343059b28706e5bea56','Batterie signalée hors service','Confirmer le sujet Batterie'),
 (542,33,37,'inspect','262cfe30705c9d4f3cae73a066ee3c87',null,'Symptôme à préciser'),
 (550,28,76,'leak','316debe74f14f5f3fa27a6124e30fd1e','Huile qui coule',null),
 (551,28,76,'stopped','aac438db0150bd8e35a0d8f059858dd8',null,'Vérifier le lien avec la fuite'),
 (557,32,51,'light','6ac84164224187b7ef398127f34fed8e','Éclairage avant de l’avion',null),
 (584,24,94,'inspect','d6b26b23bd3d936012335f8a3a48b1b9',null,'Symptôme à préciser'),
 (585,24,96,'inspect','455054e226af6ef487f9bbbb79427cb0',null,'Symptôme à préciser'),
 (590,28,82,'impact','896481a269960931ec7dda48cdbbe7db','Moto instable, choc contre le camion de pompier signalé dans la fiche du 15/12',null),
 (602,206,208,'up','b61e6e57d62039f38cc7f1cfb7260625',null,null),
 (603,23,107,'part','327aea08b43c2c4635ad69e128dedc27','Phare tombé',null),
 (610,18,0,'inspect','15851dad6acbe764edaa50f0f8528e5a','Signalement sans équipement, même fiche que #611 et #612','Vérifier si panne distincte'),
 (611,18,128,'stopped','15851dad6acbe764edaa50f0f8528e5a',null,'Fonction défaillante à préciser'),
 (612,18,135,'stopped','15851dad6acbe764edaa50f0f8528e5a',null,'Fonction défaillante à préciser'),
 (618,19,0,'music','24975df78eff30d69ff80c5c43e5369e',null,null),
 (619,24,0,'pompon','3d3d6d260a1ff300f6e4fd681104ade0','Corde du Mickey bloquée en haut',null),
 (622,26,0,'timer','7a2c1fbaef2ea443c9248a11bc83861f',null,null),
 (623,287,0,'timer','3873479842e16483676607e3a7518962',null,null),
 (626,206,208,'stopped','7077d95b93a22530ca1add824111327c',null,'Vérifier le lien avec l’élévateur');

-- Ignore changed/closed tickets. Abort rather than partially split a group.
create temp table source_tickets on commit drop as
 select i.* from public.intervention i join review_map m on m.id=i.id and i.site_id=m.site
 and md5(i.description)=m.digest where i.status='signalee' and i.fault_code is null
 and (m.subject=0 or exists(select from public.sujets s where s.site_id=i.site_id and s.id=m.subject and s.state));
do $$ begin
 if exists(select from public.intervention where id in(255,557) and status='signalee' and fault_code is null
 and id not in (select id from source_tickets)) then raise exception 'Review changed split sources'; end if;
end $$;

-- Snapshot original text and equipment before normalising the maintenance display.
insert into public.intervention_event(intervention_id,kind,body,payload)
 select i.id,'comment','Reprise · '||f.label||' · Texte initial : '||i.description,
 jsonb_build_object('source','legacy_review','previous_subjects',i.sujet_ids,
 'original_detail',i.pannes_autre,'equipment_id',m.subject,'code',m.code)
 from source_tickets i join review_map m on m.id=i.id join public.equipment_fault f on f.code=m.code;
update public.intervention i set equipment_id=m.subject, fault_code=m.code, review_reason=m.review,
 sujet_ids=case when m.subject=0 then '{}'::integer[] else array[m.subject] end,
 pannes_autre=f.label||case when m.detail is not null then ' · '||m.detail
 when m.code='timer' then ' · '||i.description else '' end
from review_map m join public.equipment_fault f on f.code=m.code
where i.id=m.id and i.id in(select id from source_tickets);

-- Add historical components without re-notifying staff. DDL and data are atomic.
do $$
declare saved text:=pg_get_functiondef('public.notify_inter_panne_created()'::regprocedure);
begin
 if exists(select from source_tickets where id in (255,557)) then
  if position('BEGIN' in saved)=0 then raise exception 'Notification function changed'; end if;
  execute regexp_replace(saved,'BEGIN','BEGIN IF NEW.fault_code IS NOT NULL AND NEW.reported_at < now() AND NEW.site_id in (27,32) THEN RETURN NEW; END IF;');
  with components(source,subject,code,detail) as (values
   (255,91,'down','Descente intermittente du sujet Batterie'),
   (557,50,'light','Lumière du tracteur'),
   (557,49,'light','Lumière du camion de pompier')),
  created as (
    insert into public.intervention(site_id,reported_by,reported_at,description,pannes_autre,sujet_ids,urgent,status,equipment_id,fault_code)
     select i.site_id,i.reported_by,i.reported_at,c.detail,f.label||' · '||c.detail,array[c.subject],i.urgent,'signalee',c.subject,c.code
     from components c join source_tickets i on i.id=c.source join public.equipment_fault f on f.code=c.code
     join public.sujets s on s.site_id=i.site_id and s.id=c.subject and s.state
     returning id,equipment_id
  )
  insert into public.intervention_event(intervention_id,kind,body,payload)
   select t.id,'comment','Extrait du signalement #'||c.source||' · '||i.description,
    jsonb_build_object('source_ticket',c.source,'source','legacy_review')
    from created t join components c on c.subject=t.equipment_id join source_tickets i on i.id=c.source;
  if not found then raise exception 'Missing historical components'; end if;
  execute saved;
 end if;
end $$;

-- Reversible removal from maintenance. Never erase the original daily form.
with archived as (
 update public.intervention set status='cloturee', archived_reason=case id when 625 then 'RAS' when 627 then 'Écart de caisse' else 'Même porte que #214' end
 where status='signalee' and fault_code is null and active_visit_id is null and scheduled_at is null and assignee_user_id is null
 and ((id=625 and md5(description)='1c28067048213d48f168efc6d6685406')
 or (id=627 and md5(description)='2998c80a4cf8cbb4d6d186a94a76f5d8')
 or (id=196 and md5(description)='24c45ba6e38cb69393506980d0b50298' and exists(select from source_tickets where id=214)))
 returning id,archived_reason
)
insert into public.intervention_event(intervention_id,kind,body,payload)
 select id,'comment','Archivé sans réparation · '||archived_reason,jsonb_build_object('source','legacy_review','old_status','signalee') from archived;
insert into public.intervention_event(intervention_id,kind,body,payload)
 select 214,'comment','Autre signalement de porte de caisse · #196',jsonb_build_object('source_ticket',196)
 where exists(select from public.intervention where id=196 and archived_reason is not null);


-- Unlike catalogued faults, two distinct free-form observations may coexist.
create unique index intervention_open_coded on public.intervention(site_id,equipment_id,fault_code)
 where status<>'cloturee' and fault_code is not null and fault_code<>'other';
create unique index intervention_open_other on public.intervention(site_id,equipment_id,lower(btrim(pannes_autre)))
 where status<>'cloturee' and fault_code='other';
drop index public.intervention_open_fault;
do $$
declare src text:=pg_get_functiondef('public.capture_equipment_check()'::regprocedure);
begin
 if position('and fault_code=code_value and status' in src)=0 then raise exception 'Unexpected ticket lookup'; end if;
 execute replace(src,'and fault_code=code_value and status',
  'and fault_code=code_value and (code_value<>''other'' or lower(btrim(pannes_autre))=lower(btrim(msg))) and status');
end $$;

-- The old site/day branch must also skip classified tickets.
do $$
declare src text:=pg_get_functiondef('public.create_intervention_from_panne()'::regprocedure);
begin
 execute replace(src,'WHERE i.daily_info_id = NEW.id','WHERE i.fault_code IS NULL AND i.archived_reason IS NULL AND i.daily_info_id = NEW.id');
end $$;

create function public.classify_intervention(p_id bigint,p_subject integer,p_code text,p_expected timestamptz,p_note text default null)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
declare t public.intervention; label_value text; subject_name text;
begin
 if public.is_admin() is not true then raise exception 'Accès refusé'; end if;
 select * into t from public.intervention where id=p_id for update;
 if not found or t.status='cloturee' or (t.fault_code is not null and t.review_reason is null) or t.archived_reason is not null or t.updated_at is distinct from p_expected then
  raise exception 'Ticket modifié ou indisponible'; end if;
 select label into label_value from public.equipment_fault where code=p_code and code<>'inspect'
 and scope in ('both',case when p_subject=0 then 'site' else 'subject' end);
 if not found or p_subject is null then raise exception 'Motif invalide'; end if;
 if length(trim(coalesce(p_note,'')))>500 or (p_code='other' and trim(coalesce(p_note,''))='') then raise exception 'Précision requise'; end if;
 if p_subject=0 then subject_name:='Manège général';
 else
  select name into subject_name from public.sujets where id=p_subject and site_id=t.site_id
    and state and not(p_code=any(disabled_faults));
  if not found then raise exception 'Sujet ou motif indisponible'; end if;
 end if;
 update public.intervention set fault_code=p_code,equipment_id=p_subject,review_reason=null,
 pannes_autre=label_value||case when trim(coalesce(p_note,''))<>'' then ' · '||trim(p_note) else '' end,
 sujet_ids=case when p_subject=0 then '{}'::integer[] else array[p_subject] end where id=p_id;
 insert into public.intervention_event(intervention_id,kind,body,payload)
 values(p_id,'comment','Classement par la direction · '||subject_name||' · '||label_value,
  jsonb_build_object('admin',auth.uid(),'previous_subjects',t.sujet_ids,'previous_reason',t.review_reason,'detail',p_note,'previous_code',t.fault_code,'previous_text',t.pannes_autre,
    'equipment_id',p_subject,'code',p_code));
end $$;
revoke all on function public.classify_intervention(bigint,integer,text,timestamptz,text) from public,anon;
grant execute on function public.classify_intervention(bigint,integer,text,timestamptz,text) to authenticated;
notify pgrst,'reload schema';
