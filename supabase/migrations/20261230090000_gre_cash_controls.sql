-- Après 20261230070000. Aucune reprise, aucune modification des feuilles de jour.
create table public.cash_control_event (
  id bigint generated always as identity primary key,
  site_id integer not null references public.site(id),
  day date not null,
  actor uuid not null,
  author text not null,
  recorded_at timestamptz not null default clock_timestamp(),
  request_id uuid not null unique,
  declaration jsonb not null,
  before_amounts jsonb not null,
  after_amounts jsonb not null,
  ledger_after jsonb not null,
  changed boolean generated always as (before_amounts <> after_amounts) stored
);
create index cash_control_by_day on public.cash_control_event(site_id, day, id desc);
create index cash_control_changes on public.cash_control_event(id desc) where changed;

create table public.cash_control_read (
  event_id bigint not null references public.cash_control_event(id),
  reader uuid not null,
  seen_at timestamptz not null default now(),
  primary key(event_id, reader)
);
alter table public.cash_control_event enable row level security;
alter table public.cash_control_read enable row level security;
-- L'accès passe exclusivement par les trois RPC d'administration.
revoke all on public.cash_control_event, public.cash_control_read from public, anon, authenticated;

-- L'état relu sous verrou doit être celui que l'administrateur a vu.
-- Garder les centimes des fiches et des contrôles malgré les entiers de data.
create view public.cash_control_state as
with base as (
  select c.site_id, c.date as day, u.fullname as employee,
    jsonb_build_object('id',c.id,'employee',c.user_id,'total',c.recette_totale,
      'cb',coalesce(c.carte_bleue,0),'sumup',c.esp_sumup,'out',x.expenses) as declaration,
    case when d.site_id is not null then
      jsonb_build_object('total',d.total,'cb',d.cb,'sumup',d.esp_sumup,'manual',d.manual_override)
    end as ledger,
    c.recette_totale as declared_total, coalesce(c.carte_bleue,0) as declared_cb,
    d.total, coalesce(d.cb,0) as cb, d.esp_sumup, d.manual_override, x.expenses,
    prev.id as last_id, prev.after_amounts, prev.ledger_after, prev.declaration as previous_declaration,
    coalesce(p.closed,false) as closed
  from public.closing_form c
  cross join lateral (select coalesce(c.paye_jour,0) + coalesce(c.paye_double,0)
    + coalesce(c.paye_manquante_recuperee,0) + coalesce(c.frais,0) as expenses) x
  left join public."user" u on u.id=c.user_id
  left join public.data d on d.site_id=c.site_id and d.year=extract(year from c.date)::int
    and d.month=extract(month from c.date)::int and d.day=extract(day from c.date)::int
  left join public.planning p on p.site_id=c.site_id and p.year=extract(year from c.date)::int
    and p.month=extract(month from c.date)::int and p.day=extract(day from c.date)::int
  left join lateral (
    select * from public.cash_control_event e where e.site_id=c.site_id and e.day=c.date
    order by e.id desc limit 1
  ) prev on true
), amounts as (
  select *,
    case when ledger=ledger_after and (declaration=previous_declaration or manual_override) then (after_amounts->>'total')::numeric
         when not manual_override and round(declared_total)=total then declared_total
         else total end as retained_total,
    case when ledger=ledger_after and (declaration=previous_declaration or manual_override) then (after_amounts->>'cb')::numeric
         when not manual_override and round(declared_cb)=cb then declared_cb
         else cb end as retained_cb
  from base
)
select site_id,day,employee,declaration,ledger,closed,
  jsonb_build_array(declaration,ledger,last_id,closed) as version,
  case when closed or total is null or declared_total is null then 'blocked'
       when declaration=previous_declaration and ledger=ledger_after then 'done'
       else 'pending' end as status,
  jsonb_build_object('total',retained_total,'cb',retained_cb,
    'cash',retained_total-retained_cb-expenses,'sumup',esp_sumup) as amounts
from amounts;
revoke all on public.cash_control_state from public, anon, authenticated;

-- Sans mois : toutes les fermetures d'un manège ou toutes les journées corrigées.
-- Avec mois : inclure les données et les affectations passées sans fermeture.
create function public.get_cash_controls(p_site_id integer, p_month date, p_journal boolean)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'Europe/Paris')::date;
  next_month date := (p_month + interval '1 month')::date;
  result jsonb;
