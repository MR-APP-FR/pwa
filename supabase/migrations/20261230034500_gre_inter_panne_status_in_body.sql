-- Canal Inter : le titre « ⚠️ Panne » n'est plus affiché dans la bulle.
-- Le statut revient en tête de corps (`🔧 Panne` / `🚨 Panne urgente`).

CREATE OR REPLACE FUNCTION public.notify_inter_panne_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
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
    CASE WHEN NEW.urgent THEN '⚠️ Panne urgente' ELSE '⚠️ Panne' END,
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
$$;

COMMENT ON FUNCTION public.notify_inter_panne_created() IS
  'Message canal Inter à la création : titre ⚠️ (interne) + corps 🔧/🚨 + champs.';

UPDATE public.staff_message AS sm
SET corps = CASE
  WHEN sm.titre = '⚠️ Panne urgente' OR COALESCE((sm.meta->>'urgent')::boolean, false)
    THEN '🚨 Panne urgente'
  ELSE '🔧 Panne'
END || chr(10) || sm.corps
WHERE sm.source = 'appli'
  AND sm.channel = 'inter'
  AND sm.titre IN ('⚠️ Panne', '⚠️ Panne urgente')
  AND sm.corps !~ '^(🔧[[:space:]]*Panne|🚨[[:space:]]*Panne urgente)';
