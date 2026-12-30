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
rollback;
