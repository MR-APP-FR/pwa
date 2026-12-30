-- psql -X -v ON_ERROR_STOP=1 -f supabase/tests/staff_site_authorizations.sql
-- Base locale vierge uniquement. Aucune donnée réelle.
BEGIN;
CREATE ROLE authenticated;
CREATE ROLE anon;
CREATE ROLE service_role;
CREATE FUNCTION public.current_employee_id() RETURNS integer LANGUAGE sql
  AS $$ SELECT nullif(current_setting('test.staff', true), '')::integer $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql
  AS $$ SELECT current_setting('test.admin', true) = 'true' $$;
CREATE TABLE public."user"(id integer PRIMARY KEY);
CREATE TABLE public.user_info(id integer PRIMARY KEY, user_id integer);
CREATE TABLE public.site(id integer PRIMARY KEY, statut text);
CREATE TABLE public.user_info_sites(user_info_id integer, site_id integer REFERENCES public.site(id),
  PRIMARY KEY (user_info_id, site_id));
CREATE TABLE public.planning(user_id integer, double_id integer, site_id integer, year integer, month integer, day integer);
CREATE TABLE public.ops_job(name text PRIMARY KEY, last_run_at timestamptz);
INSERT INTO public."user" VALUES (1),(2);
INSERT INTO public.user_info VALUES (11,1),(12,2);
INSERT INTO public.site VALUES (1,'actif'),(2,'actif'),(3,'actif'),(4,'ferme');
INSERT INTO public.user_info_sites VALUES (11,1),(11,3),(12,2);
INSERT INTO public.planning VALUES (1,NULL,1,2023,1,1),(NULL,2,2,2023,1,2);
INSERT INTO public.ops_job VALUES ('refresh_user_info_sites', now() - interval '8 days');
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
ALTER TABLE public.user_info_sites ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin ON public.user_info_sites FOR ALL TO authenticated USING (public.is_admin());
CREATE POLICY "user_info_sites employee insert own" ON public.user_info_sites FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "user_info_sites employee delete own" ON public.user_info_sites FOR DELETE TO authenticated USING (true);
CREATE POLICY own_read ON public.user_info_sites FOR SELECT TO authenticated USING (
  user_info_id IN (SELECT id FROM public.user_info WHERE user_id = public.current_employee_id()));

\ir ../migrations/20261230063000_staff_site_authorizations.sql

SET LOCAL ROLE authenticated;
SET LOCAL test.admin = 'true';
DO $$
BEGIN
  ASSERT public.apply_staff_site_changes(11,'{}','{1}') = '{3}'::integer[];
  ASSERT public.apply_staff_site_changes(12,'{}','{2}') = '{}'::integer[];
  ASSERT (SELECT sites_configured FROM public."user" WHERE id=2);
  BEGIN
    PERFORM public.apply_staff_site_changes(11,'{999}','{3}');
    RAISE EXCEPTION 'invalid site accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  ASSERT EXISTS(SELECT FROM public.user_info_sites WHERE user_info_id=11 AND site_id=3);
END $$;
RESET ROLE;
SELECT public.maybe_refresh_user_info_sites_from_planning();
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.user_info_sites) = 1;
  ASSERT NOT EXISTS(SELECT FROM public.user_site_preferences);
END $$;

SET LOCAL ROLE authenticated;
SET LOCAL test.admin = 'false';
SET LOCAL test.staff = '1';
SELECT public.set_my_site_preferences('{1,2,2}');
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM public.user_site_preferences) = 2;
  DELETE FROM public.user_info_sites WHERE user_info_id=11;
  ASSERT EXISTS(SELECT FROM public.user_info_sites WHERE user_info_id=11 AND site_id=3);
  BEGIN
    INSERT INTO public.user_info_sites VALUES (11,1);
    RAISE EXCEPTION 'legacy write succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.apply_staff_site_changes(11,'{1}','{3}');
    RAISE EXCEPTION 'staff write succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.set_my_site_preferences('{4}');
    RAISE EXCEPTION 'inactive site accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  ASSERT (SELECT count(*) FROM public.user_site_preferences) = 2;
END $$;
SET LOCAL test.staff = '2';
DO $$ BEGIN
  ASSERT NOT EXISTS(SELECT FROM public.user_site_preferences);
  BEGIN
    INSERT INTO public.user_site_preferences VALUES (11,3);
    RAISE EXCEPTION 'foreign preference accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SET LOCAL test.admin = 'true';
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.user_site_preferences) = 2;
  ASSERT public.apply_staff_site_changes(11,'{2}','{}') = '{2,3}'::integer[];
  ASSERT public.apply_staff_site_changes(11,'{}','{3}') = '{2}'::integer[];
END $$;
ROLLBACK;
