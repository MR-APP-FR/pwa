-- GPS habituel du manège (`site.latitude/longitude`) = ancre ouverture + fermeture.
-- Ouverture forcée si trop loin (> 200 m) ou position non vérifiée.

ALTER TABLE public.opening_form
  ADD COLUMN IF NOT EXISTS force_reason text,
  ADD COLUMN IF NOT EXISTS force_distance_m integer,
  ADD COLUMN IF NOT EXISTS force_geo_failed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS force_client_lat double precision,
  ADD COLUMN IF NOT EXISTS force_client_lng double precision;

ALTER TABLE public.opening_form
  DROP CONSTRAINT IF EXISTS opening_form_force_reason_len;
ALTER TABLE public.opening_form
  ADD CONSTRAINT opening_form_force_reason_len
  CHECK (force_reason IS NULL OR char_length(btrim(force_reason)) BETWEEN 1 AND 500);

ALTER TABLE public.opening_form
  DROP CONSTRAINT IF EXISTS opening_form_force_distance_m_range;
ALTER TABLE public.opening_form
  ADD CONSTRAINT opening_form_force_distance_m_range
  CHECK (force_distance_m IS NULL OR (force_distance_m >= 0 AND force_distance_m <= 100000));

COMMENT ON COLUMN public.opening_form.force_reason IS
  'Raison saisie pour une ouverture forcée (distance vs GPS habituel / GPS absent).';
COMMENT ON COLUMN public.opening_form.force_distance_m IS
  'Distance (m) vs GPS habituel du manège si > 200 m au submit.';
COMMENT ON COLUMN public.opening_form.force_geo_failed IS
  'True si ouverture forcée faute de position client.';

