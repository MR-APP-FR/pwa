-- Messages structurés : plus de titre ⚠️ ; le corps porte l'intitulé.
-- 1) index idempotence (anciens + nouveaux titres)
-- 2) générateurs SQL
-- 3) backfill corps puis titres

DROP INDEX IF EXISTS public.staff_message_bureau_birthdays_day;
CREATE UNIQUE INDEX staff_message_bureau_birthdays_day
  ON public.staff_message ((timezone('Europe/Paris', publie_at)::date))
  WHERE channel = 'bureau'
    AND source = 'appli'
    AND titre IN ('Anniversaires', '⚠️ Anniversaires', '⚠️ Anniversaire', 'Anniversaire');

DROP INDEX IF EXISTS public.staff_message_bureau_monthly_decl_month;
CREATE UNIQUE INDEX staff_message_bureau_monthly_decl_month
  ON public.staff_message (
    (date_trunc('month', timezone('Europe/Paris', publie_at)))
  )
  WHERE channel = 'bureau'
    AND source = 'appli'
    AND titre IN ('Taux de déclaration', '⚠️ Déclaration', 'Déclaration');

CREATE OR REPLACE FUNCTION public.enrich_late_opening_bureau_from_opening_form()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  alert_row public.opening_late_alert%ROWTYPE;
  site_label text;
  teneur_name text;
  new_corps text;
BEGIN
  SELECT *
  INTO alert_row
  FROM public.opening_late_alert AS a
  WHERE a.site_id = NEW.site_id
    AND a.date = NEW.date
    AND a.reported_at IS NOT NULL
    AND a.bureau_message_id IS NOT NULL;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT s.name INTO site_label
  FROM public.site AS s
  WHERE s.id = NEW.site_id;

  SELECT public.employee_display_name(p.user_id)
  INTO teneur_name
  FROM public.planning AS p
  WHERE p.site_id = NEW.site_id
    AND p.year = EXTRACT(YEAR FROM NEW.date)::integer
    AND p.month = EXTRACT(MONTH FROM NEW.date)::integer
    AND p.day = EXTRACT(DAY FROM NEW.date)::integer
  LIMIT 1;

  new_corps := public.build_late_opening_corps(
    COALESCE(site_label, '-'),
    teneur_name,
    COALESCE(alert_row.report_reason, '-'),
    NEW.date,
    NEW.submitted_at
  );

  UPDATE public.staff_message AS sm
  SET corps = new_corps,
      titre = 'Ouverture'
  WHERE sm.id = alert_row.bureau_message_id
    AND sm.channel = 'bureau'
    AND sm.titre IN (
      'Ouverture en retard',
      '⏰ Ouverture en retard',
      '⚠️ Ouverture',
      'Ouverture'
    );

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.notify_inter_panne_created()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  site_label text;
  reporter_label text;
  sujet_line text;
  corps text;
  pad integer := 11;
  desc_text text;
  status_line text;
