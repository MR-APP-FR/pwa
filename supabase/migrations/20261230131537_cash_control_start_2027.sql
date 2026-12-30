-- Démarrage du pointage le 1er janvier 2027 inclus, selon la journée d’exploitation.
-- Conserver les droits des RPC et toutes les déclarations, sans validation rétroactive.
create or replace function public.get_cash_controls(p_site_id integer, p_month date, p_journal boolean)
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

  -- Aucun contrôle historique, même pour les jours sans fiche du planning.
  if today < date '2027-01-01' or p_month < date '2027-01-01' then
    return '[]'::jsonb;
  end if;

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
  where k.day between date '2027-01-01' and today
    and s.statut is distinct from 'automatique'
    and (not coalesce(p.closed,false) or v.site_id is not null or log.events is not null);
  return result;
end $$;

create or replace function public.save_cash_control(p_site_id integer, p_day date, p_version jsonb,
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
  if p_day < date '2027-01-01' or p_day > (now() at time zone 'Europe/Paris')::date or p_request_id is null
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
