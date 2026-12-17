-- Planning CRM : les dispos PWA arrivent en direct (postgres_changes).
-- REPLICA IDENTITY FULL pour que DELETE porte user_id + date.

ALTER TABLE public.availability REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'availability'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.availability;
  END IF;
END $$;
