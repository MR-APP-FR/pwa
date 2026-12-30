-- Seule la direction décide des sites accessibles. Les anciennes lignes mêlent
-- plusieurs origines : ne pas les copier comme des souhaits déclarés.
ALTER TABLE public."user" ADD COLUMN sites_configured boolean NOT NULL DEFAULT false;

DROP POLICY IF EXISTS "user_info_sites employee insert own" ON public.user_info_sites;
DROP POLICY IF EXISTS "user_info_sites employee delete own" ON public.user_info_sites;

-- Compatibilité des anciens CRM. Le calcul du score continue à retirer les
-- manèges inactifs. Une consultation du planning ne doit rien écrire.
CREATE OR REPLACE FUNCTION public.maybe_refresh_user_info_sites_from_planning()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$ SELECT '{"refreshed":false,"inserted":0,"deleted":0}'::jsonb $$;
REVOKE ALL ON FUNCTION public.maybe_refresh_user_info_sites_from_planning() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.maybe_refresh_user_info_sites_from_planning() TO service_role;

CREATE TABLE public.user_site_preferences (
  user_info_id integer NOT NULL REFERENCES public.user_info(id) ON DELETE CASCADE,
  site_id integer NOT NULL REFERENCES public.site(id) ON DELETE CASCADE,
  PRIMARY KEY (user_info_id, site_id)
);
CREATE INDEX user_site_preferences_site_idx ON public.user_site_preferences(site_id);
ALTER TABLE public.user_site_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_site_preferences FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.user_site_preferences TO authenticated;
GRANT SELECT ON public.user_site_preferences TO service_role;

CREATE POLICY "preferences read admin or own" ON public.user_site_preferences
FOR SELECT TO authenticated USING (
  (SELECT public.is_admin()) OR user_info_id IN (
    SELECT id FROM public.user_info WHERE user_id = (SELECT public.current_employee_id())
  )
);
CREATE POLICY "preferences insert own" ON public.user_site_preferences
FOR INSERT TO authenticated WITH CHECK (
  user_info_id IN (SELECT id FROM public.user_info WHERE user_id = (SELECT public.current_employee_id()))
  AND site_id IN (SELECT id FROM public.site WHERE statut = 'actif')
);
CREATE POLICY "preferences delete own" ON public.user_site_preferences
FOR DELETE TO authenticated USING (
  user_info_id IN (SELECT id FROM public.user_info WHERE user_id = (SELECT public.current_employee_id()))
);

-- Remplacement atomique. L'identité ne vient jamais du navigateur.
CREATE FUNCTION public.set_my_site_preferences(p_site_ids integer[])
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_info_id integer;
BEGIN
  SELECT id INTO STRICT v_info_id FROM public.user_info
    WHERE user_id = (SELECT public.current_employee_id()) FOR UPDATE;
  IF p_site_ids IS NULL THEN RAISE EXCEPTION 'Liste de souhaits manquante'; END IF;
  DELETE FROM public.user_site_preferences
    WHERE user_info_id = v_info_id AND NOT (site_id = ANY(p_site_ids));
  INSERT INTO public.user_site_preferences(user_info_id, site_id)
    SELECT DISTINCT v_info_id, id FROM unnest(p_site_ids) AS ids(id)
    ON CONFLICT DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION public.set_my_site_preferences(integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_my_site_preferences(integer[]) TO authenticated;

-- Deux fiches ouvertes en parallèle ne remplacent pas la liste entière.
-- Le verrou sérialise les changements. Le trigger existant valide les ajouts.
CREATE FUNCTION public.apply_staff_site_changes(
  p_user_info_id integer, p_add integer[], p_remove integer[]
)
RETURNS integer[] LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_user_id integer;
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Accès réservé à la direction' USING ERRCODE = '42501';
  END IF;
  IF p_add IS NULL OR p_remove IS NULL OR p_add && p_remove THEN
    RAISE EXCEPTION 'Modification des sites invalide';
  END IF;
  SELECT user_id INTO STRICT v_user_id FROM public.user_info WHERE id = p_user_info_id FOR UPDATE;
  DELETE FROM public.user_info_sites
    WHERE user_info_id = p_user_info_id AND site_id = ANY(p_remove);
  INSERT INTO public.user_info_sites(user_info_id, site_id)
    SELECT DISTINCT p_user_info_id, id FROM unnest(p_add) AS ids(id)
    ON CONFLICT (user_info_id, site_id) DO NOTHING;
  -- Une liste vidée explicitement n'ouvre pas tous les sites aux nouveaux.
  UPDATE public."user" SET sites_configured = true WHERE id = v_user_id AND NOT sites_configured;
  RETURN ARRAY(SELECT site_id FROM public.user_info_sites
    WHERE user_info_id = p_user_info_id ORDER BY site_id);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_staff_site_changes(integer, integer[], integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_staff_site_changes(integer, integer[], integer[]) TO authenticated;
