-- Rappel dispos : mercredi 9h Paris → mardi 10h Paris (DST : UTC 8 + UTC 9).

DO $$
DECLARE
  j record;
BEGIN
  FOR j IN
    SELECT jobid
    FROM cron.job
    WHERE jobname IN (
      'availability-reminder-utc7',
      'availability-reminder-utc8',
      'availability-reminder-utc9'
    )
  LOOP
    PERFORM cron.unschedule(j.jobid);
  END LOOP;
END $$;

-- Été CEST (UTC+2) : mardi 10h Paris = 08:00 UTC
SELECT cron.schedule(
  'availability-reminder-utc8',
  '0 8 * * 2',
  $$SELECT internal.invoke_edge('availability-reminder');$$
);

-- Hiver CET (UTC+1) : mardi 10h Paris = 09:00 UTC
SELECT cron.schedule(
  'availability-reminder-utc9',
  '0 9 * * 2',
  $$SELECT internal.invoke_edge('availability-reminder');$$
);