CREATE OR REPLACE FUNCTION public.report_forced_opening_to_bureau(
  p_site_id integer,
  p_date date,
  p_reason text,
  p_distance_m integer DEFAULT NULL,
  p_geo_failed boolean DEFAULT false,
  p_client_lat double precision DEFAULT NULL,
  p_client_lng double precision DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  emp_id integer;
  site_label text;
  site_lat double precision;
  site_lng double precision;
  teneur_name text;
  motif text;
  corps text;
  reason text;
  payload jsonb;
  pad integer := 17; -- « Heure d'ouverture »
  opened_at timestamptz := now();
BEGIN
  emp_id := public.current_employee_id();
  IF emp_id IS NULL THEN
    RAISE EXCEPTION 'Compte non lié à un employé';
  END IF;

  reason := nullif(btrim(p_reason), '');
  IF reason IS NULL THEN
    RAISE EXCEPTION 'Raison obligatoire';
  END IF;
  IF char_length(reason) > 500 THEN
    RAISE EXCEPTION 'Raison trop longue';
  END IF;

  IF p_distance_m IS NULL AND COALESCE(p_geo_failed, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Aucun motif de forçage';
  END IF;
  IF p_distance_m IS NOT NULL AND (p_distance_m < 0 OR p_distance_m > 100000) THEN
    RAISE EXCEPTION 'Distance invalide';
  END IF;

  IF (p_client_lat IS NULL) <> (p_client_lng IS NULL) THEN
    RAISE EXCEPTION 'Position invalide';
  END IF;
  IF p_client_lat IS NOT NULL AND (
    p_client_lat < -90 OR p_client_lat > 90
    OR p_client_lng < -180 OR p_client_lng > 180
  ) THEN
    RAISE EXCEPTION 'Position invalide';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.planning AS p
    WHERE p.site_id = p_site_id
      AND p.year = EXTRACT(YEAR FROM p_date)::integer
      AND p.month = EXTRACT(MONTH FROM p_date)::integer
      AND p.day = EXTRACT(DAY FROM p_date)::integer
      AND (p.user_id = emp_id OR p.double_id = emp_id)
  ) THEN
    RAISE EXCEPTION 'Pas de mission ce jour sur ce site';
  END IF;

  SELECT s.name, s.latitude, s.longitude
  INTO site_label, site_lat, site_lng
  FROM public.site AS s
  WHERE s.id = p_site_id;
  IF site_label IS NULL THEN
    RAISE EXCEPTION 'Site introuvable';
  END IF;

  SELECT public.employee_display_name(p.user_id)
  INTO teneur_name
  FROM public.planning AS p
  WHERE p.site_id = p_site_id
    AND p.year = EXTRACT(YEAR FROM p_date)::integer
    AND p.month = EXTRACT(MONTH FROM p_date)::integer
    AND p.day = EXTRACT(DAY FROM p_date)::integer
  LIMIT 1;

  motif := CASE
    WHEN p_distance_m IS NOT NULL THEN
      'ouverture forcée à + de ' || p_distance_m::text || ' m du manège'
    WHEN COALESCE(p_geo_failed, false) THEN
      'ouverture forcée (position non vérifiée)'
    ELSE
      NULL
  END;

  corps := '🔒 Ouverture forcée'
    || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
    || chr(10) || public.bureau_msg_line('💬', 'Raison', reason, pad)
    || chr(10) || public.bureau_msg_line(
         '🕒', 'Heure d''ouverture', public.format_paris_hm(opened_at), pad
       );

  payload := jsonb_strip_nulls(jsonb_build_object(
    'kind', 'forced_opening',
    'site_id', p_site_id,
    'distance_m', p_distance_m,
    'early', false,
    'geo_failed', COALESCE(p_geo_failed, false),
    'motif', motif,
    'site_lat', site_lat,
    'site_lng', site_lng,
    'client_lat', p_client_lat,
    'client_lng', p_client_lng
  ));

  INSERT INTO public.staff_message (
    titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
  ) VALUES (
    '⚠️ Ouverture',
    corps,
    'appli',
    'bureau',
    NULL,
    '{}'::integer[],
    '{}'::integer[],
    false,
    payload
  );
END;
$$;

COMMENT ON FUNCTION public.report_forced_opening_to_bureau(integer, date, text, integer, boolean, double precision, double precision) IS
  'Alerte Bureau : ouverture forcée (distance vs GPS habituel du manège / GPS absent).';

REVOKE ALL ON FUNCTION public.report_forced_opening_to_bureau(integer, date, text, integer, boolean, double precision, double precision) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.report_forced_opening_to_bureau(integer, date, text, integer, boolean, double precision, double precision) FROM anon;
GRANT EXECUTE ON FUNCTION public.report_forced_opening_to_bureau(integer, date, text, integer, boolean, double precision, double precision) TO authenticated;

CREATE OR REPLACE FUNCTION public.report_forced_closing_to_bureau(
  p_site_id integer,
  p_date date,
  p_reason text,
  p_distance_m integer DEFAULT NULL,
  p_early boolean DEFAULT false,
  p_geo_failed boolean DEFAULT false,
  p_client_lat double precision DEFAULT NULL,
  p_client_lng double precision DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  emp_id integer;
  site_label text;
  site_lat double precision;
  site_lng double precision;
  open_lat double precision;
  open_lng double precision;
  teneur_name text;
  motif text;
  corps text;
  reason text;
  payload jsonb;
  pad integer := 18; -- « Heure de fermeture »
  closed_at timestamptz := now();
BEGIN
  emp_id := public.current_employee_id();
  IF emp_id IS NULL THEN
    RAISE EXCEPTION 'Compte non lié à un employé';
  END IF;

  reason := nullif(btrim(p_reason), '');
  IF reason IS NULL THEN
    RAISE EXCEPTION 'Raison obligatoire';
  END IF;
  IF char_length(reason) > 500 THEN
    RAISE EXCEPTION 'Raison trop longue';
  END IF;

  IF p_distance_m IS NULL AND COALESCE(p_early, false) IS NOT TRUE AND COALESCE(p_geo_failed, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Aucun motif de forçage';
  END IF;
  IF p_distance_m IS NOT NULL AND (p_distance_m < 0 OR p_distance_m > 100000) THEN
    RAISE EXCEPTION 'Distance invalide';
  END IF;

  IF (p_client_lat IS NULL) <> (p_client_lng IS NULL) THEN
    RAISE EXCEPTION 'Position invalide';
  END IF;
  IF p_client_lat IS NOT NULL AND (
    p_client_lat < -90 OR p_client_lat > 90
    OR p_client_lng < -180 OR p_client_lng > 180
  ) THEN
    RAISE EXCEPTION 'Position invalide';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.planning AS p
    WHERE p.site_id = p_site_id
      AND p.year = EXTRACT(YEAR FROM p_date)::integer
      AND p.month = EXTRACT(MONTH FROM p_date)::integer
      AND p.day = EXTRACT(DAY FROM p_date)::integer
      AND (p.user_id = emp_id OR p.double_id = emp_id)
  ) THEN
    RAISE EXCEPTION 'Pas de mission ce jour sur ce site';
  END IF;

  SELECT s.name, s.latitude, s.longitude
  INTO site_label, site_lat, site_lng
  FROM public.site AS s
  WHERE s.id = p_site_id;
  IF site_label IS NULL THEN
    RAISE EXCEPTION 'Site introuvable';
  END IF;

  SELECT of.client_lat, of.client_lng
  INTO open_lat, open_lng
  FROM public.opening_form AS of
  WHERE of.site_id = p_site_id
    AND of.date = p_date;

  SELECT public.employee_display_name(p.user_id)
  INTO teneur_name
  FROM public.planning AS p
  WHERE p.site_id = p_site_id
    AND p.year = EXTRACT(YEAR FROM p_date)::integer
    AND p.month = EXTRACT(MONTH FROM p_date)::integer
    AND p.day = EXTRACT(DAY FROM p_date)::integer
  LIMIT 1;

  motif := CASE
    WHEN p_distance_m IS NOT NULL THEN
      'fermeture forcée à + de ' || p_distance_m::text || ' m du manège'
    WHEN COALESCE(p_geo_failed, false) THEN
      'fermeture forcée (position non vérifiée)'
    ELSE
      NULL
  END;
  IF COALESCE(p_early, false) THEN
    motif := CASE
      WHEN motif IS NULL THEN 'fermeture forcée avant l''heure prévue'
      ELSE motif || ', avant l''heure prévue'
    END;
  END IF;

  corps := '🔒 Fermeture forcée'
    || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
    || chr(10) || public.bureau_msg_line('💬', 'Raison', reason, pad)
    || chr(10) || public.bureau_msg_line(
         '🕒', 'Heure de fermeture', public.format_paris_hm(closed_at), pad
       );

  payload := jsonb_strip_nulls(jsonb_build_object(
    'kind', 'forced_closing',
    'site_id', p_site_id,
    'distance_m', p_distance_m,
    'early', COALESCE(p_early, false),
    'geo_failed', COALESCE(p_geo_failed, false),
    'motif', motif,
    'site_lat', site_lat,
    'site_lng', site_lng,
    'open_lat', open_lat,
    'open_lng', open_lng,
    'client_lat', p_client_lat,
    'client_lng', p_client_lng
  ));

  INSERT INTO public.staff_message (
    titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
  ) VALUES (
    '⚠️ Fermeture',
    corps,
    'appli',
    'bureau',
    NULL,
    '{}'::integer[],
    '{}'::integer[],
    false,
    payload
  );
END;
$$;

COMMENT ON FUNCTION public.report_forced_closing_to_bureau(integer, date, text, integer, boolean, boolean, double precision, double precision) IS
  'Alerte Bureau : fermeture forcée (horaire / distance vs GPS habituel du manège / GPS absent).';
