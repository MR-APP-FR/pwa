-- Déployer avant les applications. Les anciens clients restent compatibles.
-- Aucune reprise des mois déjà rapprochés avec Excel.
alter table public.opening_form alter column feuilles_de_jour drop not null;

alter table public.closing_form
  add column esp_sumup numeric(12,2)
  check (esp_sumup >= 0 and esp_sumup <> 'NaN'::numeric);

alter table public.data
  add column esp_sumup numeric(12,2)
  check (esp_sumup >= 0 and esp_sumup <> 'NaN'::numeric);

comment on column public.opening_form.feuilles_de_jour is
  'Stock facultatif de feuilles de jour. NULL = non renseigné.';
comment on column public.closing_form.esp_sumup is
  'Espèces enregistrées sur SumUp, incluses dans la recette. NULL = non renseigné.';
comment on column public.data.esp_sumup is
  'Espèces SumUp en euros. Montant informatif inclus dans le total, conservé au centime.';

-- Conserver les arrondis existants et la protection des corrections manuelles.
create or replace function public.sync_closing_form_to_data()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  y int;
  m int;
  d int;
begin
  y := extract(year from new.date)::int;
  m := extract(month from new.date)::int;
  d := extract(day from new.date)::int;

  insert into public.data (site_id, year, month, day, total, cb, esp_sumup, confiserie, enfants)
  values (
    new.site_id, y, m, d,
    round(coalesce(new.recette_totale, 0))::int,
    round(coalesce(new.carte_bleue, 0))::int,
    new.esp_sumup,
    round(coalesce(new.confiserie, 0))::int,
    coalesce(new.nb_enfants, 0)::int
  )
  on conflict (year, month, day, site_id)
  do update set
    total = excluded.total,
    cb = excluded.cb,
    esp_sumup = excluded.esp_sumup,
    confiserie = excluded.confiserie,
    enfants = excluded.enfants
  where public.data.manual_override = false;

  return new;
end;
$function$;
