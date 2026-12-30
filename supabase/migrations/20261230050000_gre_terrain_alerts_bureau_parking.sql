-- Alertes terrain : Bureau + personne concernée.
-- Ouverture / fermeture manquantes, parking matin/soir, nettoyage Non, vision fail.

-- ---------------------------------------------------------------------------
-- Schéma
-- ---------------------------------------------------------------------------

ALTER TABLE public.opening_late_alert
  ADD COLUMN IF NOT EXISTS bureau_missing_at timestamptz,
  ADD COLUMN IF NOT EXISTS bureau_missing_message_id bigint,
  ADD COLUMN IF NOT EXISTS still_missing_at timestamptz,
  ADD COLUMN IF NOT EXISTS still_missing_message_id bigint;

COMMENT ON COLUMN public.opening_late_alert.bureau_missing_at IS
  'Premier message Bureau : manège pas ouvert, relance envoyée.';
COMMENT ON COLUMN public.opening_late_alert.still_missing_at IS
  'Message Bureau 16h Paris : toujours pas ouvert.';

CREATE TABLE IF NOT EXISTS public.closing_late_alert (
  site_id integer NOT NULL REFERENCES public.site(id) ON DELETE CASCADE,
  date date NOT NULL,
  teneur_user_id integer REFERENCES public."user"(id) ON DELETE SET NULL,
  push_sent_at timestamptz,
  bureau_missing_at timestamptz,
  bureau_missing_message_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, date)
);

COMMENT ON TABLE public.closing_late_alert IS
  'Fermeture absente 30 min après ferme : push teneur + message Bureau.';

ALTER TABLE public.closing_late_alert ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS closing_late_alert_admin_all ON public.closing_late_alert;
CREATE POLICY closing_late_alert_admin_all
  ON public.closing_late_alert
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS closing_late_alert_employee_select ON public.closing_late_alert;
CREATE POLICY closing_late_alert_employee_select
  ON public.closing_late_alert
  FOR SELECT
  TO authenticated
  USING (
    public.current_employee_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.planning AS p
      WHERE p.site_id = closing_late_alert.site_id
        AND p.year = EXTRACT(YEAR FROM closing_late_alert.date)::integer
        AND p.month = EXTRACT(MONTH FROM closing_late_alert.date)::integer
        AND p.day = EXTRACT(DAY FROM closing_late_alert.date)::integer
        AND (p.user_id = public.current_employee_id() OR p.double_id = public.current_employee_id())
    )
  );

REVOKE ALL ON TABLE public.closing_late_alert FROM PUBLIC;
REVOKE ALL ON TABLE public.closing_late_alert FROM anon;
GRANT SELECT ON TABLE public.closing_late_alert TO authenticated;
GRANT ALL ON TABLE public.closing_late_alert TO service_role;

ALTER TABLE public.closing_form
  ADD COLUMN IF NOT EXISTS carte_parking boolean,
  ADD COLUMN IF NOT EXISTS force_parking_lost boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.closing_form.carte_parking IS
  'Carte parking présente dans la caisse à la fermeture (sites carte_parking).';
COMMENT ON COLUMN public.closing_form.force_parking_lost IS
  'Fermeture forcée : carte présente le matin, absente le soir.';

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.parking_evening_state(p_site_id integer, p_date date)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  row public.closing_form%ROWTYPE;
BEGIN
  SELECT * INTO row
  FROM public.closing_form
  WHERE site_id = p_site_id AND date = p_date;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF row.carte_parking IS NOT NULL THEN
    RETURN row.carte_parking;
  END IF;
  IF row.photo_parking_url IS NOT NULL AND btrim(row.photo_parking_url) <> '' THEN
    RETURN true;
  END IF;
  IF row.photo_parking_raison IS NOT NULL AND btrim(row.photo_parking_raison) <> '' THEN
    RETURN false;
  END IF;
  RETURN NULL;
END;
$$;

-- Dernier état connu avant `p_before` (exclu) : matin daily_info puis soir closing.
CREATE OR REPLACE FUNCTION public.parking_last_known(
  p_site_id integer,
  p_before date
)
RETURNS TABLE (
  present boolean,
  event_date date,
  event_user_id integer,
  is_evening boolean
)
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH events AS (
    SELECT
      di.date AS event_date,
      1 AS seq,
      di.carte_parking AS present,
      di.user_id AS event_user_id,
      false AS is_evening
    FROM public.daily_info AS di
    WHERE di.site_id = p_site_id
      AND di.date < p_before
      AND di.carte_parking IS NOT NULL
    UNION ALL
    SELECT
      cf.date,
      2,
      public.parking_evening_state(p_site_id, cf.date),
      cf.user_id,
      true
    FROM public.closing_form AS cf
    WHERE cf.site_id = p_site_id
      AND cf.date < p_before
  )
  SELECT e.present, e.event_date, e.event_user_id, e.is_evening
  FROM events AS e
  WHERE e.present IS NOT NULL
  ORDER BY e.event_date DESC, e.seq DESC
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.site_closing_deadline_at(p_site_id integer, p_date date)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  ferme_raw text;
  ferme_time text;
