-- Test psql sur une base locale vide uniquement.
\set ON_ERROR_STOP on
begin;
-- Base locale jetable uniquement. Charger ensuite les deux migrations de caisse et les assertions ci-dessous.
create role anon;
create role authenticated;
create schema auth;
create table auth.users(id uuid primary key,email text);
insert into auth.users values ('12345678-0000-0000-0000-000000000001','byron@test.invalid');
create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create function public.is_admin() returns boolean language sql as $$select current_setting('test.admin',true)::boolean$$;
create table public.site(id integer primary key,name text,statut text);
create table public."user"(id integer primary key,fullname text);
create table public.planning(site_id int,year int,month int,day int,user_id int,double_id int,closed boolean);
create table public.opening_form(feuilles_de_jour text not null);
create table public.closing_form(id bigint generated always as identity,site_id int,date date,user_id int,
  recette_totale numeric, carte_bleue numeric, paye_jour numeric,paye_double numeric,paye_manquante_recuperee numeric,
  frais numeric,confiserie numeric,nb_enfants int,unique(site_id,date));
create table public.data(site_id int,year int,month int,day int,total int,cb int,confiserie int,enfants int,
  manual_override boolean not null default false,unique(year,month,day,site_id));
\ir ../migrations/20261230070000_gre_optional_daily_sheets_esp_sumup.sql
\ir ../migrations/20261230090000_gre_cash_controls.sql
create trigger sync_closing_form_to_data after insert or update on public.closing_form
  for each row execute function public.sync_closing_form_to_data();
set test.uid='12345678-0000-0000-0000-000000000001';
set test.admin='true';
insert into public.site values(33,'Bon Marché','actif'),(20,'Rosny','actif');
insert into public."user" values(8,'Anna');
insert into public.closing_form(site_id,date,user_id,recette_totale,carte_bleue,esp_sumup,paye_jour,paye_double,paye_manquante_recuperee,frais,confiserie,nb_enfants)
values (33,'2025-11-28',8,1011,710,101,70,10,5,15,20,332),
 (33,'2025-10-28',8,127.65,97.52,null,null,null,null,null,0,45),
 (33,'2025-11-29',8,424,200,21,100,null,null,null,0,175),
 (20,'2025-11-26',8,123,50,0,null,null,null,null,0,30);
insert into public.planning values(33,2025,11,24,8,null,false),(33,2025,11,25,8,null,true);

set role authenticated;
do $$
declare
  a jsonb; b jsonb; v jsonb; ev bigint; second bigint;
  key uuid := gen_random_uuid();
