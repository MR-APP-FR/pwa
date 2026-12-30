-- Keep the RPC name and the deduplication key for installed clients.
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
          WHEN 'ustensiles' THEN 'Ustensiles'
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

  corps := '📋 Manques à l’ouverture'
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
  pad integer := 12; -- Non déclarés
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
    || E'\n' || public.bureau_msg_line('👤', 'Non déclarés',
       (v_planned - v_declared)::text || ' (' || (100 - v_pct)::text || ' %)', pad)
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

-- No historical count inferred. Existing openings stay NULL until edited.
ALTER TABLE public.opening_form ADD COLUMN IF NOT EXISTS avis_google_live integer
  CHECK (avis_google_live >= 0);
ALTER TABLE public.opening_form ALTER COLUMN avis_google_live SET DEFAULT 0;

CREATE OR REPLACE FUNCTION public.adjust_google_reviews(p_site_id integer, p_date date, p_delta integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  emp integer := public.current_employee_id();
  total integer;
BEGIN
  IF emp IS NULL OR p_date IS DISTINCT FROM internal.paris_today()
     OR p_delta IS NULL OR p_delta NOT IN (-1, 1) THEN
    RAISE EXCEPTION 'Invalid review adjustment';
  END IF;
  UPDATE public.opening_form o
     SET avis_google_live = greatest(0, coalesce(o.avis_google_live, 0) + p_delta)
   WHERE o.site_id = p_site_id AND o.date = p_date
     AND EXISTS (
       SELECT 1 FROM public.planning p WHERE p.site_id = p_site_id
        AND p.year = extract(year FROM p_date) AND p.month = extract(month FROM p_date)
        AND p.day = extract(day FROM p_date) AND NOT coalesce(p.closed, false)
        AND emp IN (p.user_id, p.double_id)
     )
     AND NOT EXISTS (SELECT 1 FROM public.closing_form c WHERE c.site_id = p_site_id AND c.date = p_date)
   RETURNING o.avis_google_live INTO total;
  IF NOT FOUND THEN RAISE EXCEPTION 'No active shift'; END IF;
  RETURN total;
END;
$$;
REVOKE ALL ON FUNCTION public.adjust_google_reviews(integer,date,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_google_reviews(integer,date,integer) TO authenticated;

CREATE OR REPLACE FUNCTION internal.google_review_reminders()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  local_time timestamp := timezone('Europe/Paris', now());
  d date := local_time::date;
  recipient record;
BEGIN
  -- Cron uses UTC. Only one of the two runs is 14:00 in Paris.
  IF extract(hour FROM local_time) <> 14 THEN RETURN; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('google_review_reminders')) THEN RETURN; END IF;
  FOR recipient IN
    SELECT DISTINCT o.site_id, u.staff_id
    FROM public.opening_form o
    JOIN public.planning p ON p.site_id = o.site_id AND p.year = extract(year FROM d)
      AND p.month = extract(month FROM d) AND p.day = extract(day FROM d)
    CROSS JOIN LATERAL (VALUES (p.user_id), (p.double_id)) u(staff_id)
    JOIN public."user" staff ON staff.id = u.staff_id
    WHERE o.date = d AND NOT coalesce(p.closed, false) AND coalesce(o.avis_google_live,0) = 0
      AND staff.role IS DISTINCT FROM 'maintenance' AND u.staff_id > 0
      AND NOT EXISTS (SELECT 1 FROM public.closing_form c WHERE c.site_id = o.site_id AND c.date = d)
  LOOP
    PERFORM internal.post_staff_dm_push('google_review_reminder', recipient.site_id, d,
      recipient.staff_id, 'Avis Google',
      'Aucun avis enregistré pour le moment. Pense à proposer aux clients de laisser un avis Google et à le compter sur l’accueil de l’application.');
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION internal.google_review_reminders() FROM PUBLIC, anon, authenticated;
SELECT cron.schedule('google-review-reminder-paris','0 12,13 * * *','select internal.google_review_reminders()');
