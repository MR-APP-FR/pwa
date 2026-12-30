'use client';
import { EquipmentControl } from '../../components/forms/EquipmentControl';
import { useEquipment } from '../../hooks/api/useEquipment';

import { useSearchParams, useRouter } from 'next/navigation';
import { useState, useMemo, Suspense, useTransition, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePlanningById } from '../../hooks/api/usePlanning';
import { useCurrentUser } from '../../hooks/api/useCurrentUser';
import { useSiteDailyInfoQuestions } from '../../hooks/api/useSiteDailyInfoQuestions';
import {
  DEFAULT_FOND_CAISSE_EUROS,
  useSiteTerrainConfig,
} from '../../hooks/api/useSiteTerrainConfig';
import { useExistingOpeningForm } from '../../hooks/api/useExistingOpeningForm';
import { useTelecollecteSignedUrl } from '../../hooks/api/useTelecollecteSignedUrl';
import { dateIsoToJourSemaineKey } from '../../lib/parisTime';
import { CHRONO_WEEKDAY_KEY, isChronoInExpectedRange } from './chrono';
import { useThemeColors } from '../../hooks/useThemeColors';
import { useTranslation } from '../../hooks/useTranslation';
import { ConditionalQuestion } from '../../components/forms/ConditionalQuestion';
import { PhotoCaptureField, type CapturedPhoto } from '../../components/forms/PhotoCaptureField';
import { FormNumberInput } from '../../components/forms/FormNumberInput';
import { FormDurationInput, type DurationValue } from '../../components/forms/FormDurationInput';
import { FormSection } from '../../components/forms/FormSection';
import { FormLockedBanner } from '../../components/forms/FormLockedBanner';
import { LockedPhotoThumb } from '../../components/forms/LockedPhotoThumb';
import { OpeningChecks } from '../../components/forms/OpeningChecks';
import {
  validStock,
  areOpeningChecksComplete,
  buildOpeningPayload,
  emptyAffairesState,
  emptyPanneauxState,
  type AffairesState,
  type PanneauKey,
  type PanneauxState,
  AFFAIRES_KEYS,
  PANNEAUX_COLLES_KEYS,
  PANNEAUX_VOLANTS_KEYS,
} from '../../lib/openingChecks';
import type { OpeningFormData } from '../../types/form.types';
import { submitOpeningForm } from './actions';
import { submitDailyInfo } from '../../lib/actions/daily-info';
import { isBrowserOffline } from '../../lib/offline';
import { requestGeolocation, type GeoFix } from '../../lib/geolocation';
import { evaluateOpeningForce, GEO_CLOSE_MAX_METERS } from '../../lib/geo';
import { BottomSheetModal } from '../../components/common/BottomSheetModal';
import { formatMissionDate } from '../../lib/formatDate';
import { PageHeader } from '../../components/layout/PageHeader';
import { PageSectionTitle } from '../../components/layout/PageSectionTitle';
import { FormScrollLayout } from '../../components/layout/FormScrollLayout';
import { FormPinnedPageHeader } from '../../components/layout/FormPinnedPageHeader';
import { PrimaryButton } from '../../components/common/PrimaryButton';
import { FormMissingFieldsHint } from '../../components/forms/FormMissingFieldsHint';
import { RADIUS } from '../../constants/design';

type OpeningFieldError =
  | 'ticketsOuverture'
  | 'chrono'
  | 'fondDeCaisse100'
  | 'fondDeCaisse100Justification'
  | 'nettoyageVeille'
  | 'nettoyageVeilleJustification'
  | 'carteParking'
  | 'pompon'
  | 'musiqueDisneyJustification'
  | 'panneCheckin';

function needsNoJustification(value: boolean | null, justification: string): boolean {
  return value === false && justification.trim().length === 0;
}