begin
  perform set_config('test.admin','false',true);
  begin
    perform public.get_cash_controls(33,null,false);
    raise exception 'unauthorized read';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_cash_control(33,'2025-11-28',null,key,0,0,null);
    raise exception 'unauthorized control';
  exception when insufficient_privilege then null; end;
  perform set_config('test.admin','true',true);
  begin
    perform * from public.cash_control_state;
    raise exception 'direct access';
  exception when insufficient_privilege then null; end;
  a := public.get_cash_controls(33,null,false);
  assert jsonb_array_length(a)=3 and a#>>'{0,amounts,cash}'='30.13';
  b := public.get_cash_controls(null,'2025-11-01',true);
  assert jsonb_array_length(b)=4 and b#>>'{0,status}'='missing';
  perform public.save_cash_control(33,'2025-10-28',a#>'{0,version}',gen_random_uuid(),30.13,97.52,null);
  assert public.get_cash_controls(null,null,true)='[]'::jsonb;
  v := a#>'{1,version}';
  begin
    perform public.save_cash_control(33,'2025-11-28',v,key,-1,710,101);
    raise exception 'negative cash';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_cash_control(33,'2025-11-28',v,key,101,710,10.333);
    raise exception 'invalid cents';
  exception when invalid_parameter_value then null; end;
  ev := public.save_cash_control(33,'2025-11-28',v,key,101,710,101);
  assert public.save_cash_control(33,'2025-11-28',v,key,101,710,101)=ev;
  begin
    perform public.save_cash_control(33,'2025-11-28',v,gen_random_uuid(),301,710,101);
    raise exception 'stale version';
  exception when serialization_failure then null; end;
  b := public.get_cash_controls(null,null,true);
  assert jsonb_array_length(b)=1 and b#>>'{0,ledgerTotal}'='911' and b#>>'{0,status}'='done';
  assert b#>>'{0,events,0,before,total}'='1011' and b#>>'{0,events,0,author}'='byron';
  second := public.save_cash_control(33,'2025-11-28',b#>'{0,version}',gen_random_uuid(),101,710,45.70);
  perform public.read_cash_control_events(array[ev,second]);
  b := public.get_cash_controls(null,null,true);
  assert jsonb_array_length(b#>'{0,events}')=2 and b#>>'{0,ledgerTotal}'='911'
    and b#>>'{0,events,0,seen}'='true' and (b#>>'{0,amounts,sumup}')::numeric=45.7;
  perform set_config('test.uid',gen_random_uuid()::text,true);
  assert public.get_cash_controls(33,null,true)#>>'{0,events,0,seen}'='false';
end $$;
reset role;
do $$
declare v jsonb;
begin
  assert (select recette_totale from public.closing_form where date='2025-11-28')=1011;
  update public.closing_form set recette_totale=1200 where date='2025-11-28';
  assert (select total=911 and enfants=332 and confiserie=20 and manual_override
    from public.data where year=2025 and month=11 and day=28);
  assert public.get_cash_controls(33,null,true)#>>'{0,status}'='pending';
  update public.data set total=400 where day=29;
  v := public.get_cash_controls(33,null,false)->2;
  assert (v#>>'{amounts,cash}')::numeric=100;
  perform public.save_cash_control(33,'2025-11-29',v->'version',gen_random_uuid(),125.50,200,21);
  assert (select total=426 from public.data where day=29);
  assert (public.get_cash_controls(33,null,false)#>>'{2,amounts,cash}')::numeric=125.50;
end $$;

\ir ../migrations/20261230131537_cash_control_start_2027.sql
insert into public.closing_form(site_id,date,user_id,recette_totale,carte_bleue,esp_sumup)
values (33,'2026-12-31',8,350,100,10),(33,'2027-01-01',8,400,200,25);
set role authenticated;
do $$
declare
  v jsonb;
  jan jsonb;
begin
  assert public.get_cash_controls(null,'2026-12-01',true)='[]'::jsonb;
  assert public.get_cash_controls(null,null,true)='[]'::jsonb;
  assert not exists (select from jsonb_array_elements(public.get_cash_controls(33,null,false)) d
    where (d->>'date')::date < date '2027-01-01');
  begin
    perform public.save_cash_control(33,'2026-12-31',null,gen_random_uuid(),250,100,10);
    raise exception 'old control accepted';
  exception when invalid_parameter_value then null; end;
  jan := public.get_cash_controls(33,'2027-01-01',true);
  if (now() at time zone 'Europe/Paris')::date >= date '2027-01-01' then
    assert jsonb_array_length(jan)=1 and jan#>>'{0,status}'='pending';
    v := jan#>'{0,version}';
    perform public.save_cash_control(33,'2027-01-01',v,gen_random_uuid(),150,200,25);
    assert public.get_cash_controls(33,null,false)#>>'{0,status}'='done';
    assert public.get_cash_controls(null,null,true)#>>'{0,date}'='2027-01-01';
  else
    assert jan='[]'::jsonb;
  end if;
end $$;
reset role;
do $$
begin
  assert (select total=350 from public.data where site_id=33 and year=2026 and month=12 and day=31);
  assert not exists (select from public.cash_control_event where day='2026-12-31');
end $$;
rollback;
