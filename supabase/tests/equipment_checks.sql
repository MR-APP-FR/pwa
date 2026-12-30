-- Run after migration. Mock the identity and isolate all writes in temporary tables.
begin;
create temp table sujets(id bigint,site_id int,name text,state boolean,disabled_faults text[]);
insert into sujets values(1,33,'Test',true,'{belt}');
create temp table planning(year int,month int,day int,user_id int,double_id int,site_id int,closed boolean);
insert into planning values(2026,12,30,42,null,33,false);
create temp table intervention (like public.intervention including defaults);
alter table pg_temp.intervention alter column id drop default;
alter table pg_temp.intervention alter column id add generated always as identity;
create temp table intervention_event (intervention_id bigint,actor_user_id int,kind text,body text);
create temp table equipment_check (site_id int,day date,phase text,user_id int,results jsonb);
create temp table opening_form(site_id int,date date,user_id int,equipment_report jsonb);
create temp table closing_form(like pg_temp.opening_form);

do $test$
declare src text := pg_get_functiondef('public.capture_equipment_check()'::regprocedure);
begin
 src := replace(src, 'public.current_employee_id()', '42');
 src := replace(src, 'public.', 'pg_temp.');
 src := replace(src, 'pg_temp.equipment_fault', 'public.equipment_fault');
 execute src;