BEGIN
  SELECT s.name INTO site_label
  FROM public.site AS s
  WHERE s.id = NEW.site_id;

  reporter_label := public.employee_bureau_short_name(NEW.reported_by);

  SELECT COALESCE(
    (
      SELECT string_agg(s.name, ', ' ORDER BY s.name)
      FROM public.sujets AS s
      WHERE s.id = ANY (NEW.sujet_ids)
    ),
    ''
  ) INTO sujet_line;

  IF sujet_line = '' THEN
    sujet_line := 'Autre';
  END IF;

  desc_text := COALESCE(
    nullif(btrim(NEW.pannes_autre), ''),
    nullif(btrim(NEW.description), ''),
    '-'
  );

  status_line := CASE
    WHEN NEW.urgent THEN '🚨 Panne urgente'
    ELSE '🔧 Panne'
  END;

  corps := status_line
    || chr(10) || public.bureau_msg_line('📍', 'Site', upper(COALESCE(site_label, '-')), pad)
    || chr(10) || public.bureau_msg_line('👤', 'Signalé par', COALESCE(reporter_label, '-'), pad)
    || chr(10) || public.bureau_msg_line('📅', 'Date', to_char(timezone('Europe/Paris', NEW.reported_at), 'DD/MM/YYYY'), pad)
    || chr(10) || public.bureau_msg_line('💬', 'Sujet', sujet_line, pad)
    || chr(10) || public.bureau_msg_line('📝', 'Description', desc_text, pad)
    || chr(10) || public.bureau_msg_line('🎫', 'Ticket', '#' || NEW.id::text, pad);

  INSERT INTO public.staff_message (
    titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
  ) VALUES (
    CASE WHEN NEW.urgent THEN 'Panne urgente' ELSE 'Panne' END,
    corps,
    'appli',
    'inter',
    NULL,
    '{}'::integer[],
    '{}'::integer[],
    false,
    jsonb_build_object(
      'kind', 'panne_created',
      'site_id', NEW.site_id,
      'intervention_id', NEW.id,
      'urgent', NEW.urgent,
      'reported_by', NEW.reported_by
    )
  );

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.report_chrono_out_of_range(p_site_id integer, p_date date, p_chrono_seconds integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  emp_id integer;
  site_label text;
  teneur_name text;
  mins integer;
  secs integer;
  ticket_name text;
  corps text;
  pad integer := 7;
  chrono_label text;
BEGIN
  emp_id := public.current_employee_id();
  IF emp_id IS NULL THEN
    RAISE EXCEPTION 'Compte non lié à un employé';
  END IF;

  IF EXTRACT(ISODOW FROM p_date)::integer <> 1 THEN
    RAISE EXCEPTION 'Chrono hors borne uniquement le lundi';
  END IF;

  IF p_chrono_seconds IS NULL
     OR p_chrono_seconds < 0
     OR p_chrono_seconds > 5999 THEN
    RAISE EXCEPTION 'Chrono invalide';
  END IF;

  IF p_chrono_seconds >= 145 AND p_chrono_seconds <= 155 THEN
    RAISE EXCEPTION 'Chrono dans les bornes';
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

  SELECT s.name INTO site_label
  FROM public.site AS s
  WHERE s.id = p_site_id;
  IF site_label IS NULL THEN
    RAISE EXCEPTION 'Site introuvable';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.staff_message AS sm
    WHERE sm.channel = 'bureau'
      AND sm.meta->>'kind' = 'chrono_miscalibrated'
      AND (sm.meta->>'site_id')::integer = p_site_id
      AND sm.meta->>'date' = p_date::text
  ) THEN
    RETURN;
  END IF;

  SELECT public.employee_bureau_short_name(p.user_id)
  INTO teneur_name
  FROM public.planning AS p
  WHERE p.site_id = p_site_id
    AND p.year = EXTRACT(YEAR FROM p_date)::integer
    AND p.month = EXTRACT(MONTH FROM p_date)::integer
    AND p.day = EXTRACT(DAY FROM p_date)::integer
  LIMIT 1;

  mins := p_chrono_seconds / 60;
  secs := p_chrono_seconds % 60;
  ticket_name := 'chrono mal calibré à ' || mins::text || 'min' || secs::text || 'sec';
  chrono_label := mins::text || ' min ' || secs::text || ' s';

  corps := '⏲️ Chrono mal calibré'
    || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
    || chr(10) || public.bureau_msg_line('⏲️', 'Chrono', chrono_label, pad);

  INSERT INTO public.staff_message (
    titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
  ) VALUES (
    'Chrono',
    corps,
    'appli',
    'bureau',
    NULL,
    '{}'::integer[],
    '{}'::integer[],
    false,
    jsonb_build_object(
      'kind', 'chrono_miscalibrated',
      'site_id', p_site_id,
      'date', p_date::text,
      'chrono_seconds', p_chrono_seconds
    )
  );

  INSERT INTO public.intervention (
    site_id, daily_info_id, reported_by, reported_at, description,
    sujet_ids, pannes_autre, urgent, status
  ) VALUES (
    p_site_id, NULL, emp_id, now(), ticket_name,
    '{}'::integer[], ticket_name, true, 'signalee'
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.report_forced_closing_to_bureau(p_site_id integer, p_date date, p_reason text, p_distance_m integer DEFAULT NULL::integer, p_early boolean DEFAULT false, p_geo_failed boolean DEFAULT false, p_client_lat double precision DEFAULT NULL::double precision, p_client_lng double precision DEFAULT NULL::double precision)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    'Fermeture',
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
$function$;

CREATE OR REPLACE FUNCTION public.report_forced_opening_to_bureau(p_site_id integer, p_date date, p_reason text, p_distance_m integer DEFAULT NULL::integer, p_geo_failed boolean DEFAULT false, p_client_lat double precision DEFAULT NULL::double precision, p_client_lng double precision DEFAULT NULL::double precision)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    'Ouverture',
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
$function$;

CREATE OR REPLACE FUNCTION public.report_late_opening_to_bureau(p_site_id integer, p_date date, p_reason text, p_ouvre_label text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  emp_id integer;
  site_label text;
  teneur_name text;
  corps text;
  reason text;
  msg_id bigint;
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

  IF EXISTS (
    SELECT 1
    FROM public.opening_late_alert AS a
    WHERE a.site_id = p_site_id
      AND a.date = p_date
      AND a.reported_at IS NOT NULL
  ) THEN
    RETURN;
  END IF;

  SELECT s.name INTO site_label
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

  SELECT oform.submitted_at
  INTO opened_at
  FROM public.opening_form AS oform
  WHERE oform.site_id = p_site_id
    AND oform.date = p_date;
  IF opened_at IS NULL THEN
    opened_at := now();
  END IF;

  corps := public.build_late_opening_corps(
    site_label, teneur_name, reason, p_date, opened_at
  );

  INSERT INTO public.staff_message (
    titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack
  ) VALUES (
    'Ouverture',
    corps,
    'appli',
    'bureau',
    NULL,
    '{}'::integer[],
    '{}'::integer[],
    false
  )
  RETURNING id INTO msg_id;

  INSERT INTO public.opening_late_alert (
    site_id, date, report_user_id, report_reason, reported_at, bureau_message_id
  ) VALUES (
    p_site_id, p_date, emp_id, reason, now(), msg_id
  )
  ON CONFLICT (site_id, date) DO UPDATE
    SET report_user_id = EXCLUDED.report_user_id,
        report_reason = EXCLUDED.report_reason,
        reported_at = EXCLUDED.reported_at,
        bureau_message_id = EXCLUDED.bureau_message_id
    WHERE opening_late_alert.reported_at IS NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.report_monday_opening_issues_to_bureau(p_site_id integer, p_date date, p_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  emp_id integer;
  site_label text;
  teneur_name text;
  corps text;
  issues text := '';
  item_key text;
  item_label text;
  item_val jsonb;
  reste_val text;
  pad integer := 6;
BEGIN
  emp_id := public.current_employee_id();
  IF emp_id IS NULL THEN
    RAISE EXCEPTION 'Compte non lié à un employé';
  END IF;

  IF p_payload IS NULL OR p_payload = '{}'::jsonb THEN
    RETURN;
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

  SELECT s.name INTO site_label
  FROM public.site AS s
  WHERE s.id = p_site_id;
  IF site_label IS NULL THEN
    RAISE EXCEPTION 'Site introuvable';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.staff_message AS sm
    WHERE sm.channel = 'bureau'
      AND sm.meta->>'kind' = 'monday_opening_issues'
      AND (sm.meta->>'site_id')::integer = p_site_id
      AND sm.meta->>'date' = p_date::text
  ) THEN
    RETURN;
  END IF;

  SELECT public.employee_display_name(p.user_id)
  INTO teneur_name
  FROM public.planning AS p
  WHERE p.site_id = p_site_id
    AND p.year = EXTRACT(YEAR FROM p_date)::integer
    AND p.month = EXTRACT(MONTH FROM p_date)::integer
    AND p.day = EXTRACT(DAY FROM p_date)::integer
  LIMIT 1;

  IF p_payload ? 'panneaux' AND jsonb_typeof(p_payload->'panneaux') = 'object' THEN
    FOR item_key, item_val IN
      SELECT key, value FROM jsonb_each(p_payload->'panneaux')
    LOOP
      IF item_val = 'false'::jsonb THEN
        item_label := CASE item_key
          WHEN 'prix' THEN 'Panneau Prix'
          WHEN 'consigne_securite' THEN 'Consigne de sécurité'
          WHEN 'info' THEN 'Info'
          WHEN 'reviens_5mn' THEN 'Je reviens dans 5mn'
          WHEN 'en_panne' THEN 'En panne'
          WHEN 'pause_dej' THEN 'Pause Dej'
          ELSE item_key
        END;
        issues := issues || chr(10) || '▪️ Panneau absent : ' || item_label;
      END IF;
    END LOOP;
  END IF;

  IF p_payload ? 'affaires' AND jsonb_typeof(p_payload->'affaires') = 'object' THEN
    FOR item_key, item_val IN
      SELECT key, value FROM jsonb_each(p_payload->'affaires')
    LOOP
      IF COALESCE((item_val->>'present')::boolean, true) = false THEN
        item_label := CASE item_key
          WHEN 'produits_entretien' THEN 'Produits entretien'
          WHEN 'fournitures' THEN 'Fournitures'
          WHEN 'rouleaux_cb' THEN 'Rouleaux CB'
          ELSE item_key
        END;
        reste_val := item_val->>'reste';
        issues := issues || chr(10) || '▪️ Affaire insuffisante : ' || item_label;
        IF reste_val IS NOT NULL AND reste_val <> '' THEN
          issues := issues || ' (reste : ' || reste_val || ')';
        END IF;
      END IF;
    END LOOP;
  END IF;

  IF issues = '' THEN
    RETURN;
  END IF;

  corps := '📋 Manques lundi'
    || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
    || chr(10) || '📝 Détails :' || issues;

  INSERT INTO public.staff_message (
    titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
  ) VALUES (
    'Ouverture',
    corps,
    'appli',
    'bureau',
    NULL,
    '{}'::integer[],
    '{}'::integer[],
    false,
    jsonb_build_object(
      'kind', 'monday_opening_issues',
      'site_id', p_site_id,
      'date', p_date::text
    )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.report_opening_low_stock_to_bureau(p_site_id integer, p_date date, p_feuilles_count integer, p_tickets_ouverture integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  emp_id integer;
  site_label text;
  teneur_name text;
  corps text;
  low_feuilles boolean;
  low_tickets boolean;
  pad integer := 7;
BEGIN
  emp_id := public.current_employee_id();
  IF emp_id IS NULL THEN
    RAISE EXCEPTION 'Compte non lié à un employé';
  END IF;

  low_feuilles := p_feuilles_count IS NOT NULL AND p_feuilles_count < 10;
  low_tickets := p_tickets_ouverture IS NOT NULL AND p_tickets_ouverture < 500;

  IF NOT low_feuilles AND NOT low_tickets THEN
    RETURN;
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

  SELECT s.name INTO site_label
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

  IF low_feuilles
     AND NOT EXISTS (
       SELECT 1
       FROM public.staff_message AS sm
       WHERE sm.channel = 'bureau'
         AND sm.meta->>'kind' = 'opening_low_feuilles'
         AND (sm.meta->>'site_id')::integer = p_site_id
         AND sm.meta->>'date' = p_date::text
     )
  THEN
    corps := '📄 Feuilles niveau bas'
      || chr(10) || public.bureau_msg_line('📄', 'Feuilles', p_feuilles_count::text, pad)
      || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad);

    INSERT INTO public.staff_message (
      titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
    ) VALUES (
      'Feuilles : Niveau bas',
      corps,
      'appli',
      'bureau',
      NULL,
      '{}'::integer[],
      '{}'::integer[],
      false,
      jsonb_build_object(
        'kind', 'opening_low_feuilles',
        'site_id', p_site_id,
        'date', p_date::text,
        'feuilles_count', p_feuilles_count
      )
    );
  END IF;

  IF low_tickets
     AND NOT EXISTS (
       SELECT 1
       FROM public.staff_message AS sm
       WHERE sm.channel = 'bureau'
         AND sm.meta->>'kind' = 'opening_low_tickets'
         AND (sm.meta->>'site_id')::integer = p_site_id
         AND sm.meta->>'date' = p_date::text
     )
  THEN
    corps := '🎟️ Tickets niveau bas'
      || chr(10) || public.bureau_msg_line('🎟️', 'Tickets', p_tickets_ouverture::text, pad)
      || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad);

    INSERT INTO public.staff_message (
      titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
    ) VALUES (
      'Tickets : Niveau bas',
      corps,
      'appli',
      'bureau',
      NULL,
      '{}'::integer[],
      '{}'::integer[],
      false,
      jsonb_build_object(
        'kind', 'opening_low_tickets',
        'site_id', p_site_id,
        'date', p_date::text,
        'tickets_ouverture', p_tickets_ouverture
      )
    );
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.report_parking_card_missing(p_site_id integer, p_date date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  emp_id integer;
  site_label text;
  site_label_display text;
  teneur_name text;
  reporter_first text;
  corps text;
  zone_corps text;
  dm_corps text;
  zone_site_ids integer[];
  pad integer := 6;
  inserted_dm boolean := false;
BEGIN
  emp_id := public.current_employee_id();
  IF emp_id IS NULL THEN
    RAISE EXCEPTION 'Compte non lié à un employé';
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

  SELECT s.name INTO site_label
  FROM public.site AS s
  WHERE s.id = p_site_id;
  IF site_label IS NULL THEN
    RAISE EXCEPTION 'Site introuvable';
  END IF;

  site_label_display := initcap(lower(site_label));

  SELECT public.employee_display_name(p.user_id)
  INTO teneur_name
  FROM public.planning AS p
  WHERE p.site_id = p_site_id
    AND p.year = EXTRACT(YEAR FROM p_date)::integer
    AND p.month = EXTRACT(MONTH FROM p_date)::integer
    AND p.day = EXTRACT(DAY FROM p_date)::integer
  LIMIT 1;

  SELECT COALESCE(
    NULLIF(btrim(ui.first_name), ''),
    NULLIF(split_part(btrim(COALESCE(public.employee_display_name(emp_id), '')), ' ', 1), ''),
    'toi'
  )
  INTO reporter_first
  FROM (SELECT emp_id AS id) AS req
  LEFT JOIN public.user_info AS ui ON ui.user_id = req.id;

  IF NOT EXISTS (
    SELECT 1
    FROM public.staff_message AS sm
    WHERE sm.channel = 'bureau'
      AND sm.meta->>'kind' = 'parking_card_missing'
      AND (sm.meta->>'site_id')::integer = p_site_id
      AND sm.meta->>'date' = p_date::text
  ) THEN
    corps := '🅿️ Carte parking absente'
      || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad);

    INSERT INTO public.staff_message (
      titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
    ) VALUES (
      'Carte Parking',
      corps,
      'appli',
      'bureau',
      NULL,
      '{}'::integer[],
      '{}'::integer[],
      false,
      jsonb_build_object(
        'kind', 'parking_card_missing',
        'site_id', p_site_id,
        'date', p_date::text
      )
    );
  END IF;

  zone_site_ids := public.message_zone_site_ids(p_site_id);
  IF NOT EXISTS (
    SELECT 1
    FROM public.staff_message AS sm
    WHERE sm.channel = 'staff'
      AND sm.meta->>'kind' = 'parking_card_missing_zone'
      AND (sm.meta->>'site_id')::integer = p_site_id
      AND sm.meta->>'date' = p_date::text
  ) THEN
    zone_corps := site_label_display
      || ' : Bonjour, la carte de parking est introuvable. Quelqu''un sait où elle se trouve ?'
      || chr(10)
      || 'Pensez à prévenir Le bureau dès que vous la trouvez.';

    INSERT INTO public.staff_message (
      titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
    ) VALUES (
      'Carte parking',
      zone_corps,
      'appli',
      'staff',
      NULL,
      zone_site_ids,
      '{}'::integer[],
      false,
      jsonb_build_object(
        'kind', 'parking_card_missing_zone',
        'site_id', p_site_id,
        'date', p_date::text
      )
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.staff_message AS sm
    WHERE sm.channel = 'staff'
      AND sm.meta->>'kind' = 'parking_card_missing_dm'
      AND (sm.meta->>'site_id')::integer = p_site_id
      AND sm.meta->>'date' = p_date::text
  ) THEN
    dm_corps := 'Bonjour @' || reporter_first
      || ', tu as mentionné que la carte parking est absente. Tu ne l''as pas vue aujourd''hui ?'
      || chr(10)
      || 'Merci de contacter le bureau';

    INSERT INTO public.staff_message (
      titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
    ) VALUES (
      'Carte parking',
      dm_corps,
      'appli',
      'staff',
      NULL,
      '{}'::integer[],
      ARRAY[emp_id]::integer[],
      false,
      jsonb_build_object(
        'kind', 'parking_card_missing_dm',
        'site_id', p_site_id,
        'date', p_date::text,
        'user_id', emp_id
      )
    );
    inserted_dm := true;
  END IF;

  IF inserted_dm THEN
    PERFORM internal.invoke_edge_json(
      'staff-push',
      jsonb_build_object(
        'pushes', jsonb_build_array(
          jsonb_build_object(
            'userId', emp_id,
            'title', 'Carte parking',
            'body', dm_corps,
            'url', '/messages'
          )
        )
      )
    );
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.resolve_pannes_from_opening(p_site_id integer, p_date date, p_intervention_ids bigint[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  emp_id integer;
  resolver_label text;
  site_label text;
  teneur_name text;
  resolved_at_label text;
  corps text;
  ticket_block text;
  closed_ids bigint[] := '{}'::bigint[];
  rec record;
  sujet_line text;
  status_label text;
  schedule_label text;
  ticket_count integer := 0;
  pad integer := 14;
BEGIN
  emp_id := public.assert_employee_on_site_mission(p_site_id, p_date);

  IF p_intervention_ids IS NULL OR cardinality(p_intervention_ids) = 0 THEN
    RETURN;
  END IF;

  resolver_label := public.employee_bureau_short_name(emp_id);
  resolved_at_label := to_char(timezone('Europe/Paris', now()), 'DD/MM/YYYY');

  SELECT s.name INTO site_label
  FROM public.site AS s
  WHERE s.id = p_site_id;
  IF site_label IS NULL THEN
    RAISE EXCEPTION 'Site introuvable';
  END IF;

  SELECT public.employee_bureau_short_name(p.user_id)
  INTO teneur_name
  FROM public.planning AS p
  WHERE p.site_id = p_site_id
    AND p.year = EXTRACT(YEAR FROM p_date)::integer
    AND p.month = EXTRACT(MONTH FROM p_date)::integer
    AND p.day = EXTRACT(DAY FROM p_date)::integer
  LIMIT 1;

  corps := public.bureau_msg_line('📍', 'Site', upper(COALESCE(site_label, '-')), pad)
    || chr(10) || public.bureau_msg_line('👤', 'Teneur', COALESCE(teneur_name, '-'), pad)
    || chr(10) || public.bureau_msg_line('👤', 'Constaté par', COALESCE(resolver_label, '-'), pad)
    || chr(10) || public.bureau_msg_line('📅', 'Date résolution', resolved_at_label, pad);

  FOR rec IN
    SELECT
      i.id,
      i.description,
      i.pannes_autre,
      i.sujet_ids,
      i.status,
      i.reported_at,
      i.urgent,
      i.scheduled_at,
      COALESCE(
        (
          SELECT string_agg(s.name, ', ' ORDER BY s.name)
          FROM public.sujets AS s
          WHERE s.id = ANY (i.sujet_ids)
        ),
        ''
      ) AS sujet_names_line
    FROM public.intervention AS i
    WHERE i.id = ANY (p_intervention_ids)
      AND i.site_id = p_site_id
      AND i.status IN ('signalee', 'planifiee')
    ORDER BY i.id
  LOOP
    UPDATE public.intervention AS i
    SET
      status = 'cloturee',
      completed_at = now(),
      resolution_notes = 'Résolu à l''ouverture PWA le '
        || resolved_at_label
        || ' par ' || COALESCE(resolver_label, 'employé #' || emp_id::text)
    WHERE i.id = rec.id;

    closed_ids := array_append(closed_ids, rec.id);
    ticket_count := ticket_count + 1;

    status_label := CASE rec.status
      WHEN 'planifiee' THEN 'Programmé'
      ELSE 'Ouverte'
    END;

    schedule_label := CASE
      WHEN rec.scheduled_at IS NULL THEN NULL
      ELSE to_char(timezone('Europe/Paris', rec.scheduled_at), 'DD/MM/YYYY')
    END;

    sujet_line := CASE
      WHEN rec.sujet_names_line <> '' THEN rec.sujet_names_line
      ELSE 'Autre'
    END;

    ticket_block := chr(10) || chr(10)
      || '🎫 Ticket #' || rec.id::text
      || chr(10) || public.bureau_msg_line('💬', 'Sujet', sujet_line, pad)
      || chr(10) || public.bureau_msg_line(
           '📝',
           'Description',
           COALESCE(
             nullif(btrim(rec.pannes_autre), ''),
             nullif(btrim(rec.description), ''),
             '-'
           ),
           pad
         )
      || chr(10) || public.bureau_msg_line(
           '📅',
           'Signalé le',
           to_char(timezone('Europe/Paris', rec.reported_at), 'DD/MM/YYYY'),
           pad
         )
      || chr(10) || public.bureau_msg_line('📌', 'Statut avant', status_label, pad)
      || chr(10) || public.bureau_msg_line(
           '🚨', 'Urgent', CASE WHEN rec.urgent THEN 'oui' ELSE 'non' END, pad
         );

    IF schedule_label IS NOT NULL THEN
      ticket_block := ticket_block
        || chr(10) || public.bureau_msg_line('🗓️', 'Programmé le', schedule_label, pad);
    END IF;

    corps := corps || ticket_block;
  END LOOP;

  IF ticket_count = 0 THEN
    RETURN;
  END IF;

  corps := CASE
    WHEN ticket_count = 1 THEN '✅ Panne résolue'
    ELSE '✅ Pannes résolues'
  END || chr(10) || corps;

  INSERT INTO public.staff_message (
    titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
  ) VALUES (
    CASE
      WHEN ticket_count = 1 THEN '✅ Panne résolue'
      ELSE '✅ Pannes résolues'
    END,
    corps,
    'appli',
    'inter',
    NULL,
    '{}'::integer[],
    '{}'::integer[],
    false,
    jsonb_build_object(
      'kind', 'panne_resolved',
      'site_id', p_site_id,
      'intervention_ids', closed_ids,
      'resolved_by', emp_id,
      'resolved_at', now()
    )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION internal.post_bureau_birthdays(p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'internal'
AS $function$
DECLARE
  v_today date := internal.paris_today();
  v_hour integer := EXTRACT(HOUR FROM timezone('Europe/Paris', now()))::integer;
  v_names text[];
  v_corps text;
BEGIN
  IF NOT p_force AND v_hour <> 6 THEN
    RETURN jsonb_build_object('inserted', false, 'skipped', 'wrong_hour', 'hour', v_hour);
  END IF;

  SELECT coalesce(array_agg(n.nom ORDER BY n.nom), ARRAY[]::text[])
  INTO v_names
  FROM (
    SELECT DISTINCT public.employee_bureau_short_name(ui.user_id) AS nom
    FROM public.user_info ui
    JOIN public."user" u ON u.id = ui.user_id
    WHERE ui.date_de_naissance IS NOT NULL
      AND u.actif IS DISTINCT FROM false
      AND internal.is_birthday_on_paris_day(ui.date_de_naissance::date, v_today)
  ) n;

  IF coalesce(array_length(v_names, 1), 0) = 0 THEN
    RETURN jsonb_build_object('inserted', false, 'skipped', 'none', 'names', '[]'::jsonb);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.staff_message sm
    WHERE sm.channel = 'bureau'
      AND sm.source = 'appli'
      AND sm.titre IN ('Anniversaires', '⚠️ Anniversaires', '⚠️ Anniversaire', 'Anniversaire')
      AND timezone('Europe/Paris', sm.publie_at)::date = v_today
  ) THEN
    RETURN jsonb_build_object(
      'inserted', false,
      'skipped', 'already_today',
      'names', to_jsonb(v_names)
    );
  END IF;

  v_corps := (
    SELECT string_agg('🎂 Anniversaire de ' || nom, E'\n' ORDER BY nom)
    FROM unnest(v_names) AS nom
  )
    || E'\n' || public.bureau_msg_line('📅', 'Date', to_char(v_today, 'DD/MM/YYYY'), 4);

  BEGIN
    INSERT INTO public.staff_message (
      titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack
    ) VALUES (
      'Anniversaire', v_corps, 'appli', 'bureau', NULL, '{}', '{}', false
    );
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object(
      'inserted', false,
      'skipped', 'already_today',
      'names', to_jsonb(v_names)
    );
  END;

  RETURN jsonb_build_object('inserted', true, 'names', to_jsonb(v_names));
END;
$function$;

CREATE OR REPLACE FUNCTION internal.post_bureau_weekly(p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'internal'
AS $function$
DECLARE
  v_today date := internal.paris_today();
  v_hour integer := EXTRACT(HOUR FROM timezone('Europe/Paris', now()))::integer;
  v_dow integer := EXTRACT(ISODOW FROM v_today)::integer;
  v_corps text;
BEGIN
  IF NOT p_force THEN
    IF v_dow <> 1 THEN
      RETURN jsonb_build_object('inserted', false, 'skipped', 'not_monday');
    END IF;
    IF v_hour < 8 OR v_hour > 10 THEN
      RETURN jsonb_build_object('inserted', false, 'skipped', 'wrong_hour', 'hour', v_hour);
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.staff_message sm
    WHERE sm.channel = 'bureau'
      AND sm.source = 'appli'
      AND (
        sm.titre IN ('Hebdo', '⚠️ Hebdo')
        OR sm.corps = 'Qui pourrions-nous déclarer cette semaine ?'
      )
      AND date_trunc('week', timezone('Europe/Paris', sm.publie_at))
          = date_trunc('week', v_today::timestamp)
  ) THEN
    RETURN jsonb_build_object('inserted', false, 'skipped', 'already_this_week');
  END IF;

  v_corps := '💬 Qui pourrions-nous déclarer cette semaine ?'
    || E'\n' || public.bureau_msg_line('📅', 'Date', to_char(v_today, 'DD/MM/YYYY'), 4);

  BEGIN
    INSERT INTO public.staff_message (
      titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack
    ) VALUES (
      'Hebdo', v_corps, 'appli', 'bureau', NULL, '{}', '{}', false
    );
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('inserted', false, 'skipped', 'already_this_week');
  END;

  RETURN jsonb_build_object('inserted', true);
END;
$function$;

CREATE OR REPLACE FUNCTION internal.post_cr_auto_monthly(p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'internal'
AS $function$
DECLARE
  v_today date := internal.paris_today();
  v_hour integer := EXTRACT(HOUR FROM timezone('Europe/Paris', now()))::integer;
  v_year integer := EXTRACT(YEAR FROM v_today)::integer;
  v_month integer := EXTRACT(MONTH FROM v_today)::integer;
  v_planned integer;
  v_declared integer;
  v_pct integer;
  v_corps text;
  pad integer := 9; -- « Planifiés »
BEGIN
  IF NOT p_force THEN
    IF EXTRACT(DAY FROM v_today)::integer <> 1 THEN
      RETURN jsonb_build_object('inserted', false, 'skipped', 'not_first');
    END IF;
    IF v_hour < 8 OR v_hour > 10 THEN
      RETURN jsonb_build_object('inserted', false, 'skipped', 'wrong_hour', 'hour', v_hour);
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.staff_message sm
    WHERE sm.channel = 'bureau'
      AND sm.source = 'appli'
      AND sm.titre IN ('Taux de déclaration', '⚠️ Déclaration', 'Déclaration')
      AND date_trunc('month', timezone('Europe/Paris', sm.publie_at))
          = date_trunc('month', v_today::timestamp)
  ) THEN
    RETURN jsonb_build_object('inserted', false, 'skipped', 'already_this_month');
  END IF;

  WITH ids AS (
    SELECT DISTINCT uid
    FROM (
      SELECT user_id AS uid
      FROM public.planning
      WHERE year = v_year AND month = v_month AND user_id IS NOT NULL AND user_id > 0
      UNION
      SELECT double_id
      FROM public.planning
      WHERE year = v_year AND month = v_month AND double_id IS NOT NULL AND double_id > 0
    ) s
  )
  SELECT
    (SELECT count(*)::integer FROM ids),
    (
      SELECT count(*)::integer
      FROM ids i
      LEFT JOIN public.user_info ui ON ui.user_id = i.uid
      WHERE ui.onoff IS DISTINCT FROM false
         OR ui.declaree IS TRUE
    )
  INTO v_planned, v_declared;

  IF coalesce(v_planned, 0) = 0 THEN
    RETURN jsonb_build_object('inserted', false, 'skipped', 'no_planning', 'planned', 0, 'declared', 0);
  END IF;

  v_pct := round((v_declared::numeric / v_planned::numeric) * 100)::integer;
  v_corps := '📊 Taux de déclaration'
    || E'\n' || public.bureau_msg_line('📊', 'Taux', v_pct::text || ' %', pad)
    || E'\n' || public.bureau_msg_line('👤', 'Planifiés', v_planned::text, pad)
    || E'\n' || public.bureau_msg_line('✅', 'Déclarés', v_declared::text, pad)
    || E'\n' || public.bureau_msg_line('📅', 'Mois', to_char(v_today, 'MM/YYYY'), pad)
    || E'\n' || '💬 Pourrions-nous en déclarer certains autres ?';

  BEGIN
    INSERT INTO public.staff_message (
      titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack
    ) VALUES (
      'Déclaration', v_corps, 'appli', 'bureau', NULL, '{}', '{}', false
    );
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object(
      'inserted', false,
      'skipped', 'already_this_month',
      'planned', v_planned,
      'declared', v_declared
    );
  END;

  RETURN jsonb_build_object('inserted', true, 'planned', v_planned, 'declared', v_declared);
END;
$function$;

CREATE OR REPLACE FUNCTION internal.post_ca_monthly_compare(p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'internal'
AS $function$
DECLARE
  v_today date := internal.paris_today();
  v_hour integer := EXTRACT(HOUR FROM timezone('Europe/Paris', now()))::integer;
  v_year integer;
  v_month integer;
  v_total numeric;
  v_n1 numeric;
  v_n2 numeric;
  v_corps text;
  v_meta jsonb;
BEGIN
  v_year := EXTRACT(YEAR FROM (v_today - 1))::integer;
  v_month := EXTRACT(MONTH FROM (v_today - 1))::integer;

  IF NOT p_force THEN
    IF EXTRACT(DAY FROM v_today)::integer <> 1 THEN
      RETURN jsonb_build_object('inserted', false, 'skipped', 'not_first');
    END IF;
    IF v_hour < 8 OR v_hour > 10 THEN
      RETURN jsonb_build_object('inserted', false, 'skipped', 'wrong_hour', 'hour', v_hour);
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.staff_message sm
    WHERE sm.channel = 'ca'
      AND sm.source = 'appli'
      AND sm.meta ->> 'kind' = 'ca_monthly_compare'
      AND sm.meta ->> 'year' = v_year::text
      AND sm.meta ->> 'month' = v_month::text
  ) THEN
    RETURN jsonb_build_object(
      'inserted', false,
      'skipped', 'already_this_month',
      'year', v_year,
      'month', v_month
    );
  END IF;

  v_total := internal.sum_ca_month_total(v_year, v_month);
  v_n1 := internal.sum_ca_month_total(v_year - 1, v_month);
  v_n2 := internal.sum_ca_month_total(v_year - 2, v_month);

  IF coalesce(v_total, 0) = 0 AND coalesce(v_n1, 0) = 0 AND coalesce(v_n2, 0) = 0 THEN
    RETURN jsonb_build_object(
      'inserted', false,
      'skipped', 'no_data',
      'year', v_year,
      'month', v_month
    );
  END IF;

  v_corps := '📈 CA mensuel'
    || E'\n' || format(
    E'📅 Mois   : %s\n💶 Total  : %s\n📊 vs N-1 : %s\n📊 vs N-2 : %s',
    internal.month_label_fr(v_year, v_month),
    internal.format_euro_fr(v_total),
    internal.format_pct_fr(v_total, v_n1),
    internal.format_pct_fr(v_total, v_n2)
  );

  v_meta := jsonb_build_object(
    'kind', 'ca_monthly_compare',
    'year', v_year,
    'month', v_month,
    'total', v_total,
    'total_n1', v_n1,
    'total_n2', v_n2
  );

  BEGIN
    INSERT INTO public.staff_message (
      titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
    ) VALUES (
      '📈 CA mensuel', v_corps, 'appli', 'ca', NULL, '{}', '{}', false, v_meta
    );
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object(
      'inserted', false,
      'skipped', 'already_this_month',
      'year', v_year,
      'month', v_month
    );
  END;

  RETURN jsonb_build_object(
    'inserted', true,
    'year', v_year,
    'month', v_month,
    'total', v_total,
    'total_n1', v_n1,
    'total_n2', v_n2
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_pwa_staff_message_badge_counts()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  emp_id integer;
  unread_staff integer := 0;
  unread_planning integer := 0;
BEGIN
  emp_id := public.current_employee_id();
  IF emp_id IS NULL OR emp_id <= 0 THEN
    RETURN jsonb_build_object(
      'unread_staff', 0,
      'unread_planning_assigned', 0
    );
  END IF;

  SELECT COUNT(*)::integer
  INTO unread_staff
  FROM public.staff_message AS sm
  LEFT JOIN public.staff_message_ack AS a
    ON a.message_id = sm.id
   AND a.user_id = emp_id
  WHERE sm.channel = 'staff'
    AND (
      CASE
        WHEN sm.require_ack THEN a.acked_at IS NULL
        ELSE a.read_at IS NULL
      END
    );

  SELECT COUNT(*)::integer
  INTO unread_planning
  FROM public.staff_message AS sm
  LEFT JOIN public.staff_message_ack AS a
    ON a.message_id = sm.id
   AND a.user_id = emp_id
  WHERE sm.channel = 'staff'
    AND sm.titre IN ('Planning semaine prochaine', '⚠️ Planning', 'Planning')
    AND (
      CASE
        WHEN sm.require_ack THEN a.acked_at IS NULL
        ELSE a.read_at IS NULL
      END
    );

  RETURN jsonb_build_object(
    'unread_staff', COALESCE(unread_staff, 0),
    'unread_planning_assigned', COALESCE(unread_planning, 0)
  );
END;
$function$;


-- Corps : intitulé dans le message, plus seulement dans le titre
UPDATE public.staff_message
SET corps = '📄 Feuilles niveau bas' || chr(10) || corps
WHERE source = 'appli'
  AND channel = 'bureau'
  AND meta->>'kind' = 'opening_low_feuilles'
  AND corps !~ '^📄[[:space:]]*Feuilles niveau bas';

UPDATE public.staff_message
SET corps = '🎟️ Tickets niveau bas' || chr(10) || corps
WHERE source = 'appli'
  AND channel = 'bureau'
  AND meta->>'kind' = 'opening_low_tickets'
  AND corps !~ '^🎟️[[:space:]]*Tickets niveau bas';

UPDATE public.staff_message
SET corps = CASE
  WHEN titre IN ('✅ Pannes résolues', 'Pannes résolues') THEN '✅ Pannes résolues'
  ELSE '✅ Panne résolue'
END || chr(10) || corps
WHERE source = 'appli'
  AND channel = 'inter'
  AND titre IN ('✅ Panne résolue', '✅ Pannes résolues', 'Panne résolue', 'Pannes résolues')
  AND corps !~ '^✅[[:space:]]*Pannes? résolue';

UPDATE public.staff_message
SET corps = '📈 CA mensuel' || chr(10) || corps
WHERE source = 'appli'
  AND channel = 'ca'
  AND meta->>'kind' = 'ca_monthly_compare'
  AND corps !~ '^📈[[:space:]]*CA mensuel';

UPDATE public.staff_message
SET corps = '📋 Digest Bureau' || chr(10) || corps
WHERE source = 'appli'
  AND channel = 'bureau'
  AND meta->>'kind' = 'bureau_digest'
  AND corps !~ '^📋[[:space:]]*Digest Bureau';

UPDATE public.staff_message
SET corps = '📅 Semaine prochaine' || chr(10) || '💬 ' || corps
WHERE source = 'appli'
  AND channel = 'staff'
  AND titre IN ('Disponibilités', '⚠️ Disponibilités')
  AND corps !~ '^📅';

-- Titres auto : retirer le préfixe ⚠️
UPDATE public.staff_message
SET titre = btrim(regexp_replace(titre, '^⚠️[[:space:]]*', ''))
WHERE source = 'appli'
  AND titre LIKE '⚠️%';