begin
  if auth.uid() is null or public.is_admin() is not true then raise insufficient_privilege; end if;
  if (p_month is not null and extract(day from p_month) <> 1)
    or (p_month is null and p_site_id is null and p_journal is not true)
    then raise invalid_parameter_value; end if;

  with days as (
    select c.site_id, c.date as day from public.closing_form c
      where (p_site_id is null or c.site_id=p_site_id) and c.date<=today
        and (p_month is null or c.date>=p_month and c.date<next_month)
        and (p_month is not null or p_journal is not true)
    union
    select e.site_id,e.day from public.cash_control_event e
      where p_journal and e.changed and (p_site_id is null or e.site_id=p_site_id)
        and (p_month is null or e.day>=p_month and e.day<next_month)
    union
    select d.site_id,p_month+(d.day::integer-1) from public.data d
      where d.year=extract(year from p_month)::int and d.month=extract(month from p_month)::int
      and (p_site_id is null or d.site_id=p_site_id)
    union
    select p.site_id,p_month+(p.day::integer-1) from public.planning p
      where p.year=extract(year from p_month)::int and p.month=extract(month from p_month)::int
      and (p_site_id is null or p.site_id=p_site_id) and not coalesce(p.closed,false)
      and (p.user_id is not null or p.double_id is not null) and p_month+(p.day::integer-1)<today
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'siteId',k.site_id,'name',s.name,'date',k.day,'employee',v.employee,
    'status',coalesce(v.status,'missing'),'version',v.version,'closed',coalesce(p.closed,false),
    'declaration',v.declaration,'amounts',v.amounts,'ledgerTotal',d.total,
    'events',coalesce(log.events,'[]'::jsonb)
  ) order by k.day,s.name),'[]'::jsonb) into result
  from days k
  join public.site s on s.id=k.site_id
  left join public.cash_control_state v on v.site_id=k.site_id and v.day=k.day
  left join public.data d on d.site_id=k.site_id and d.year=extract(year from k.day)::int
    and d.month=extract(month from k.day)::int and d.day=extract(day from k.day)::int
  left join public.planning p on p.site_id=k.site_id and p.year=extract(year from k.day)::int
    and p.month=extract(month from k.day)::int and p.day=extract(day from k.day)::int
  left join lateral (
    select jsonb_agg(jsonb_build_object('id',e.id,'author',e.author,'at',e.recorded_at,
      'changed',e.changed,'before',e.before_amounts,'after',e.after_amounts,
      'seen',r.reader is not null) order by e.id desc) as events
    from public.cash_control_event e left join public.cash_control_read r
      on r.event_id=e.id and r.reader=auth.uid()
    where e.site_id=k.site_id and e.day=k.day
  ) log on true
  where k.day<=today and s.statut is distinct from 'automatique'
    and (not coalesce(p.closed,false) or v.site_id is not null or log.events is not null);
  return result;
end $$;

create function public.save_cash_control(p_site_id integer, p_day date, p_version jsonb,
  p_request_id uuid, p_cash numeric, p_cb numeric, p_sumup numeric)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  v public.cash_control_state%rowtype;
  prior public.cash_control_event%rowtype;
  amounts jsonb;
  ledger jsonb;
  ca numeric;
  event_id bigint;
begin
  if uid is null or public.is_admin() is not true then raise insufficient_privilege; end if;
  if p_day > (now() at time zone 'Europe/Paris')::date or p_request_id is null
    or p_cash is null or p_cb is null or exists (
      select 1 from unnest(array[p_cash,p_cb,p_sumup]) n
      where n < 0 or n >= 10000000000 or n <> round(n,2)
    ) then raise invalid_parameter_value; end if;

  -- Ordre de verrouillage identique à la soumission PWA puis son trigger.
  perform 1 from public.closing_form where site_id=p_site_id and date=p_day for update;
  if not found then raise exception 'missing_closing'; end if;
  perform 1 from public.data where site_id=p_site_id and year=extract(year from p_day)::int
    and month=extract(month from p_day)::int and day=extract(day from p_day)::int for update;
  if not found then raise exception 'missing_data'; end if;
  perform 1 from public.planning where site_id=p_site_id and year=extract(year from p_day)::int
    and month=extract(month from p_day)::int and day=extract(day from p_day)::int for share;

  select * into prior from public.cash_control_event where request_id=p_request_id;
  if found then
    if prior.actor=uid and prior.site_id=p_site_id and prior.day=p_day
      and (prior.after_amounts->>'cash')::numeric=p_cash
      and (prior.after_amounts->>'cb')::numeric=p_cb
      and (prior.after_amounts->>'sumup')::numeric is not distinct from p_sumup
    then return prior.id; end if;
    raise invalid_parameter_value;
  end if;
  select * into strict v from public.cash_control_state where site_id=p_site_id and day=p_day;
  if v.status='blocked' or v.version is distinct from p_version
    or exists(select from public.site where id=p_site_id and statut='automatique')
    then raise exception 'stale_control' using errcode='40001'; end if;
  if p_sumup is null and v.amounts->>'sumup' is not null then raise invalid_parameter_value; end if;
  ca := p_cash + p_cb + (v.declaration->>'out')::numeric;
  if ca>2147483647 or ca<0 or p_cb>2147483647 then raise invalid_parameter_value; end if;
  amounts := jsonb_build_object('cash',p_cash,'cb',p_cb,'sumup',p_sumup,'total',ca);
  ledger := v.ledger;
  if amounts<>v.amounts then
    update public.data d set total=round(ca)::int, cb=round(p_cb)::int,
      esp_sumup=p_sumup, manual_override=true
      where d.site_id=p_site_id and d.year=extract(year from p_day)::int
        and d.month=extract(month from p_day)::int and d.day=extract(day from p_day)::int
      returning jsonb_build_object('total',d.total,'cb',d.cb,'sumup',d.esp_sumup,
        'manual',d.manual_override) into strict ledger;
  elsif v.status='done' then
    raise exception 'unchanged_control';
  end if;
  insert into public.cash_control_event(site_id,day,actor,author,request_id,declaration,
    before_amounts,after_amounts,ledger_after)
  values (p_site_id,p_day,uid,coalesce((select nullif(split_part(u.email,'@',1),'')
    from auth.users u where u.id=uid),uid::text),p_request_id,v.declaration,v.amounts,amounts,ledger)
  returning id into event_id;
  return event_id;
end $$;

create function public.read_cash_control_events(p_ids bigint[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.is_admin() is not true then raise insufficient_privilege; end if;
  insert into public.cash_control_read(event_id,reader)
    select e.id,auth.uid() from public.cash_control_event e
    where e.id=any(p_ids) and e.changed on conflict do nothing;
end $$;

revoke all on function public.get_cash_controls(integer,date,boolean),
  public.save_cash_control(integer,date,jsonb,uuid,numeric,numeric,numeric),
  public.read_cash_control_events(bigint[]) from public,anon;
grant execute on function public.get_cash_controls(integer,date,boolean),
  public.save_cash_control(integer,date,jsonb,uuid,numeric,numeric,numeric),
  public.read_cash_control_events(bigint[]) to authenticated;