function buildObservationsWithJustifications(
  base: string,
  items: { label: string; value: boolean | null; justification: string }[],
): string {
  const parts: string[] = [];
  const trimmedBase = base.trim();
  if (trimmedBase.length > 0) parts.push(trimmedBase);
  for (const { label, value, justification } of items) {
    if (value === false && justification.trim().length > 0) {
      parts.push(`${label} (Non) : ${justification.trim()}`);
    }
  }
  return parts.join('\n');
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function durationToSeconds(value: DurationValue): number | null {
  if (value.minutes === null || value.seconds === null) return null;
  return value.minutes * 60 + value.seconds;
}

function OpeningMission() {
  const missionId = Number(useSearchParams().get('id'));
  return <OpeningContent key={missionId} missionId={missionId} />;
}

function OpeningContent({ missionId }: { missionId: number }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { colors } = useThemeColors();
  const { t } = useTranslation();
  const { data: currentUser } = useCurrentUser();

  const { data: mission } = usePlanningById(
    Number.isFinite(missionId) && missionId > 0 ? missionId : null,
  );

  const missionDateIso = useMemo(() => {
    if (!mission) return null;
    return `${mission.year}-${pad2(mission.month)}-${pad2(mission.day)}`;
  }, [mission]);

  const equipment = useEquipment(mission?.site_id, missionDateIso, false);
  const { data: questions } = useSiteDailyInfoQuestions(mission?.site_id);
  const { data: terrainConfig } = useSiteTerrainConfig(mission?.site_id);
  const fondCaisseEuros = terrainConfig?.fondCaisseEuros ?? DEFAULT_FOND_CAISSE_EUROS;
  const fondDeCaisseLabel = t('forms.opening.fondDeCaisse', {
    amount: String(fondCaisseEuros),
  });
  const { data: existingOpening, isLoading: existingOpeningLoading } = useExistingOpeningForm(
    mission?.site_id,
    missionDateIso,
  );
  const isLocked = existingOpening != null;
  const hydratedRef = useRef(false);
  const nettoyageSigned = useTelecollecteSignedUrl(
    isLocked ? existingOpening?.dailyInfo?.photo_nettoyage_url : null,
  );
  const showCarteParking = terrainConfig?.carteParkingEnabled === true;
  const carteParkingLabel =
    terrainConfig?.questionParkingLabel ?? t('forms.opening.carteParkingCaisse');
  const isMonday = useMemo(
    () => (missionDateIso ? dateIsoToJourSemaineKey(missionDateIso) === CHRONO_WEEKDAY_KEY : false),
    [missionDateIso],
  );
  const showMusiqueDisney = isMonday || !!questions?.includes('musique_disney');
  const showPompon = isMonday && terrainConfig?.pomponEnabled === true;

  const [form, setForm] = useState<OpeningFormData>({
    missionId,
    feuilleDuJour: null,
    ticketsOuverture: null,
    fondDeCaisse100: null,
    observations: '',
  });

  const [nettoyageVeille, setNettoyageVeille] = useState<boolean | null>(null);
  const [nettoyagePhoto, setNettoyagePhoto] = useState<CapturedPhoto | null>(null);
  const [fondDeCaisseJustification, setFondDeCaisseJustification] = useState('');
  const [nettoyageVeilleJustification, setNettoyageVeilleJustification] = useState('');
  const [carteParking, setCarteParking] = useState<boolean | null>(null);
  const [pompon, setPompon] = useState<boolean | null>(null);
  const [musiqueDisney, setMusiqueDisney] = useState<boolean | null>(null);
  const [musiqueDisneyJustification, setMusiqueDisneyJustification] = useState('');
  const [chrono, setChrono] = useState<DurationValue>({ minutes: 0, seconds: 0 });
  const [chronoOutOfRangeAttempts, setChronoOutOfRangeAttempts] = useState(0);
  const [panneaux, setPanneaux] = useState<PanneauxState>(() => emptyPanneauxState());
  const [affaires, setAffaires] = useState<AffairesState>(() => emptyAffairesState());
  const [missingOpen, setMissingOpen] = useState(false);

  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<OpeningFieldError | null>(null);
  const [pending, startTransition] = useTransition();
  const [geoFix, setGeoFix] = useState<GeoFix | null>(null);
  const [forceModalOpen, setForceModalOpen] = useState(false);
  const [forceReasonEmpty, setForceReasonEmpty] = useState(false);
  const [forceRevealed, setForceRevealed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void requestGeolocation().then((fix) => {
      if (!cancelled) setGeoFix(fix);
    });
    return () => {
      cancelled = true;
    };
  }, [mission?.site_id, missionDateIso]);

  const forceCheck = evaluateOpeningForce({
    anchorLatitude: mission?.site_details?.latitude,
    anchorLongitude: mission?.site_details?.longitude,
    clientLatitude: geoFix?.ok ? geoFix.latitude : null,
    clientLongitude: geoFix?.ok ? geoFix.longitude : null,
  });
  const isFar = geoFix?.ok === true && forceCheck.distanceM != null;
  const geoDenied = geoFix?.ok === false && geoFix.error === 'denied';
  const geoTimeout = geoFix?.ok === false && geoFix.error === 'timeout';
  const needsForceUi = forceRevealed || isFar;
  const remarqueTrim = form.observations.trim();
  const remarqueMissing = remarqueTrim.length === 0;
  const forceModalTitleKey = isFar
    ? 'forms.opening.forceReasonLabelFar'
    : forceCheck.geoFailed
      ? geoDenied
        ? 'forms.opening.forceReasonLabelGeoDenied'
        : 'forms.opening.forceReasonLabelGeo'
      : 'forms.opening.forceReasonLabelFar';
  const forceModalHintKey = isFar
    ? 'forms.opening.forceReasonHintFar'
    : geoDenied
      ? 'forms.opening.forceReasonHintGeoDenied'
      : geoTimeout
        ? 'forms.opening.forceReasonHintGeoTimeout'
        : 'forms.opening.forceReasonHintGeo';

  useEffect(() => {
    if (!existingOpening || hydratedRef.current) return;
    hydratedRef.current = true;
    const { opening, dailyInfo } = existingOpening;
    const feuilleRaw = opening.feuilles_de_jour?.trim();

    setForm({
      missionId,
      feuilleDuJour: feuilleRaw && Number.isFinite(Number(feuilleRaw)) ? Number(feuilleRaw) : null,
      ticketsOuverture: opening.tickets_ouverture,
      fondDeCaisse100: opening.fond_caisse_100,
      observations: opening.observations ?? '',
    });

    if (opening.chrono_seconds != null && Number.isFinite(opening.chrono_seconds)) {
      const s = Math.max(0, Math.floor(opening.chrono_seconds));
      setChrono({ minutes: Math.floor(s / 60), seconds: s % 60 });
    }

    if (opening.panneaux) {
      const next = emptyPanneauxState();
      for (const key of [...PANNEAUX_COLLES_KEYS, ...PANNEAUX_VOLANTS_KEYS]) {
        if (key in opening.panneaux) {
          next[key] = opening.panneaux[key] === true;
        }
      }
      setPanneaux(next);
    }

    if (opening.affaires) {
      const next = emptyAffairesState();
      for (const key of AFFAIRES_KEYS) {
        const item = opening.affaires[key];
        if (!item) continue;
        next[key] = {
          present: item.present === true,
          reste: item.reste != null && Number.isFinite(item.reste) ? String(item.reste) : '',
        };
      }
      setAffaires(next);
    }

    if (dailyInfo) {
      setNettoyageVeille(dailyInfo.nettoyage_veille);
      setCarteParking(dailyInfo.carte_parking);
      setPompon(dailyInfo.pompon);
      setMusiqueDisney(dailyInfo.musique_disney);
    }
  }, [existingOpening, missionId]);

  const isFormValid =
    form.ticketsOuverture !== null &&
    (!isMonday || durationToSeconds(chrono) !== null) &&
    (!isMonday || areOpeningChecksComplete(panneaux, affaires)) &&
    form.fondDeCaisse100 !== null &&
    !needsNoJustification(form.fondDeCaisse100, fondDeCaisseJustification) &&
    nettoyageVeille !== null &&
    !needsNoJustification(nettoyageVeille, nettoyageVeilleJustification) &&
    (!showCarteParking || carteParking !== null) &&
    (!showPompon || pompon !== null) &&
    (!showMusiqueDisney ||
      (musiqueDisney !== null && !needsNoJustification(musiqueDisney, musiqueDisneyJustification))) &&
    equipment.complete;

  const missingFieldLabels = useMemo(() => {
    const items: string[] = [];
    if (form.ticketsOuverture === null) items.push(t('forms.opening.ticketsOuverture'));
    if (isMonday && durationToSeconds(chrono) === null) items.push(t('forms.opening.chrono'));
    if (form.fondDeCaisse100 === null) {
      items.push(fondDeCaisseLabel);
    } else if (needsNoJustification(form.fondDeCaisse100, fondDeCaisseJustification)) {
      items.push(t('forms.common.missingNoJustification', { field: fondDeCaisseLabel }));
    }
    if (nettoyageVeille === null) {
      items.push(t('forms.dailyInfo.nettoyageVeille'));
    } else if (needsNoJustification(nettoyageVeille, nettoyageVeilleJustification)) {
      items.push(
        t('forms.common.missingNoJustification', { field: t('forms.dailyInfo.nettoyageVeille') }),
      );
    }
    if (showCarteParking && carteParking === null) items.push(carteParkingLabel);
    if (showPompon && pompon === null) items.push(t('forms.dailyInfo.pompon'));
    if (showMusiqueDisney) {
      if (musiqueDisney === null) {
        items.push(t('forms.dailyInfo.musiqueDisney'));
      } else if (needsNoJustification(musiqueDisney, musiqueDisneyJustification)) {
        items.push(
          t('forms.common.missingNoJustification', { field: t('forms.dailyInfo.musiqueDisney') }),
        );
      }
    }
    if (!equipment.complete) items.push(t('equipment.incomplete'));
    if (isMonday) {
      for (const key of Object.keys(panneaux) as PanneauKey[]) {
        if (panneaux[key] === null) {
          items.push(t(`forms.opening.panneaux.items.${key}`));
        }
      }
      for (const key of AFFAIRES_KEYS) {
        const item = affaires[key];
        if (item.present === null) {
          items.push(t(`forms.opening.affaires.items.${key}`));
        } else if (item.present === false && !validStock(item.reste)) {
          items.push(
            t('forms.common.missingNoJustification', {
              field: t(`forms.opening.affaires.items.${key}`),
            }),
          );
        }
      }
    }
    return items;
  }, [
    form.ticketsOuverture,
    isMonday,
    chrono,
    form.fondDeCaisse100,
    fondDeCaisseJustification,
    fondDeCaisseLabel,
    nettoyageVeille,
    nettoyageVeilleJustification,
    showCarteParking,
    carteParking,
    carteParkingLabel,
    showPompon,
    pompon,
    showMusiqueDisney,
    musiqueDisney,
    musiqueDisneyJustification,
    equipment.complete,
    panneaux,
    affaires,
    t,
  ]);

  function getFirstMissingField(): OpeningFieldError | null {
    if (form.ticketsOuverture === null) return 'ticketsOuverture';
    if (isMonday && durationToSeconds(chrono) === null) return 'chrono';
    if (form.fondDeCaisse100 === null) return 'fondDeCaisse100';
    if (needsNoJustification(form.fondDeCaisse100, fondDeCaisseJustification)) {
      return 'fondDeCaisse100Justification';
    }
    if (nettoyageVeille === null) return 'nettoyageVeille';
    if (needsNoJustification(nettoyageVeille, nettoyageVeilleJustification)) {
      return 'nettoyageVeilleJustification';
    }
    if (showCarteParking && carteParking === null) return 'carteParking';
    if (showPompon && pompon === null) return 'pompon';
    if (showMusiqueDisney && musiqueDisney === null) return 'musiqueDisneyJustification';
    if (showMusiqueDisney && needsNoJustification(musiqueDisney, musiqueDisneyJustification)) {
      return 'musiqueDisneyJustification';
    }
    if (!equipment.complete) {
      return 'panneCheckin';
    }
    return null;
  }

  function errorMessageForField(field: OpeningFieldError): string {
    switch (field) {
      case 'ticketsOuverture':
        return t('forms.opening.errorTicketsOuverture');
      case 'chrono':
        return chronoOutOfRangeAttempts > 0
          ? t('forms.opening.chronoRetry')
          : t('forms.opening.errorChrono');
      case 'fondDeCaisse100':
        return t('forms.opening.errorFondDeCaisse');
      case 'fondDeCaisse100Justification':
      case 'nettoyageVeilleJustification':
      case 'carteParking':
        return t('forms.opening.errorCarteParking');
      case 'pompon':
        return t('forms.common.errorRequired');
      case 'musiqueDisneyJustification':
        return t('forms.common.errorNoJustification');
      case 'nettoyageVeille':
        return t('forms.opening.errorNettoyageVeille');
      case 'panneCheckin':
        return t('equipment.incomplete');
    }
  }

  function handleSubmit() {
    setSubmitError(null);

    if (!mission) {
      setSubmitError('Mission introuvable.');
      return;
    }
    if (!currentUser?.user) {
      setSubmitError('Session invalide. Reconnecte-toi.');
      return;
    }
    if (isBrowserOffline()) {
      setSubmitError(t('forms.common.errorOffline'));
      return;
    }

    const missing = getFirstMissingField();
    if (missing) {
      setFieldError(missing);
      setSubmitError(errorMessageForField(missing));
      return;
    }

    setFieldError(null);

    let chronoSeconds: number | null = null;
    if (isMonday) {
      chronoSeconds = durationToSeconds(chrono);
      if (chronoSeconds !== null && !isChronoInExpectedRange(chronoSeconds)) {
        if (chronoOutOfRangeAttempts === 0) {
          setChronoOutOfRangeAttempts(1);
          setFieldError('chrono');
          setSubmitError(t('forms.opening.chronoRetry'));
          return;
        }
      }
    }

    if (needsForceUi) {
      setForceReasonEmpty(false);
      setForceModalOpen(true);
      return;
    }

    startOpeningSubmit(null);
  }

  function handleForceConfirm() {
    const reason = remarqueTrim;
    if (reason.length === 0) {
      setForceReasonEmpty(true);
      return;
    }
    setForceReasonEmpty(false);
    startOpeningSubmit(reason);
  }

  function startOpeningSubmit(reason: string | null) {
    if (!mission) return;

    let chronoSeconds: number | null = null;
    if (isMonday) {
      chronoSeconds = durationToSeconds(chrono);
    }

    const fd = new FormData();
    fd.set('equipment', JSON.stringify(equipment.answers));
    fd.set('siteId', String(mission.site_id));
    fd.set('date', `${mission.year}-${pad2(mission.month)}-${pad2(mission.day)}`);
    if (form.feuilleDuJour !== null) fd.set('feuillesDeJour', String(form.feuilleDuJour));
    fd.set('ticketsOuverture', String(form.ticketsOuverture));
    if (isMonday && chronoSeconds !== null) {
      fd.set('chronoSeconds', String(chronoSeconds));
      if (!isChronoInExpectedRange(chronoSeconds)) {
        fd.set('chronoConfirmOutOfRange', '1');
      }
    }
    if (isMonday) {
      const checks = buildOpeningPayload(panneaux, affaires);
      if (!checks) {
        setSubmitError(t('forms.opening.errorMondayChecks'));
        return;
      }
      fd.set('panneaux', JSON.stringify(checks.panneaux));
      fd.set('affaires', JSON.stringify(checks.affaires));
    }
    fd.set('fondCaisse100', form.fondDeCaisse100 ? '1' : '0');
    const observations = buildObservationsWithJustifications(form.observations, [
      { label: fondDeCaisseLabel, value: form.fondDeCaisse100, justification: fondDeCaisseJustification },
      { label: t('forms.dailyInfo.nettoyageVeille'), value: nettoyageVeille, justification: nettoyageVeilleJustification },
      ...(showMusiqueDisney
        ? [{ label: t('forms.dailyInfo.musiqueDisney'), value: musiqueDisney, justification: musiqueDisneyJustification }]
        : []),
    ]);
    fd.set('observations', observations);
    if (reason) fd.set('forceReason', reason);

    const date = `${mission.year}-${pad2(mission.month)}-${pad2(mission.day)}`;
    const siteLat = mission.site_details?.latitude;
    const siteLng = mission.site_details?.longitude;

    startTransition(async () => {
      try {
        const geo = await requestGeolocation();
        setGeoFix(geo);
        if (geo.ok) {
          fd.set('clientLat', String(geo.latitude));
          fd.set('clientLng', String(geo.longitude));
          if (geo.accuracyM != null) fd.set('clientAccuracyM', String(geo.accuracyM));
        } else {
          fd.set('clientGeoError', geo.error);
        }

        const check = evaluateOpeningForce({
          anchorLatitude: siteLat,
          anchorLongitude: siteLng,
          clientLatitude: geo.ok ? geo.latitude : null,
          clientLongitude: geo.ok ? geo.longitude : null,
        });
        if (check.needsForce) {
          const trimmed = (reason ?? remarqueTrim).trim();
          if (trimmed.length === 0) {
            setForceRevealed(true);
            setForceReasonEmpty(false);
            setForceModalOpen(true);
            return;
          }
          fd.set('forceReason', trimmed);
        }

        const result = await submitOpeningForm(fd);
        setForceModalOpen(false);
        if (!result.ok) {
          if (result.code === 'chrono_retry') {
            setChronoOutOfRangeAttempts((n) => Math.max(n, 1));
            setFieldError('chrono');
            setSubmitError(t('forms.opening.chronoRetry'));
            return;
          }
          setSubmitError(result.error);
          return;
        }

        const dailyResult = await submitDailyInfo({
          siteId: mission.site_id,
          date,
          nettoyageVeille,
          carteParking: showCarteParking ? carteParking : null,
          musiqueDisney: showMusiqueDisney ? musiqueDisney : null,
          pompon: showPompon ? pompon : null,
          nettoyagePhoto: nettoyagePhoto?.file ?? null,
          nettoyagePhotoSource: nettoyagePhoto?.source ?? null,
          nettoyagePhotoCapturedAtMs: nettoyagePhoto?.capturedAtMs ?? null,
        });

        if (!dailyResult.ok) {
          setSubmitError(dailyResult.error);
          return;
        }

        queryClient.invalidateQueries({ queryKey: ['missionForms'] });
        queryClient.invalidateQueries({ queryKey: ['openEquipment'] });
        queryClient.invalidateQueries({ queryKey: ['existingOpeningForm'] });
        setSubmitted(true);
      } catch {
        setSubmitError(t('forms.common.errorSubmit'));
      }
    });
  }

  if (submitted) {
    return (
      <FormScrollLayout>
        <div
          className="flex min-h-[50vh] flex-col items-center justify-center gap-3 p-6"
          style={{ backgroundColor: colors.BG_SECONDARY }}
        >
          <span className="text-6xl mb-2">&#x2705;</span>
          <h2 className="text-xl font-bold text-center" style={{ color: colors.TEXT_PRIMARY }}>
            {t('forms.opening.successTitle')}
          </h2>
          <p className="text-base text-center" style={{ color: colors.TEXT_SECONDARY }}>
            {t('forms.opening.successDescription')}
          </p>
          <PrimaryButton onClick={() => router.back()} className="mt-4 px-6 py-3 text-base">
            Retour au planning
          </PrimaryButton>
        </div>
      </FormScrollLayout>
    );
  }

  if (existingOpeningLoading && !existingOpening) {
    return (
      <FormScrollLayout>
        <div
          className="flex min-h-[40vh] items-center justify-center"
          style={{ backgroundColor: colors.BG_SECONDARY }}
        >
          <p style={{ color: colors.TEXT_SECONDARY }}>...</p>
        </div>
      </FormScrollLayout>
    );
  }

  return (
    <>
    <FormScrollLayout
      footer={
        <div className="px-5 py-4" style={{ backgroundColor: colors.BG_SECONDARY }}>
          {isLocked ? (
            <PrimaryButton onClick={() => router.back()} className="w-full py-4 text-base">
              Retour
            </PrimaryButton>
          ) : (
            <>
              <FormMissingFieldsHint
                items={missingFieldLabels}
                open={missingOpen}
                onClose={() => setMissingOpen(false)}
              />
              <PrimaryButton
                onClick={() => {
                  if (!isFormValid) {
                    setMissingOpen(true);
                    return;
                  }
                  handleSubmit();
                }}
                disabled={pending}
                aria-disabled={!isFormValid || pending}
                className={`w-full py-4 text-base${!isFormValid && !pending ? ' opacity-45' : ''}`}
                style={needsForceUi ? { backgroundColor: colors.DANGER } : undefined}
              >
                {pending
                  ? '...'
                  : needsForceUi
                    ? t('forms.opening.forceSubmit')
                    : t('forms.opening.submit')}
              </PrimaryButton>
            </>
          )}
        </div>
      }
    >
      <div style={{ backgroundColor: colors.BG_SECONDARY }}>
        <FormPinnedPageHeader>
          <PageHeader
            pin="static"
            accent="green"
            title={t('forms.opening.title')}
            showBack
          />
        </FormPinnedPageHeader>
        {mission && (
          <PageSectionTitle
            title={mission.site_name}
            detail={formatMissionDate(mission.year, mission.month, mission.day)}
          />
        )}
        <div className="space-y-4 px-5 pb-5 pt-3">
        {isLocked && <FormLockedBanner label={t('forms.opening.lockedBanner')} />}
        {!isLocked && needsForceUi && forceCheck.distanceM != null && (
          <div
            className="rounded-xl border px-3 py-2.5 text-sm font-semibold"
            style={{
              borderColor: colors.DANGER,
              color: colors.DANGER,
              backgroundColor: colors.ACCENT_RED_MUTED,
            }}
            role="status"
          >
            {t('forms.opening.forceFar', {
              meters: String(forceCheck.distanceM),
              max: String(GEO_CLOSE_MAX_METERS),
            })}
          </div>
        )}
        {!isLocked && needsForceUi && forceCheck.geoFailed && (
          <div
            className="rounded-xl border px-3 py-2.5 text-sm font-semibold"
            style={{
              borderColor: colors.DANGER,
              color: colors.DANGER,
              backgroundColor: colors.ACCENT_RED_MUTED,
            }}
            role="status"
          >
            {t('forms.opening.forceGeoFailed')}
          </div>
        )}
        <div className="card-surface space-y-5 px-5 py-5">
          <FormSection title={t('forms.opening.sectionCounts')}>
            <FormNumberInput
              label={t('forms.opening.feuilleDuJour')}
              value={form.feuilleDuJour}
              onChange={(v) => setForm((f) => ({ ...f, feuilleDuJour: v }))}
              unit="count"
              inputMode="numeric"
              readOnly={isLocked}
            />
            <FormNumberInput
              label={t('forms.opening.ticketsOuverture')}
              value={form.ticketsOuverture}
              onChange={(v) => {
                setForm((f) => ({ ...f, ticketsOuverture: v }));
                if (fieldError === 'ticketsOuverture') setFieldError(null);
              }}
              unit="count"
              required
              error={fieldError === 'ticketsOuverture'}
              inputMode="numeric"
              readOnly={isLocked}
            />
          </FormSection>

          <FormSection title={t('forms.opening.sectionChecks')}>
            <ConditionalQuestion
              label={fondDeCaisseLabel}
              value={form.fondDeCaisse100}
              onChange={(v) => {
                setForm((f) => ({ ...f, fondDeCaisse100: v }));
                if (v) setFondDeCaisseJustification('');
                if (fieldError === 'fondDeCaisse100' || fieldError === 'fondDeCaisse100Justification') {
                  setFieldError(null);
                }
              }}
              yesLabel={t('forms.opening.fondDeCaisseYes')}
              noLabel={t('forms.opening.fondDeCaisseNo')}
              required
              error={fieldError === 'fondDeCaisse100'}
              noJustification={fondDeCaisseJustification}
              onNoJustificationChange={(v) => {
                setFondDeCaisseJustification(v);
                if (fieldError === 'fondDeCaisse100Justification') setFieldError(null);
              }}
              noJustificationPlaceholder={t('forms.common.noJustificationPlaceholder')}
              noJustificationError={fieldError === 'fondDeCaisse100Justification'}
              disabled={isLocked}
            />

            <ConditionalQuestion
              label={t('forms.dailyInfo.nettoyageVeille')}
              value={nettoyageVeille}
              onChange={(v) => {
                setNettoyageVeille(v);
                if (v) {
                  setNettoyageVeilleJustification('');
                  setNettoyagePhoto(null);
                }
                if (fieldError === 'nettoyageVeille' || fieldError === 'nettoyageVeilleJustification') {
                  setFieldError(null);
                }
              }}
              yesLabel={t('forms.opening.fondDeCaisseYes')}
              noLabel={t('forms.opening.fondDeCaisseNo')}
              required
              error={fieldError === 'nettoyageVeille'}
              noJustification={nettoyageVeilleJustification}
              onNoJustificationChange={(v) => {
                setNettoyageVeilleJustification(v);
                if (fieldError === 'nettoyageVeilleJustification') setFieldError(null);
              }}
              noJustificationPlaceholder={t('forms.common.noJustificationPlaceholder')}
              noJustificationError={fieldError === 'nettoyageVeilleJustification'}
              disabled={isLocked}
            />
            {nettoyageVeille === false &&
              (isLocked ? (
                <LockedPhotoThumb
                  label={t('forms.common.photoNettoyage')}
                  signedUrl={nettoyageSigned.data ?? null}
                  source={existingOpening?.dailyInfo?.photo_source ?? null}
                  capturedAtIso={existingOpening?.dailyInfo?.photo_captured_at ?? null}
                />
              ) : (
                <PhotoCaptureField
                  label={t('forms.common.photoNettoyage')}
                  value={nettoyagePhoto}
                  onChange={setNettoyagePhoto}
                />
              ))}

            {showCarteParking && (
              <ConditionalQuestion
                label={carteParkingLabel}
                value={carteParking}
                onChange={(v) => {
                  setCarteParking(v);
                  if (fieldError === 'carteParking') setFieldError(null);
                }}
                yesLabel={t('forms.opening.fondDeCaisseYes')}
                noLabel={t('forms.opening.fondDeCaisseNo')}
                required
                error={fieldError === 'carteParking'}
                disabled={isLocked}
              />
            )}

            {showPompon && (
              <ConditionalQuestion
                label={t('forms.dailyInfo.pompon')}
                value={pompon}
                onChange={(v) => {
                  setPompon(v);
                  if (fieldError === 'pompon') setFieldError(null);
                }}
                yesLabel={t('forms.opening.fondDeCaisseYes')}
                noLabel={t('forms.opening.fondDeCaisseNo')}
                required
                error={fieldError === 'pompon'}
                disabled={isLocked}
              />
            )}

            {showMusiqueDisney && (
              <ConditionalQuestion
                label={t('forms.dailyInfo.musiqueDisney')}
                value={musiqueDisney}
                onChange={(v) => {
                  setMusiqueDisney(v);
                  if (v) setMusiqueDisneyJustification('');
                  if (fieldError === 'musiqueDisneyJustification') setFieldError(null);
                }}
                yesLabel={t('forms.opening.fondDeCaisseYes')}
                noLabel={t('forms.opening.fondDeCaisseNo')}
                noJustification={musiqueDisneyJustification}
                onNoJustificationChange={(v) => {
                  setMusiqueDisneyJustification(v);
                  if (fieldError === 'musiqueDisneyJustification') setFieldError(null);
                }}
                noJustificationPlaceholder={t('forms.common.noJustificationPlaceholder')}
                noJustificationError={fieldError === 'musiqueDisneyJustification'}
                disabled={isLocked}
              />
            )}
          </FormSection>

          <FormSection title={t('equipment.verify')}>
            <EquipmentControl model={equipment} locked={isLocked ? (existingOpening?.opening?.equipment_report ?? null) : undefined} />
          </FormSection>

          {isMonday && (!isLocked || existingOpening?.opening?.panneaux || existingOpening?.opening?.affaires) && (
            <>
              <FormSection title={t('forms.opening.sectionPanneaux')}>
                <OpeningChecks
                  mode="panneaux"
                  panneaux={panneaux}
                  onPanneauChange={(key, value) => {
                    setPanneaux((prev) => ({ ...prev, [key]: value }));
                  }}
                  affaires={affaires}
                  onAffairePresentChange={(key, value) => {
                    setAffaires((prev) => ({
                      ...prev,
                      [key]: {
                        present: value,
                        reste: value ? '' : prev[key].reste,
                      },
                    }));
                  }}
                  onAffaireResteChange={(key, value) => {
                    setAffaires((prev) => ({
                      ...prev,
                      [key]: { ...prev[key], reste: value },
                    }));
                  }}
                  disabled={isLocked}
                />
              </FormSection>
              <FormSection title={t('forms.opening.sectionAffaires')}>
                <OpeningChecks
                  mode="affaires"
                  panneaux={panneaux}
                  onPanneauChange={(key, value) => {
                    setPanneaux((prev) => ({ ...prev, [key]: value }));
                  }}
                  affaires={affaires}
                  onAffairePresentChange={(key, value) => {
                    setAffaires((prev) => ({
                      ...prev,
                      [key]: {
                        present: value,
                        reste: value ? '' : prev[key].reste,
                      },
                    }));
                  }}
                  onAffaireResteChange={(key, value) => {
                    setAffaires((prev) => ({
                      ...prev,
                      [key]: { ...prev[key], reste: value },
                    }));
                  }}
                  disabled={isLocked}
                />
              </FormSection>
            </>
          )}

          {isMonday && (
            <FormSection title={t('forms.opening.sectionChrono')} danger={chronoOutOfRangeAttempts > 0}>
              <p
                className="whitespace-pre-line text-sm leading-relaxed"
                style={{ color: chronoOutOfRangeAttempts > 0 ? colors.DANGER : colors.TEXT_PRIMARY }}
              >
                {t('forms.opening.chronoIntro')}
              </p>
              <FormDurationInput
                label=""
                value={chrono}
                onChange={(v) => {
                  setChrono(v);
                  if (fieldError === 'chrono') setFieldError(null);
                }}
                required
                error={fieldError === 'chrono' || chronoOutOfRangeAttempts > 0}
                readOnly={isLocked}
              />
            </FormSection>
          )}

          <FormSection
            title={t('forms.opening.sectionNotes')}
            optional
            optionalLabel={t('forms.common.optional')}
          >
            <div className="space-y-1.5">
              <textarea
                placeholder={isLocked ? undefined : t('forms.opening.observationsPlaceholder')}
                value={form.observations}
                readOnly={isLocked}
                onChange={(e) => {
                  const observations = e.target.value;
                  setForm((f) => ({ ...f, observations }));
                }}
                rows={3}
                className="min-h-[80px] w-full resize-none rounded-xl border px-3 py-3 text-base"
                style={{
                  color: colors.TEXT_PRIMARY,
                  borderColor: colors.BORDER,
                  backgroundColor: isLocked ? colors.BG_PRIMARY : colors.BG_SECONDARY,
                  borderRadius: RADIUS.sm,
                  opacity: isLocked ? 0.92 : 1,
                }}
              />
            </div>
          </FormSection>

          <div
            className="rounded-xl px-3.5 py-3 text-base font-bold"
            style={{ backgroundColor: '#FFD000', color: '#FFFFFF' }}
          >
            {t('forms.opening.googleReviewReminder')}
          </div>
        </div>

        {submitError && !forceModalOpen && (
          <div
            className="rounded-xl border px-3 py-2.5 text-sm"
            style={{ borderColor: colors.DANGER, color: colors.DANGER, backgroundColor: colors.ACCENT_RED_MUTED }}
          >
            {submitError}
          </div>
        )}
        </div>
      </div>
    </FormScrollLayout>
    <BottomSheetModal
      isOpen={forceModalOpen}
      onClose={() => setForceModalOpen(false)}
      colors={colors}
      title={t(forceModalTitleKey)}
      titleId="opening-force-reason-title"
      closeAriaLabel={t('common.cancel')}
      doneLabel={t('forms.opening.forceSubmit')}
      hideDoneButton
    >
      <p className="mb-3 text-sm leading-relaxed" style={{ color: colors.TEXT_SECONDARY }}>
        {t(forceModalHintKey, {
          meters:
            forceCheck.distanceM != null
              ? String(forceCheck.distanceM)
              : String(GEO_CLOSE_MAX_METERS),
        })}
      </p>
      <label className="block text-sm" style={{ color: colors.TEXT_PRIMARY }}>
        {t('forms.opening.forceReasonNeedRemarque')}
        <textarea
          value={form.observations}
          disabled={pending}
          onChange={(e) => {
            const observations = e.target.value;
            setForm((f) => ({ ...f, observations }));
            setForceReasonEmpty(false);
          }}
          rows={3}
          className="mt-2 w-full rounded-xl border p-3 text-base"
          style={{ borderColor: colors.BORDER, backgroundColor: colors.BG_PRIMARY }}
        />
      </label>
      {remarqueTrim.length > 500 && (
        <p role="alert" style={{ color: colors.DANGER }}>{t('forms.opening.forceTooLong')}</p>
      )}
      {forceReasonEmpty && (
        <p className="mt-2 text-sm font-semibold" style={{ color: colors.DANGER }} role="alert">
          {t('forms.opening.forceReasonError')}
        </p>
      )}
      {submitError && (
        <p className="mt-2 text-sm" style={{ color: colors.DANGER }} role="alert">
          {submitError}
        </p>
      )}
      <PrimaryButton
        onClick={handleForceConfirm}
        disabled={pending || remarqueMissing || remarqueTrim.length > 500}
        className="mt-4 w-full py-3.5 text-base"
        style={{ backgroundColor: colors.DANGER }}
      >
        {pending ? '...' : t('forms.opening.forceSubmit')}
      </PrimaryButton>
    </BottomSheetModal>
    </>
  );
}

export default function OpeningPage() {
  return (
    <Suspense>
      <OpeningMission />
    </Suspense>
  );
}
