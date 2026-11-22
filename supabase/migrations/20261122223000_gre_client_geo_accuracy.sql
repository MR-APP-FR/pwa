-- Qualité du fix GPS (accuracy navigateur) + motif d'échec si pas de position.
-- Ouverture et fermeture : diagnostic terrain sans changer le seuil 200 m.

ALTER TABLE public.opening_form
  ADD COLUMN IF NOT EXISTS client_accuracy_m double precision,
  ADD COLUMN IF NOT EXISTS client_geo_error text;

ALTER TABLE public.closing_form
  ADD COLUMN IF NOT EXISTS client_accuracy_m double precision,
  ADD COLUMN IF NOT EXISTS client_geo_error text;

ALTER TABLE public.opening_form
  DROP CONSTRAINT IF EXISTS opening_form_client_geo_error_check;
ALTER TABLE public.opening_form
  ADD CONSTRAINT opening_form_client_geo_error_check
  CHECK (
    client_geo_error IS NULL
    OR client_geo_error IN ('denied', 'timeout', 'unavailable', 'unsupported')
  );

ALTER TABLE public.closing_form
  DROP CONSTRAINT IF EXISTS closing_form_client_geo_error_check;
ALTER TABLE public.closing_form
  ADD CONSTRAINT closing_form_client_geo_error_check
  CHECK (
    client_geo_error IS NULL
    OR client_geo_error IN ('denied', 'timeout', 'unavailable', 'unsupported')
  );

ALTER TABLE public.opening_form
  DROP CONSTRAINT IF EXISTS opening_form_client_accuracy_m_check;
ALTER TABLE public.opening_form
  ADD CONSTRAINT opening_form_client_accuracy_m_check
  CHECK (client_accuracy_m IS NULL OR client_accuracy_m >= 0);

ALTER TABLE public.closing_form
  DROP CONSTRAINT IF EXISTS closing_form_client_accuracy_m_check;
ALTER TABLE public.closing_form
  ADD CONSTRAINT closing_form_client_accuracy_m_check
  CHECK (client_accuracy_m IS NULL OR client_accuracy_m >= 0);

COMMENT ON COLUMN public.opening_form.client_accuracy_m IS
  'Rayon d''incertitude GPS (m) fourni par le navigateur (coords.accuracy).';
COMMENT ON COLUMN public.opening_form.client_geo_error IS
  'Échec getCurrentPosition : denied | timeout | unavailable | unsupported.';
COMMENT ON COLUMN public.closing_form.client_accuracy_m IS
  'Rayon d''incertitude GPS (m) fourni par le navigateur (coords.accuracy).';
COMMENT ON COLUMN public.closing_form.client_geo_error IS
  'Échec getCurrentPosition : denied | timeout | unavailable | unsupported.';