end $test$;
create trigger equipment after insert or update on pg_temp.opening_form for each row execute function pg_temp.capture_equipment_check();
create trigger equipment after insert or update on pg_temp.closing_form for each row execute function pg_temp.capture_equipment_check();
do $$
declare report jsonb:='[{"id":1,"state":"fault","codes":["up","light"]},{"id":0,"state":"ok","codes":[]}]';
bad jsonb;
begin
insert into pg_temp.opening_form values(33,'2026-12-30',42,report);
update pg_temp.opening_form set equipment_report=report;
insert into pg_temp.closing_form values(33,'2026-12-30',42,'[{"id":1,"state":"fault","codes":["up"]}]');
insert into pg_temp.closing_form values(33,'2026-12-30',42,'[]');
update pg_temp.opening_form set equipment_report='[{"id":1,"state":"ok","codes":[]},{"id":0,"state":"ok","codes":[]}]';
if (select count(*) from pg_temp.equipment_check)<>4 or (select count(*) from pg_temp.intervention where status='signalee')<>2 or (select count(*) from pg_temp.intervention_event)<>3 then raise exception 'history mismatch'; end if;
foreach bad in array array['[]'::jsonb,report #- '{0}',jsonb_set(report,'{0,codes}','["belt"]'),jsonb_set(report,'{0,codes}','["other"]'),jsonb_set(report,'{0,codes}','["inspect"]'),jsonb_set(report,'{0,codes}','["unknown"]'),jsonb_set(report,'{0,id}','5')] loop
 begin
  insert into pg_temp.opening_form values(33,'2026-12-30',42,bad);
  raise exception 'accepted invalid input' using errcode='22000';
 exception when raise_exception then null;
 end;
end loop;
insert into pg_temp.closing_form values
 (33,'2026-12-30',42,'[{"id":1,"state":"fault","codes":["other"],"note":"test A"}]'),
 (33,'2026-12-30',42,'[{"id":1,"state":"fault","codes":["other"],"note":"test B"}]'),
 (33,'2026-12-30',42,'[{"id":1,"state":"fault","codes":["other"],"note":"test A"}]');
if (select count(*) from pg_temp.intervention where fault_code='other')<>2 then raise exception 'other issue grouping'; end if;
end $$;
-- Exercise the complete opening trigger on the existing isolated fixtures.
alter table pg_temp.equipment_check add column id bigint generated always as identity;
alter table pg_temp.intervention_event add column payload jsonb;
create temp table equipment_recheck(like public.equipment_recheck);
do $test$
begin
 execute replace(pg_get_functiondef('public.record_recheck()'::regprocedure),'public.','pg_temp.');
end $test$;
create trigger record_recheck after insert on pg_temp.equipment_check for each row
 when(new.phase='opening') execute function pg_temp.record_recheck();
insert into pg_temp.equipment_recheck(id,site_id,equipment_id,subject_name,prompt,requested_at,ticket_ids,cancelled_at)
 select n,33,1,'Test','Test','2026-12-29',array[1],case when n=4 then now() end from generate_series(1,4) n;
do $$
declare report jsonb:='[{"id":1,"state":"ok","codes":[]},{"id":0,"state":"ok","codes":[]}]';
begin
 insert into pg_temp.closing_form values(33,'2026-12-30',42,'[{"id":1,"state":"fault","codes":["up"],"recheck":1}]');
 insert into pg_temp.opening_form values(33,'2026-12-30',42,report),(33,'2026-12-30',42,jsonb_set(report,'{0,recheck}','4'));
 if exists(select from pg_temp.equipment_recheck where answered_at is not null) then raise exception 'stale response'; end if;
 insert into pg_temp.opening_form values(33,'2026-12-30',42,jsonb_set(report,'{0,recheck}','1')),
 (33,'2026-12-30',42,jsonb_set(report,'{0}','{"id":1,"state":"unknown","note":"inaccessible","codes":[],"recheck":2}')),
 (33,'2026-12-30',42,jsonb_set(report,'{0}','{"id":1,"state":"fault","codes":["up"],"recheck":3}')),
 (33,'2026-12-30',42,jsonb_set(report,'{0,recheck}','1'));
 if (select count(*) from pg_temp.equipment_recheck where answered_by=42 and check_id is not null)<>3
 or (select count(*) from pg_temp.intervention_event where payload ? 'recheck')<>3
 or exists(select from pg_temp.intervention where status='cloturee') then raise exception 'check history'; end if;
end $$;
-- Existing #1 is up. Keep it, reuse the legacy ticket, create only the additional failure.
insert into pg_temp.intervention(id,site_id,reported_by,reported_at,description,pannes_autre,sujet_ids,urgent,status,equipment_id,fault_code,review_reason)
 overriding system value values(542,33,41,'2026-11-29','Avion','Symptôme à préciser','{1}',true,'signalee',1,'inspect','À préciser');
insert into pg_temp.equipment_recheck(id,site_id,equipment_id,subject_name,prompt,requested_at,ticket_ids)
 select n,33,1,'Avion','Vérifier','2026-12-29',array[542] from generate_series(5,9) n;
do $$
declare report jsonb:='[{"id":1,"state":"fault","codes":["up","down","noise"],"recheck":5,"note":"Test"},{"id":0,"state":"ok","codes":[]}]';
 total int; a jsonb;
begin
 select count(*) into total from pg_temp.intervention;
 insert into pg_temp.opening_form values(33,'2026-12-30',42,report);
 select answer into strict a from pg_temp.equipment_recheck where id=5;
 if (select count(*) from pg_temp.intervention)<>total+1 or a->'requalified' is distinct from '[542]'::jsonb
 or a->'tickets'->>0 is distinct from '1' or a->'tickets'->>1 is distinct from '542'
 or jsonb_array_length(a->'created')<>1 or not exists(select from pg_temp.intervention where id=542 and fault_code='down'
 and review_reason is null and description='Avion' and urgent and reported_by=41 and reported_at='2026-11-29')
 or not exists(select from pg_temp.intervention_event where intervention_id=542 and actor_user_id=42 and payload->'previous'->>'fault_code'='inspect')
 then raise exception 'Requalification or identity lost %',a; end if;
 insert into pg_temp.opening_form values(33,'2026-12-30',42,report);
 if (select count(*) from pg_temp.intervention)<>total+1 then raise exception 'duplicate'; end if;
 update pg_temp.intervention set fault_code='stopped',review_reason='À préciser' where id=542;
 insert into pg_temp.opening_form values(33,'2026-12-30',42,jsonb_set(jsonb_set(report,'{0,recheck}','6'),'{0,codes}','["up"]'));
 if not exists(select from pg_temp.intervention where id=542 and fault_code='stopped') then raise exception 'existing match overwritten'; end if;
 insert into pg_temp.opening_form values(33,'2026-12-30',42,jsonb_set(jsonb_set(report,'{0,recheck}','7'),'{0,codes}','["down"]'));
 if (select count(*) from pg_temp.intervention)<>total+1 or not exists(select from pg_temp.intervention where id=542 and fault_code='down' and review_reason is null)
 then raise exception 'single requalification failed'; end if;
 update pg_temp.intervention set fault_code='inspect',review_reason='À préciser' where id=542;
 update pg_temp.equipment_recheck set cancelled_at=now() where id=8;
 insert into pg_temp.opening_form values(33,'2026-12-30',42,jsonb_set(jsonb_set(report,'{0,recheck}','8'),'{0,codes}','["down"]'));
 if not exists(select from pg_temp.intervention where id=542 and fault_code='inspect') then raise exception 'cancelled'; end if;
end $$;
do $$
declare blank jsonb:='[{"id":1,"state":"unreported","codes":[]},{"id":0,"state":"unreported","codes":[]}]'; n int; old_count int;
begin
 select count(*) into n from pg_temp.intervention;
 select report_count into old_count from pg_temp.intervention where id=1;
 insert into pg_temp.opening_form values(33,'2026-12-30',42,blank);
 if (select results from pg_temp.equipment_check order by id desc limit 1)<>'[]'::jsonb
 or exists(select from pg_temp.equipment_recheck where id=9 and answered_at is not null)
 then raise exception 'false confirmation'; end if;
 insert into pg_temp.opening_form values(33,'2026-12-30',42,jsonb_set(blank,'{0}','{"id":1,"state":"fault","codes":["lift"]}'));
 if (select count(*) from pg_temp.intervention)<>n or (select report_count from pg_temp.intervention where id=1)<>old_count+1
 then raise exception 'lift duplication or counter'; end if;
end $$;
-- Bon Marché example with a neutral lift report and no existing directional ticket.
do $$
declare n int;
begin
 update pg_temp.intervention set status='cloturee' where fault_code in ('up','down');
 select count(*) into n from pg_temp.intervention;
 insert into pg_temp.opening_form values(33,'2026-12-30',42,'[{"id":1,"state":"fault","codes":["lift"],"recheck":9},{"id":0,"state":"unreported","codes":[]}]');
 if (select count(*) from pg_temp.intervention)<>n or not exists(select from pg_temp.intervention where id=542 and fault_code='lift' and review_reason is null)
 or not exists(select from pg_temp.equipment_recheck where id=9 and answer->'requalified'='[542]'::jsonb) then raise exception 'lift reclassification'; end if;
end $$;
rollback;