BEGIN
  ferme_raw := NULLIF(btrim(public.site_clock(p_site_id, p_date, 'ferme')), '');
  IF ferme_raw IS NULL OR ferme_raw !~ '^\d{1,2}:\d{2}(:\d{2})?$' THEN
    RETURN NULL;
  END IF;
  ferme_time := CASE
    WHEN length(ferme_raw) = 5 THEN ferme_raw || ':00'
    ELSE ferme_raw
  END;
  RETURN (p_date::text || ' ' || ferme_time)::timestamp AT TIME ZONE 'Europe/Paris';
END;
$$;

CREATE OR REPLACE FUNCTION internal.post_bureau_kind(
  p_kind text,
  p_site_id integer,
  p_date date,
  p_titre text,
  p_corps text,
  p_extra jsonb DEFAULT '{}'::jsonb
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  msg_id bigint;
BEGIN
  SELECT sm.id INTO msg_id
  FROM public.staff_message AS sm
  WHERE sm.channel = 'bureau'
    AND sm.meta->>'kind' = p_kind
    AND (sm.meta->>'site_id')::integer = p_site_id
    AND sm.meta->>'date' = p_date::text
  LIMIT 1;
  IF msg_id IS NOT NULL THEN
    RETURN msg_id;
  END IF;

  INSERT INTO public.staff_message (
    titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
  ) VALUES (
    p_titre,
    p_corps,
    'appli',
    'bureau',
    NULL,
    '{}'::integer[],
    '{}'::integer[],
    false,
    jsonb_build_object('kind', p_kind, 'site_id', p_site_id, 'date', p_date::text) || COALESCE(p_extra, '{}'::jsonb)
  )
  RETURNING id INTO msg_id;
  RETURN msg_id;
END;
$$;

CREATE OR REPLACE FUNCTION internal.post_staff_dm_push(
  p_kind text,
  p_site_id integer,
  p_date date,
  p_user_id integer,
  p_titre text,
  p_corps text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF p_user_id IS NULL OR p_user_id <= 0 THEN
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.staff_message AS sm
    WHERE sm.channel = 'staff'
      AND sm.meta->>'kind' = p_kind
      AND (sm.meta->>'site_id')::integer = p_site_id
      AND sm.meta->>'date' = p_date::text
      AND (sm.meta->>'user_id')::integer = p_user_id
  ) THEN
    RETURN;
  END IF;

  INSERT INTO public.staff_message (
    titre, corps, source, channel, auteur_uuid, site_ids, user_ids, require_ack, meta
  ) VALUES (
    p_titre,
    p_corps,
    'appli',
    'staff',
    NULL,
    '{}'::integer[],
    ARRAY[p_user_id]::integer[],
    false,
    jsonb_build_object(
      'kind', p_kind,
      'site_id', p_site_id,
      'date', p_date::text,
      'user_id', p_user_id
    )
  );

  PERFORM internal.invoke_edge_json(
    'staff-push',
    jsonb_build_object(
      'pushes', jsonb_build_array(
        jsonb_build_object(
          'userId', p_user_id,
          'title', p_titre,
          'body', p_corps,
          'url', '/messages'
        )
      )
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION internal.post_bureau_kind(text, integer, date, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION internal.post_staff_dm_push(text, integer, date, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION internal.post_bureau_kind(text, integer, date, text, text, jsonb) TO postgres, supabase_admin, service_role;
GRANT EXECUTE ON FUNCTION internal.post_staff_dm_push(text, integer, date, integer, text, text) TO postgres, supabase_admin, service_role;

-- ---------------------------------------------------------------------------
-- Relances ouverture / fermeture (appel Edge service role)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.notify_opening_missing(
  p_site_id integer,
  p_date date,
  p_user_id integer,
  p_still boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  site_label text;
  staff_name text;
  corps text;
  msg_id bigint;
  pad integer := 7;
  closed boolean;
BEGIN
  SELECT COALESCE(p.closed, false) INTO closed
  FROM public.planning AS p
  WHERE p.site_id = p_site_id
    AND p.year = EXTRACT(YEAR FROM p_date)::integer
    AND p.month = EXTRACT(MONTH FROM p_date)::integer
    AND p.day = EXTRACT(DAY FROM p_date)::integer
  LIMIT 1;
  IF COALESCE(closed, false) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.opening_form
    WHERE site_id = p_site_id AND date = p_date
  ) THEN
    RETURN;
  END IF;

  SELECT s.name INTO site_label FROM public.site s WHERE s.id = p_site_id;
  staff_name := COALESCE(public.employee_bureau_short_name(p_user_id), '-');

  IF p_still THEN
    corps := '⏰ Toujours pas ouvert'
      || chr(10) || public.bureau_msg_common_lines(site_label, staff_name, p_date, pad)
      || chr(10) || public.bureau_msg_line('📣', 'Relance', staff_name || ' déjà prévenue', pad);
    msg_id := internal.post_bureau_kind(
      'opening_still_missing', p_site_id, p_date, 'Ouverture', corps
    );
    INSERT INTO public.opening_late_alert (site_id, date, teneur_user_id, still_missing_at, still_missing_message_id)
    VALUES (p_site_id, p_date, p_user_id, now(), msg_id)
    ON CONFLICT (site_id, date) DO UPDATE
      SET still_missing_at = COALESCE(public.opening_late_alert.still_missing_at, EXCLUDED.still_missing_at),
          still_missing_message_id = COALESCE(public.opening_late_alert.still_missing_message_id, EXCLUDED.still_missing_message_id),
          teneur_user_id = COALESCE(public.opening_late_alert.teneur_user_id, EXCLUDED.teneur_user_id);
  ELSE
    corps := '⏰ Manège pas ouvert'
      || chr(10) || public.bureau_msg_common_lines(site_label, staff_name, p_date, pad)
      || chr(10) || public.bureau_msg_line('📣', 'Relance', 'envoyée à ' || staff_name, pad);
    msg_id := internal.post_bureau_kind(
      'opening_missing', p_site_id, p_date, 'Ouverture', corps
    );
    INSERT INTO public.opening_late_alert (site_id, date, teneur_user_id, bureau_missing_at, bureau_missing_message_id)
    VALUES (p_site_id, p_date, p_user_id, now(), msg_id)
    ON CONFLICT (site_id, date) DO UPDATE
      SET bureau_missing_at = COALESCE(public.opening_late_alert.bureau_missing_at, EXCLUDED.bureau_missing_at),
          bureau_missing_message_id = COALESCE(public.opening_late_alert.bureau_missing_message_id, EXCLUDED.bureau_missing_message_id),
          teneur_user_id = COALESCE(public.opening_late_alert.teneur_user_id, EXCLUDED.teneur_user_id);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_closing_missing(
  p_site_id integer,
  p_date date,
  p_user_id integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  site_label text;
  staff_name text;
  corps text;
  msg_id bigint;
  pad integer := 7;
  closed boolean;
BEGIN
  SELECT COALESCE(p.closed, false) INTO closed
  FROM public.planning AS p
  WHERE p.site_id = p_site_id
    AND p.year = EXTRACT(YEAR FROM p_date)::integer
    AND p.month = EXTRACT(MONTH FROM p_date)::integer
    AND p.day = EXTRACT(DAY FROM p_date)::integer
  LIMIT 1;
  IF COALESCE(closed, false) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.closing_form
    WHERE site_id = p_site_id AND date = p_date
  ) THEN
    RETURN;
  END IF;

  SELECT s.name INTO site_label FROM public.site s WHERE s.id = p_site_id;
  staff_name := COALESCE(public.employee_bureau_short_name(p_user_id), '-');

  corps := '⏰ Manège pas fermé'
    || chr(10) || public.bureau_msg_common_lines(site_label, staff_name, p_date, pad)
    || chr(10) || public.bureau_msg_line('📣', 'Relance', 'envoyée à ' || staff_name, pad);
  msg_id := internal.post_bureau_kind(
    'closing_missing', p_site_id, p_date, 'Fermeture', corps
  );

  INSERT INTO public.closing_late_alert (
    site_id, date, teneur_user_id, push_sent_at, bureau_missing_at, bureau_missing_message_id
  ) VALUES (
    p_site_id, p_date, p_user_id, now(), now(), msg_id
  )
  ON CONFLICT (site_id, date) DO UPDATE
    SET push_sent_at = COALESCE(public.closing_late_alert.push_sent_at, EXCLUDED.push_sent_at),
        bureau_missing_at = COALESCE(public.closing_late_alert.bureau_missing_at, EXCLUDED.bureau_missing_at),
        bureau_missing_message_id = COALESCE(public.closing_late_alert.bureau_missing_message_id, EXCLUDED.bureau_missing_message_id),
        teneur_user_id = COALESCE(public.closing_late_alert.teneur_user_id, EXCLUDED.teneur_user_id);
END;
$$;

REVOKE ALL ON FUNCTION public.notify_opening_missing(integer, date, integer, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.notify_opening_missing(integer, date, integer, boolean) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_opening_missing(integer, date, integer, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.notify_closing_missing(integer, date, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.notify_closing_missing(integer, date, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_closing_missing(integer, date, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- Parking matin
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.report_parking_card_missing(p_site_id integer, p_date date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  emp_id integer;
  site_label text;
  site_label_display text;
  teneur_name text;
  corps text;
  zone_corps text;
  dm_corps text;
  zone_site_ids integer[];
  pad integer := 8;
  last_present boolean;
  last_user integer;
  last_evening boolean;
  last_first text;
  morning_kind text;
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

  SELECT s.name INTO site_label FROM public.site s WHERE s.id = p_site_id;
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

  SELECT k.present, k.event_user_id, k.is_evening
  INTO last_present, last_user, last_evening
  FROM public.parking_last_known(p_site_id, p_date) AS k;

  IF last_present IS FALSE THEN
    morning_kind := 'parking_card_still_missing';
    corps := '🅿️ Carte parking toujours absente'
      || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
      || chr(10) || public.bureau_msg_line('🕘', 'Dernier état', 'déjà absente', pad);
  ELSIF last_present IS TRUE THEN
    morning_kind := 'parking_card_missing';
    corps := '🅿️ Carte parking absente ce matin'
      || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
      || chr(10) || public.bureau_msg_line(
           '🕘',
           CASE WHEN last_evening THEN 'Dernier soir' ELSE 'Dernier matin' END,
           'présente',
           pad
         );
  ELSE
    morning_kind := 'parking_card_missing';
    corps := '🅿️ Carte parking absente'
      || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad);
  END IF;

  PERFORM internal.post_bureau_kind(
    morning_kind, p_site_id, p_date, 'Carte Parking', corps
  );

  zone_site_ids := public.message_zone_site_ids(p_site_id);
  IF NOT EXISTS (
    SELECT 1 FROM public.staff_message sm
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
      'Carte parking', zone_corps, 'appli', 'staff', NULL, zone_site_ids, '{}'::integer[], false,
      jsonb_build_object('kind', 'parking_card_missing_zone', 'site_id', p_site_id, 'date', p_date::text)
    );
  END IF;

  -- Dernier état = présente : prévenir la personne qui l'avait déclarée (souvent la fermeture veille).
  IF last_present IS TRUE AND last_user IS NOT NULL THEN
    SELECT COALESCE(
      NULLIF(btrim(ui.first_name), ''),
      NULLIF(split_part(btrim(COALESCE(public.employee_display_name(last_user), '')), ' ', 1), ''),
      'toi'
    )
    INTO last_first
    FROM (SELECT last_user AS id) AS req
    LEFT JOIN public.user_info ui ON ui.user_id = req.id;

    dm_corps := 'Bonjour ' || last_first
      || ', la carte parking de ' || site_label_display
      || CASE
           WHEN last_evening THEN ' était notée présente à ta fermeture'
           ELSE ' était notée présente'
         END
      || '. Ce matin elle est absente. Tu sais où elle est ? Merci de prévenir le bureau.';
    PERFORM internal.post_staff_dm_push(
      'parking_card_lost_overnight_dm', p_site_id, p_date, last_user, 'Carte parking', dm_corps
    );
  END IF;
END;
$$;

COMMENT ON FUNCTION public.report_parking_card_missing(integer, date) IS
  'Ouverture : Bureau (absente / toujours absente) + zone. Si le dernier état connu était présente : DM + push à cette personne.';

REVOKE ALL ON FUNCTION public.report_parking_card_missing(integer, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.report_parking_card_missing(integer, date) FROM anon;
GRANT EXECUTE ON FUNCTION public.report_parking_card_missing(integer, date) TO authenticated;

CREATE OR REPLACE FUNCTION public.report_parking_card_present(p_site_id integer, p_date date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  emp_id integer;
  site_label text;
  teneur_name text;
  corps text;
  pad integer := 8;
  last_present boolean;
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

  SELECT k.present INTO last_present
  FROM public.parking_last_known(p_site_id, p_date) AS k;

  -- Retrouvée seulement si le dernier état connu était absente. Sinon : rien, plus de relance.
  IF last_present IS NOT FALSE THEN
    RETURN;
  END IF;

  SELECT s.name INTO site_label FROM public.site s WHERE s.id = p_site_id;
  SELECT public.employee_display_name(p.user_id)
  INTO teneur_name
  FROM public.planning AS p
  WHERE p.site_id = p_site_id
    AND p.year = EXTRACT(YEAR FROM p_date)::integer
    AND p.month = EXTRACT(MONTH FROM p_date)::integer
    AND p.day = EXTRACT(DAY FROM p_date)::integer
  LIMIT 1;

  corps := '🅿️ Carte parking retrouvée'
    || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
    || chr(10) || public.bureau_msg_line('🕘', 'Matin', 'présente', pad);
  PERFORM internal.post_bureau_kind(
    'parking_card_found', p_site_id, p_date, 'Carte Parking', corps
  );
END;
$$;

COMMENT ON FUNCTION public.report_parking_card_present(integer, date) IS
  'Ouverture : si la carte était absente, Bureau retrouvée. Ensuite plus de relance tant qu''elle n''est pas de nouveau déclarée absente.';

REVOKE ALL ON FUNCTION public.report_parking_card_present(integer, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.report_parking_card_present(integer, date) FROM anon;
GRANT EXECUTE ON FUNCTION public.report_parking_card_present(integer, date) TO authenticated;

-- ---------------------------------------------------------------------------
-- Parking soir
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.report_closing_parking_card(
  p_site_id integer,
  p_date date,
  p_present boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  emp_id integer;
  site_label text;
  site_label_display text;
  teneur_name text;
  corps text;
  pad integer := 8;
  morning boolean;
  morning_user integer;
  morning_first text;
  last_present boolean;
BEGIN
  emp_id := public.current_employee_id();
  IF emp_id IS NULL THEN
    RAISE EXCEPTION 'Compte non lié à un employé';
  END IF;
  IF p_present IS NULL THEN
    RAISE EXCEPTION 'Présence carte parking obligatoire';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.planning p
    WHERE p.site_id = p_site_id
      AND p.year = EXTRACT(YEAR FROM p_date)::integer
      AND p.month = EXTRACT(MONTH FROM p_date)::integer
      AND p.day = EXTRACT(DAY FROM p_date)::integer
      AND (p.user_id = emp_id OR p.double_id = emp_id)
  ) THEN
    RAISE EXCEPTION 'Pas de mission ce jour sur ce site';
  END IF;

  SELECT s.name INTO site_label FROM public.site s WHERE s.id = p_site_id;
  site_label_display := initcap(lower(COALESCE(site_label, '-')));

  SELECT public.employee_display_name(p.user_id)
  INTO teneur_name
  FROM public.planning p
  WHERE p.site_id = p_site_id
    AND p.year = EXTRACT(YEAR FROM p_date)::integer
    AND p.month = EXTRACT(MONTH FROM p_date)::integer
    AND p.day = EXTRACT(DAY FROM p_date)::integer
  LIMIT 1;

  SELECT di.carte_parking, di.user_id
  INTO morning, morning_user
  FROM public.daily_info di
  WHERE di.site_id = p_site_id AND di.date = p_date
  ORDER BY di.submitted_at ASC
  LIMIT 1;

  SELECT k.present INTO last_present
  FROM public.parking_last_known(p_site_id, p_date) AS k;

  IF p_present IS TRUE AND (morning IS FALSE OR (morning IS NULL AND last_present IS FALSE)) THEN
    corps := '🅿️ Carte parking retrouvée'
      || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
      || chr(10) || public.bureau_msg_line(
           '🕘', 'Matin',
           CASE WHEN morning IS FALSE THEN 'absente' ELSE 'non renseigné' END,
           pad
         )
      || chr(10) || public.bureau_msg_line('🌙', 'Soir', 'présente', pad);
    PERFORM internal.post_bureau_kind(
      'parking_card_found', p_site_id, p_date, 'Carte Parking', corps
    );
    RETURN;
  END IF;

  -- Déjà retrouvée ce matin : plus de message Bureau.
  IF p_present IS TRUE THEN
    RETURN;
  END IF;

  IF p_present IS FALSE AND morning IS TRUE THEN
    corps := '🅿️ Carte parking perdue dans la journée'
      || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
      || chr(10) || public.bureau_msg_line('🕘', 'Matin', 'présente', pad)
      || chr(10) || public.bureau_msg_line('🌙', 'Soir', 'absente', pad);
    PERFORM internal.post_bureau_kind(
      'parking_card_lost_day', p_site_id, p_date, 'Carte Parking', corps
    );

    IF morning_user IS NOT NULL THEN
      SELECT COALESCE(
        NULLIF(btrim(ui.first_name), ''),
        NULLIF(split_part(btrim(COALESCE(public.employee_display_name(morning_user), '')), ' ', 1), ''),
        'toi'
      )
      INTO morning_first
      FROM (SELECT morning_user AS id) AS req
      LEFT JOIN public.user_info ui ON ui.user_id = req.id;

      PERFORM internal.post_staff_dm_push(
        'parking_card_lost_day_dm',
        p_site_id,
        p_date,
        morning_user,
        'Carte parking',
        'Bonjour ' || morning_first
          || ', ce matin la carte parking de ' || site_label_display
          || ' était présente. Ce soir elle est absente. Tu sais où elle est ? Merci de prévenir le bureau.'
      );
    END IF;
    RETURN;
  END IF;

  IF p_present IS FALSE THEN
    corps := '🅿️ Carte parking absente à la fermeture'
      || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
      || chr(10) || public.bureau_msg_line(
           '🕘', 'Matin',
           CASE
             WHEN morning IS FALSE OR last_present IS FALSE THEN 'déjà absente'
             ELSE 'non renseigné'
           END,
           pad
         );
    PERFORM internal.post_bureau_kind(
      CASE
        WHEN morning IS FALSE OR last_present IS FALSE THEN 'parking_card_still_missing_evening'
        ELSE 'parking_card_missing_evening'
      END,
      p_site_id, p_date, 'Carte Parking', corps
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.report_closing_parking_card(integer, date, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.report_closing_parking_card(integer, date, boolean) FROM anon;
GRANT EXECUTE ON FUNCTION public.report_closing_parking_card(integer, date, boolean) TO authenticated;

COMMENT ON FUNCTION public.report_closing_parking_card(integer, date, boolean) IS
  'Fermeture : Bureau selon matin/soir. Perdue dans la journée → DM à la personne qui a ouvert. Retrouvée → Bureau. Dès qu''elle est retrouvée, plus de relance.';

-- ---------------------------------------------------------------------------
-- Nettoyage Non
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.report_closing_nettoyage_skipped(
  p_site_id integer,
  p_date date,
  p_reason text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  emp_id integer;
  site_label text;
  teneur_name text;
  corps text;
  pad integer := 7;
  reason text;
BEGIN
  emp_id := public.current_employee_id();
  IF emp_id IS NULL THEN
    RAISE EXCEPTION 'Compte non lié à un employé';
  END IF;
  reason := COALESCE(nullif(btrim(p_reason), ''), '-');

  IF NOT EXISTS (
    SELECT 1 FROM public.planning p
    WHERE p.site_id = p_site_id
      AND p.year = EXTRACT(YEAR FROM p_date)::integer
      AND p.month = EXTRACT(MONTH FROM p_date)::integer
      AND p.day = EXTRACT(DAY FROM p_date)::integer
      AND (p.user_id = emp_id OR p.double_id = emp_id)
  ) THEN
    RAISE EXCEPTION 'Pas de mission ce jour sur ce site';
  END IF;

  SELECT s.name INTO site_label FROM public.site s WHERE s.id = p_site_id;
  SELECT public.employee_display_name(p.user_id)
  INTO teneur_name
  FROM public.planning p
  WHERE p.site_id = p_site_id
    AND p.year = EXTRACT(YEAR FROM p_date)::integer
    AND p.month = EXTRACT(MONTH FROM p_date)::integer
    AND p.day = EXTRACT(DAY FROM p_date)::integer
  LIMIT 1;

  corps := '🧹 Nettoyage non fait'
    || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
    || chr(10) || public.bureau_msg_line('💬', 'Raison', reason, pad);

  PERFORM internal.post_bureau_kind(
    'closing_nettoyage_skipped', p_site_id, p_date, 'Fermeture', corps
  );
END;
$$;

REVOKE ALL ON FUNCTION public.report_closing_nettoyage_skipped(integer, date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.report_closing_nettoyage_skipped(integer, date, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.report_closing_nettoyage_skipped(integer, date, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- Vision fail → Bureau (Edge)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.notify_closing_vision_fail_bureau(
  p_site_id integer,
  p_date date,
  p_scope text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  site_label text;
  teneur_name text;
  corps text;
  pad integer := 6;
  kind text;
  headline text;
BEGIN
  SELECT s.name INTO site_label FROM public.site s WHERE s.id = p_site_id;
  SELECT public.employee_display_name(cf.user_id)
  INTO teneur_name
  FROM public.closing_form cf
  WHERE cf.site_id = p_site_id AND cf.date = p_date;

  IF p_scope = 'seau' THEN
    kind := 'closing_vision_seau_fail';
    headline := '🪣 Photo seau à revoir';
  ELSIF p_scope = 'parking' THEN
    kind := 'closing_vision_parking_fail';
    headline := '🅿️ Photo parking à revoir';
  ELSE
    RETURN;
  END IF;

  corps := headline
    || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad);
  PERFORM internal.post_bureau_kind(kind, p_site_id, p_date, 'Fermeture', corps);
END;
$$;

REVOKE ALL ON FUNCTION public.notify_closing_vision_fail_bureau(integer, date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.notify_closing_vision_fail_bureau(integer, date, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_closing_vision_fail_bureau(integer, date, text) TO service_role;

-- ---------------------------------------------------------------------------
-- Fermeture forcée + carte perdue dans la journée
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.report_forced_closing_to_bureau(integer, date, text, integer, boolean, boolean, double precision, double precision);

CREATE OR REPLACE FUNCTION public.report_forced_closing_to_bureau(
  p_site_id integer,
  p_date date,
  p_reason text,
  p_distance_m integer DEFAULT NULL,
  p_early boolean DEFAULT false,
  p_geo_failed boolean DEFAULT false,
  p_client_lat double precision DEFAULT NULL,
  p_client_lng double precision DEFAULT NULL,
  p_parking_lost boolean DEFAULT false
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
  pad integer := 18;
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

  IF p_distance_m IS NULL
     AND COALESCE(p_early, false) IS NOT TRUE
     AND COALESCE(p_geo_failed, false) IS NOT TRUE
     AND COALESCE(p_parking_lost, false) IS NOT TRUE THEN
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
    SELECT 1 FROM public.planning p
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
  FROM public.site s WHERE s.id = p_site_id;
  IF site_label IS NULL THEN
    RAISE EXCEPTION 'Site introuvable';
  END IF;

  SELECT of.client_lat, of.client_lng INTO open_lat, open_lng
  FROM public.opening_form of
  WHERE of.site_id = p_site_id AND of.date = p_date;

  SELECT public.employee_display_name(p.user_id) INTO teneur_name
  FROM public.planning p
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
    ELSE NULL
  END;
  IF COALESCE(p_early, false) THEN
    motif := CASE
      WHEN motif IS NULL THEN 'fermeture forcée avant l''heure prévue'
      ELSE motif || ', avant l''heure prévue'
    END;
  END IF;
  IF COALESCE(p_parking_lost, false) THEN
    motif := CASE
      WHEN motif IS NULL THEN 'fermeture forcée (carte parking absente)'
      ELSE motif || ', carte parking absente'
    END;
  END IF;

  corps := '🔒 Fermeture forcée'
    || chr(10) || public.bureau_msg_common_lines(site_label, teneur_name, p_date, pad)
    || chr(10) || public.bureau_msg_line('💬', 'Raison', reason, pad)
    || chr(10) || public.bureau_msg_line('🕒', 'Heure de fermeture', public.format_paris_hm(closed_at), pad);

  payload := jsonb_strip_nulls(jsonb_build_object(
    'kind', 'forced_closing',
    'site_id', p_site_id,
    'distance_m', p_distance_m,
    'early', COALESCE(p_early, false),
    'geo_failed', COALESCE(p_geo_failed, false),
    'parking_lost', COALESCE(p_parking_lost, false),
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
    'Fermeture', corps, 'appli', 'bureau', NULL, '{}'::integer[], '{}'::integer[], false, payload
  );
END;
$$;

REVOKE ALL ON FUNCTION public.report_forced_closing_to_bureau(integer, date, text, integer, boolean, boolean, double precision, double precision, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.report_forced_closing_to_bureau(integer, date, text, integer, boolean, boolean, double precision, double precision, boolean) FROM anon;
GRANT EXECUTE ON FUNCTION public.report_forced_closing_to_bureau(integer, date, text, integer, boolean, boolean, double precision, double precision, boolean) TO authenticated;

-- ---------------------------------------------------------------------------
-- Pastilles CRM : retard ouverture + fermeture (ferme + 30 min)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_crm_badge_counts(p_now timestamp with time zone DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  paris_ts timestamp;
  paris_date date;
  y integer;
  m integer;
  d integer;
  late_opening integer := 0;
  late_closing integer := 0;
  bureau_unread integer := 0;
  uid uuid;
  seen_at timestamptz;
BEGIN
  IF NOT public.is_admin() THEN
    RETURN jsonb_build_object(
      'late_opening', 0,
      'late_closing', 0,
      'bureau_unread', 0
    );
  END IF;

  paris_ts := timezone('Europe/Paris', p_now);
  paris_date := paris_ts::date;
  y := EXTRACT(YEAR FROM paris_ts)::integer;
  m := EXTRACT(MONTH FROM paris_ts)::integer;
  d := EXTRACT(DAY FROM paris_ts)::integer;

  SELECT COUNT(*)::integer
  INTO late_opening
  FROM (
    SELECT DISTINCT ON (p.site_id) p.site_id
    FROM public.planning AS p
    CROSS JOIN LATERAL (
      SELECT public.site_clock(p.site_id, paris_date, 'ouvre') AS ouvre
    ) AS clk
    WHERE p.year = y AND p.month = m AND p.day = d
      AND COALESCE(p.closed, false) IS NOT TRUE
      AND (p.user_id IS NOT NULL OR p.double_id IS NOT NULL)
      AND NOT EXISTS (
        SELECT 1 FROM public.opening_form oform
        WHERE oform.site_id = p.site_id AND oform.date = paris_date
      )
      AND NULLIF(btrim(clk.ouvre), '') IS NOT NULL
      AND clk.ouvre ~ '^\d{1,2}:\d{2}(:\d{2})?$'
      AND p_now > (
        (
          paris_date::text || ' ' ||
          CASE WHEN length(btrim(clk.ouvre)) = 5 THEN btrim(clk.ouvre) || ':00' ELSE btrim(clk.ouvre) END
        )::timestamp AT TIME ZONE 'Europe/Paris'
      )
    ORDER BY p.site_id
  ) AS late_sites;

  SELECT COUNT(*)::integer
  INTO late_closing
  FROM (
    SELECT DISTINCT ON (p.site_id) p.site_id
    FROM public.planning AS p
    WHERE p.year = y AND p.month = m AND p.day = d
      AND COALESCE(p.closed, false) IS NOT TRUE
      AND (p.user_id IS NOT NULL OR p.double_id IS NOT NULL)
      AND NOT EXISTS (
        SELECT 1 FROM public.closing_form cform
        WHERE cform.site_id = p.site_id AND cform.date = paris_date
      )
      AND public.site_closing_deadline_at(p.site_id, paris_date) IS NOT NULL
      AND p_now > (public.site_closing_deadline_at(p.site_id, paris_date) + interval '30 minutes')
    ORDER BY p.site_id
  ) AS late_close_sites;

  uid := auth.uid();
  IF uid IS NOT NULL THEN
    SELECT c.bureau_seen_at INTO seen_at
    FROM public.admin_message_cursor AS c
    WHERE c.auth_uid = uid;

    IF seen_at IS NULL THEN
      INSERT INTO public.admin_message_cursor (auth_uid, bureau_seen_at, updated_at)
      VALUES (uid, p_now, p_now)
      ON CONFLICT (auth_uid) DO UPDATE
        SET bureau_seen_at = EXCLUDED.bureau_seen_at,
            updated_at = EXCLUDED.updated_at;
      bureau_unread := 0;
    ELSE
      SELECT COUNT(*)::integer INTO bureau_unread
      FROM public.staff_message AS sm
      WHERE sm.channel = 'bureau' AND sm.publie_at > seen_at;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'late_opening', COALESCE(late_opening, 0),
    'late_closing', COALESCE(late_closing, 0),
    'bureau_unread', COALESCE(bureau_unread, 0)
  );
END;
$$;

COMMENT ON FUNCTION public.get_crm_badge_counts(timestamptz) IS
  'Admin : pastilles ouverture en retard, fermeture absente 30 min après ferme, bureau non lu.';

GRANT EXECUTE ON FUNCTION public.site_clock(integer, date, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.site_closing_deadline_at(integer, date) TO service_role, authenticated;
GRANT EXECUTE ON FUNCTION public.parking_evening_state(integer, date) TO service_role, authenticated;
GRANT EXECUTE ON FUNCTION public.parking_last_known(integer, date) TO service_role, authenticated;

-- Cron fermeture
DO $$
DECLARE
  jid bigint;
BEGIN
  SELECT jobid INTO jid FROM cron.job WHERE jobname = 'closing-late-every-15m';
  IF jid IS NOT NULL THEN
    PERFORM cron.unschedule(jid);
  END IF;
EXCEPTION WHEN undefined_table THEN
  NULL;
END;
$$;

SELECT cron.schedule(
  'closing-late-every-15m',
  '*/15 * * * *',
  $$SELECT internal.invoke_edge('closing-late');$$
);
