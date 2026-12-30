'use client';
import { EquipmentControl } from '../../components/forms/EquipmentControl';
import { useEquipment } from '../../hooks/api/useEquipment';

import { useSearchParams, useRouter } from 'next/navigation';
import { useState, useRef, useEffect, useMemo, Suspense, useTransition } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePlanningById } from '../../hooks/api/usePlanning';
import { useCurrentUser } from '../../hooks/api/useCurrentUser';
import { useThemeColors } from '../../hooks/useThemeColors';
import { useTranslation } from '../../hooks/useTranslation';
import { FormNumberInput } from '../../components/forms/FormNumberInput';
import { FormSection } from '../../components/forms/FormSection';
import { useMissionForms } from '../../hooks/api/useMissionForms';
import { useExistingClosingForm } from '../../hooks/api/useExistingClosingForm';
import { useExistingOpeningForm } from '../../hooks/api/useExistingOpeningForm';
import { useTelecollecteSignedUrl } from '../../hooks/api/useTelecollecteSignedUrl';
import { useSiteClosingChecklist,
  type ClosingChecklistItemKey,
} from '../../hooks/api/useSiteClosingChecklist';
import { useSiteTerrainConfig } from '../../hooks/api/useSiteTerrainConfig';
import { useSiteHeuresOuverture } from '../../hooks/api/useSiteHeuresOuverture';
import { useSiteDayHours } from '../../hooks/api/useSiteDayHours';
import { PhotoCaptureField, type CapturedPhoto } from '../../components/forms/PhotoCaptureField';
import { ConditionalQuestion } from '../../components/forms/ConditionalQuestion';
import { FormLockedBanner } from '../../components/forms/FormLockedBanner';
import { LockedPhotoThumb } from '../../components/forms/LockedPhotoThumb';
import type { ClosingFormData } from '../../types/form.types';
import Image from 'next/image';
import { submitClosingForm } from './actions';
import { SUMUP_ENABLED } from '../../lib/cashReporting';
import { isBrowserOffline } from '../../lib/offline';
import { compressImageFile } from '../../lib/compressImageFile';
import { formatDateTime, formatMissionDate } from '../../lib/formatDate';
import { watchTime } from '../../lib/watchTime';
import { getDevDateOverride } from '../../lib/dev/dateOverrideClient';
import { evaluateClosingForce, GEO_CLOSE_MAX_METERS } from '../../lib/geo';
import { requestGeolocation, type GeoFix } from '../../lib/geolocation';
import {
  getExpectedClosingDeadline,
  PARIS_TIME_ZONE,
} from '../../lib/parisTime';
import { dayHourKey, effectiveHeuresForDate } from '../../lib/siteDayHours';
import { PageHeader } from '../../components/layout/PageHeader';
import { PageSectionTitle } from '../../components/layout/PageSectionTitle';
import { FormScrollLayout } from '../../components/layout/FormScrollLayout';
import { FormPinnedPageHeader } from '../../components/layout/FormPinnedPageHeader';
import { PrimaryButton } from '../../components/common/PrimaryButton';
import { FormMissingFieldsHint } from '../../components/forms/FormMissingFieldsHint';
import { BottomSheetModal } from '../../components/common/BottomSheetModal';
import { RADIUS } from '../../constants/design';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Libellé deadline fermeture type `19H05` (Europe/Paris). */
function formatClosingDeadlineLabel(deadline: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: PARIS_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(deadline);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${hour}H${minute}`;
}

function formatEurAmount(n: number): string {
  return n.toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function numFromDb(value: string | number | null | undefined): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

type ClosingFieldKey = keyof ClosingFormData;

type ClosingSectionField = {
  key: ClosingFieldKey;
  labelKey: string;
  unit?: 'eur' | 'count';
  required?: boolean;
  inputMode?: 'decimal' | 'numeric';
  helpKey?: string;
};

type ClosingSection = {
  titleKey: string;
  fields: ClosingSectionField[];
};

/** Ordre : Rémunération (chiffres + payes) → Points caisse → Tickets. */
const EARLY_SECTIONS: ClosingSection[] = [
  {
    titleKey: 'forms.closing.sectionPaie',
    fields: [
      { key: 'recetteTotale', labelKey: 'forms.closing.recetteTotale', unit: 'eur', required: true },
      { key: 'carteBleue', labelKey: 'forms.closing.carteBleue', unit: 'eur' },
      {
        key: 'espSumup',
        labelKey: 'forms.closing.espSumup',
        unit: 'eur',
        required: true,
      },
      { key: 'confiserie', labelKey: 'forms.closing.confiserie', unit: 'eur' },
      {
        key: 'nombreEnfants',
        labelKey: 'forms.closing.nombreEnfants',
        unit: 'count',
        inputMode: 'numeric',
      },
      { key: 'payeDuJour', labelKey: 'forms.closing.payeDuJour', unit: 'eur' },
      {
        key: 'payeManquanteRecuperee',
        labelKey: 'forms.closing.payeManquanteRecuperee',
        unit: 'eur',
      },
      { key: 'payeDuDouble', labelKey: 'forms.closing.payeDuDouble', unit: 'eur' },
      {
        key: 'frais',
        labelKey: 'forms.closing.frais',
        unit: 'eur',
        helpKey: 'forms.closing.fraisHelp',
      },
    ],
  },
  {
    titleKey: 'forms.closing.sectionPointsCaisse',
    fields: [
      { key: 'pointCaisse13h', labelKey: 'forms.closing.pointCaisse13h', unit: 'eur' },
      { key: 'pointCaisse20h', labelKey: 'forms.closing.pointCaisse20h', unit: 'eur' },
    ],
  },
  {
    titleKey: 'forms.closing.sectionTickets',
    fields: [
      {
        key: 'ticketsOuverture',
        labelKey: 'forms.closing.ticketsOuverture',
        unit: 'count',
        inputMode: 'numeric',
      },
      {
        key: 'ticketsFermeture',
        labelKey: 'forms.closing.ticketsFermeture',
        unit: 'count',
        inputMode: 'numeric',
      },
    ],
  },
];

const ALL_NUMERIC_FIELDS = EARLY_SECTIONS.flatMap((s) => s.fields);

const FORM_FIELD_TO_FORMDATA_KEY: Record<ClosingFieldKey, string | null> = {
  missionId: null,
  recetteTotale: 'recetteTotale',
  carteBleue: 'carteBleue',
  espSumup: 'espSumup',
  nombreEnfants: 'nbEnfants',
  ticketsOuverture: 'ticketsOuverture',
  ticketsFermeture: 'ticketsFermeture',
  payeDuJour: 'payeJour',
  payeManquanteRecuperee: 'payeManquanteRecuperee',
  payeDuDouble: 'payeDouble',
  frais: 'frais',
  fraisRaison: null,
  pointCaisse13h: 'pointCaisse13h',
  pointCaisse20h: 'pointCaisse20h',
  avisGoogleCount: null,
  confiserie: 'confiserie',
  observations: 'observations',
  telecollectePhotoUri: null,
  telecollectePhotoSource: null,
  telecollectePhotoCapturedAtMs: null,
};

function ClosingMission() {
  const missionId = Number(useSearchParams().get('id'));
  return <ClosingContent key={missionId} missionId={missionId} />;
}

function ClosingContent({ missionId }: { missionId: number }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { colors } = useThemeColors();
  const { t } = useTranslation();
  const { data: currentUser } = useCurrentUser();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { data: mission } = usePlanningById(
    Number.isFinite(missionId) && missionId > 0 ? missionId : null,
  );
  const missionDateIso = mission ? `${mission.year}-${pad2(mission.month)}-${pad2(mission.day)}` : null;

  const equipment = useEquipment(mission?.site_id, missionDateIso, true);
  const { data: closingChecklistItems } = useSiteClosingChecklist(mission?.site_id);
  const { data: terrainConfig } = useSiteTerrainConfig(mission?.site_id);
  const { data: heuresSemaine } = useSiteHeuresOuverture(mission?.site_id);
  const { data: hourOverrides } = useSiteDayHours(
    mission?.site_id ? [mission.site_id] : [],
    missionDateIso ? [missionDateIso] : [],
  );
  const showParkingPhoto = terrainConfig?.carteParkingEnabled === true;
  const showConfiserie = terrainConfig?.standConfiserie === true;
  const { data: formsStatus } = useMissionForms(mission?.site_id, missionDateIso ?? undefined);
  const { data: existingClosing, isLoading: existingClosingLoading } = useExistingClosingForm(
    mission?.site_id,
    missionDateIso,
  );
  const { data: openingBundle } = useExistingOpeningForm(mission?.site_id, missionDateIso);
  const morningCarteParking = openingBundle?.dailyInfo?.carte_parking ?? null;
  const isLocked = existingClosing != null;
  const hydratedRef = useRef(false);

  const telecollecteSigned = useTelecollecteSignedUrl(
    isLocked ? existingClosing?.photo_url : null,
  );
  const parkingSigned = useTelecollecteSignedUrl(
    isLocked ? existingClosing?.photo_parking_url : null,
  );
  const seauSigned = useTelecollecteSignedUrl(isLocked ? existingClosing?.photo_seau_url : null);

  const [reviewsEdited, setReviewsEdited] = useState(false);
  const [form, setForm] = useState<ClosingFormData>({
    missionId,
    recetteTotale: null,
    carteBleue: null,
    espSumup: null,
    nombreEnfants: null,
    ticketsOuverture: null,
    ticketsFermeture: null,
    payeDuJour: null,
    payeManquanteRecuperee: null,
    payeDuDouble: null,
    frais: null,
    fraisRaison: '',
    pointCaisse13h: null,
      pointCaisse20h: null,
      avisGoogleCount: null,
      confiserie: null,
      observations: '',
      telecollectePhotoUri: null,
      telecollectePhotoSource: null,
      telecollectePhotoCapturedAtMs: null,
    });
  const [checklist, setChecklist] = useState<Partial<Record<ClosingChecklistItemKey, boolean>>>({});

  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [parkingPhoto, setParkingPhoto] = useState<CapturedPhoto | null>(null);
  const [carteParkingSoir, setCarteParkingSoir] = useState<boolean | null>(null);
  const [nettoyageFait, setNettoyageFait] = useState<boolean | null>(null);
  const [nettoyageRaison, setNettoyageRaison] = useState('');
  const [seauPhoto, setSeauPhoto] = useState<CapturedPhoto | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<
    | ClosingFieldKey
    | 'photo'
    | 'parkingPhoto'
    | 'carteParkingSoir'
    | 'nettoyageFait'
    | 'nettoyageRaison'
    | 'seauPhoto'
    | null
  >(null);
  const [envelopeConfirmed, setEnvelopeConfirmed] = useState(false);
  const [forceModalOpen, setForceModalOpen] = useState(false);
  const [forceReasonEmpty, setForceReasonEmpty] = useState(false);
  const [geoFix, setGeoFix] = useState<GeoFix | null>(null);
  const [forceRevealed, setForceRevealed] = useState(false);
  const [pending, startTransition] = useTransition();
  const [missingOpen, setMissingOpen] = useState(false);

  // X = espèces enveloppe ; Y = CB enveloppe (null → 0). Pas stockés en base.
  // Esp. SumUp détaille la recette et ne constitue pas une sortie de caisse.
  // Sorties espèces : CB + rémunérations + payé manquante récupérée + frais.
  const enveloppeEspeces =
    (form.recetteTotale ?? 0) -
    (form.carteBleue ?? 0) -
    (form.payeDuJour ?? 0) -
    (form.payeDuDouble ?? 0) -
    (form.payeManquanteRecuperee ?? 0) -
    (form.frais ?? 0);
  const enveloppeCb = form.carteBleue ?? 0;
  const enveloppeAnomaly = enveloppeEspeces < 0;
  const remarqueTrim = form.observations.trim();
  const remarqueMissing = remarqueTrim.length === 0;
  // Une seule case libre (Remarque en tête) : frais / parking / nettoyage / forçage
  // y puisent — plus de sous-champs « raison ».
  const fraisNeedsRemarque = (form.frais ?? 0) > 0 && remarqueMissing;

  useEffect(() => {
    if (!existingClosing || hydratedRef.current) return;
    hydratedRef.current = true;
    setForm({
      missionId,
      recetteTotale: numFromDb(existingClosing.recette_totale),
      carteBleue: numFromDb(existingClosing.carte_bleue),
      espSumup: numFromDb(existingClosing.esp_sumup),
      nombreEnfants: existingClosing.nb_enfants,
      ticketsOuverture: existingClosing.tickets_ouverture,
      ticketsFermeture: existingClosing.tickets_fermeture,
      payeDuJour: numFromDb(existingClosing.paye_jour),
      payeManquanteRecuperee: numFromDb(existingClosing.paye_manquante_recuperee),
      payeDuDouble: numFromDb(existingClosing.paye_double),
      frais: numFromDb(existingClosing.frais),
      fraisRaison: existingClosing.frais_raison?.trim() ?? '',
      pointCaisse13h: numFromDb(existingClosing.point_caisse_13_14),
      pointCaisse20h: numFromDb(existingClosing.point_caisse_20_2035),
      avisGoogleCount: existingClosing.avis_google_count,
      confiserie: numFromDb(existingClosing.confiserie),
      observations: existingClosing.observations ?? '',
      telecollectePhotoUri: existingClosing.photo_url,
      telecollectePhotoSource: existingClosing.photo_source,
      telecollectePhotoCapturedAtMs: existingClosing.photo_captured_at
        ? new Date(existingClosing.photo_captured_at).getTime()
        : null,
    });
    setChecklist(
      (existingClosing.checklist ?? {}) as Partial<Record<ClosingChecklistItemKey, boolean>>,
    );
    setNettoyageFait(existingClosing.nettoyage_fait);
    setNettoyageRaison(existingClosing.nettoyage_raison ?? '');
    setCarteParkingSoir(
      existingClosing.carte_parking ??
        (existingClosing.photo_parking_url ? true : existingClosing.photo_parking_raison ? false : null),
    );
    setEnvelopeConfirmed(true);
  }, [existingClosing, missionId]);

  const heuresEffectives =
    missionDateIso && mission
      ? effectiveHeuresForDate(
          heuresSemaine,
          missionDateIso,
          hourOverrides?.get(dayHourKey(mission.site_id, missionDateIso)),
        )
      : (heuresSemaine ?? null);
  const closingDeadline = missionDateIso
    ? getExpectedClosingDeadline(missionDateIso, heuresEffectives ?? null)
    : null;
  const closingDeadlineLabel = closingDeadline
    ? formatClosingDeadlineLabel(closingDeadline)
    : '20H00';

  const [now, setNow] = useState(() => new Date());
  // Dépendre de l'instant et non de l'objet Date recréé à chaque saisie.
  const deadlineMs = closingDeadline?.getTime() ?? null;
  useEffect(() => watchTime(deadlineMs, () => {
    setNow(getDevDateOverride() ?? new Date());
  }), [deadlineMs]);

  useEffect(() => {
    let cancelled = false;
    void requestGeolocation().then((fix) => {
      if (cancelled) return;
      setGeoFix(fix);
    });
    return () => {
      cancelled = true;
    };
  }, [mission?.site_id, missionDateIso]);

  const isBeforeClosingDeadline = closingDeadline !== null && now < closingDeadline;

  const forceCheck = evaluateClosingForce({
    anchorLatitude: mission?.site_details?.latitude ?? formsStatus?.openingLat,
    anchorLongitude: mission?.site_details?.longitude ?? formsStatus?.openingLng,
    clientLatitude: geoFix?.ok ? geoFix.latitude : null,
    clientLongitude: geoFix?.ok ? geoFix.longitude : null,
    beforeDeadline: isBeforeClosingDeadline,
    geoRequiredLatitude: formsStatus?.openingLat,
    geoRequiredLongitude: formsStatus?.openingLng,
  });
  const isFar = geoFix?.ok === true && forceCheck.distanceM != null;
  const geoDenied = geoFix?.ok === false && geoFix.error === 'denied';
  const geoTimeout = geoFix?.ok === false && geoFix.error === 'timeout';
  // Avant l'échéance (`ferme`) on laisse remplir le formulaire : la
  // validation classique attend l'heure. « Forcer » seulement si trop loin,
  // GPS KO déjà révélé, ou choix explicite de fermer le site plus tôt.
  const parkingLostForce =
    showParkingPhoto && carteParkingSoir === false && morningCarteParking === true;
  const needsForceUi = (forceRevealed && forceCheck.needsForce) || isFar || parkingLostForce;
  const showForceModal = forceModalOpen && needsForceUi;
  const forceModalTitleKey = isFar
    ? 'forms.closing.forceReasonLabelFar'
    : forceCheck.geoFailed
      ? geoDenied
        ? 'forms.closing.forceReasonLabelGeoDenied'
        : 'forms.closing.forceReasonLabelGeo'
      : parkingLostForce
        ? 'forms.closing.forceReasonLabelParking'
        : 'forms.closing.forceReasonLabelEarly';
  const forceModalHintKey = isFar
    ? 'forms.closing.forceReasonHintFar'
    : forceCheck.geoFailed
      ? geoDenied
        ? 'forms.closing.forceReasonHintGeoDenied'
        : geoTimeout
          ? 'forms.closing.forceReasonHintGeoTimeout'
          : 'forms.closing.forceReasonHintGeo'
      : parkingLostForce
        ? 'forms.closing.forceReasonHintParking'
        : 'forms.closing.forceReasonHintEarly';
  const parkingSatisfied =
    !showParkingPhoto ||
    (carteParkingSoir === true && parkingPhoto !== null) ||
    (carteParkingSoir === false && !remarqueMissing);
  const nettoyageSatisfied =
    nettoyageFait === null
      ? false
      : nettoyageFait === true
        ? seauPhoto !== null
        : !remarqueMissing;
  const remarqueRequired =
    fraisNeedsRemarque ||
    (showParkingPhoto && carteParkingSoir === false) ||
    nettoyageFait === false;

  const formValid =
    equipment.complete &&
    form.recetteTotale !== null &&
    (!SUMUP_ENABLED || form.espSumup !== null) &&
    photoFile !== null &&
    form.telecollectePhotoSource !== null &&
    parkingSatisfied &&
    (!showConfiserie || form.confiserie !== null) &&
    nettoyageFait !== null &&
    nettoyageSatisfied &&
    !fraisNeedsRemarque &&
    envelopeConfirmed;

  const missingFieldLabels = useMemo(() => {
    const items: string[] = [];
    if (!equipment.complete) items.push(t('equipment.incomplete'));
    if (form.recetteTotale === null) items.push(t('forms.closing.recetteTotale'));
    if (SUMUP_ENABLED && form.espSumup === null) items.push(t('forms.closing.espSumup'));
    if (showConfiserie && form.confiserie === null) items.push(t('forms.closing.confiserie'));
    if (photoFile === null || form.telecollectePhotoSource === null) {
      items.push(t('forms.closing.telecollectePhoto'));
    }
    if (showParkingPhoto && carteParkingSoir === null) {
      items.push(t('forms.closing.carteParkingSoir'));
    }
    if (showParkingPhoto && carteParkingSoir === true && parkingPhoto === null) {
      items.push(t('forms.closing.parkingPhoto'));
    }
    if (showParkingPhoto && carteParkingSoir === false && remarqueMissing) {
      items.push(t('forms.closing.parkingPhotoOrReason'));
    }
    if (nettoyageFait === null) {
      items.push(t('forms.closing.nettoyageFait'));
    } else if (nettoyageFait === true && seauPhoto === null) {
      items.push(t('forms.closing.photoSeau'));
    } else if (nettoyageFait === false && remarqueMissing) {
      items.push(t('forms.closing.sectionRemarque'));
    }
    if (fraisNeedsRemarque) items.push(t('forms.closing.sectionRemarque'));
    if (!envelopeConfirmed) items.push(t('forms.closing.envelopeCheckbox'));
    return items;
  }, [
    form.recetteTotale,
    form.espSumup,
    form.confiserie,
    form.telecollectePhotoSource,
    photoFile,
    showParkingPhoto,
    parkingSatisfied,
    carteParkingSoir,
    parkingPhoto,
    showConfiserie,
    nettoyageFait,
    seauPhoto,
    remarqueMissing,
    fraisNeedsRemarque,
    envelopeConfirmed,
    equipment.complete,
    t,
  ]);

  function updateNumericField(key: ClosingFieldKey, value: number | null) {
    setForm((f) => ({ ...f, [key]: value }));
    if (fieldError === key) setFieldError(null);
    if (
      key === 'recetteTotale' ||
      key === 'carteBleue' ||
      key === 'espSumup' ||
      key === 'payeDuJour' ||
      key === 'payeDuDouble' ||
      key === 'payeManquanteRecuperee' ||
      key === 'frais'
    ) {
      setEnvelopeConfirmed(false);
    }
  }

  function renderNumericSection(section: ClosingSection) {
    const fields = section.fields.filter(
      (f) => (f.key !== 'confiserie' || showConfiserie) &&
        (f.key !== 'espSumup' || (isLocked ? form.espSumup !== null : SUMUP_ENABLED)),
    );
    if (fields.length === 0) return null;
    return (
      <FormSection key={section.titleKey} title={t(section.titleKey)}>
        <div className="flex flex-col gap-4">
          {fields.map(({ key, labelKey, unit, required, inputMode, helpKey }) => (
            <div key={key} className="space-y-2">
              <FormNumberInput
                label={t(labelKey)}
                value={form[key] as number | null}
                onChange={(v) => updateNumericField(key, v)}
                unit={unit}
                captureEuros={key === 'espSumup'}
                placeholder={key === 'espSumup' ? t('forms.closing.espSumupPlaceholder') : undefined}
                required={required || (key === 'confiserie' && showConfiserie)}
                error={fieldError === key}
                inputMode={inputMode ?? 'decimal'}
                helpText={helpKey ? t(helpKey) : undefined}
                readOnly={isLocked}
              />
              {key === 'espSumup' && !isLocked && (
                <p className="text-xs" style={{ color: colors.TEXT_SECONDARY }}>
                  {t('forms.closing.espSumupHelp')}
                </p>
              )}
              {key === 'frais' && (form.frais ?? 0) > 0 && !isLocked ? (
                <p className="text-xs" style={{ color: colors.TEXT_SECONDARY }}>
                  {t('forms.closing.fraisRaisonViaRemarque')}
                </p>
              ) : null}
            </div>
          ))}
        </div>
      </FormSection>
    );
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const capturedAtMs = file.lastModified;
    const compressed = await compressImageFile(file);
    setPhotoFile(compressed);
    setFieldError(null);
    setForm((f) => {
      if (f.telecollectePhotoUri?.startsWith('blob:')) {
        URL.revokeObjectURL(f.telecollectePhotoUri);
      }
      const url = URL.createObjectURL(compressed);
      return {
        ...f,
        telecollectePhotoUri: url,
        telecollectePhotoSource: 'phototheque',
        telecollectePhotoCapturedAtMs: capturedAtMs,
      };
    });
  };

  const photoDateLabel =
    form.telecollectePhotoCapturedAtMs != null
      ? formatDateTime(new Date(form.telecollectePhotoCapturedAtMs))
      : null;

  function assertClosingFormReady(): boolean {
    setSubmitError(null);
    if (!mission) {
      setSubmitError('Mission introuvable.');
      return false;
    }
    if (!currentUser?.user) {
      setSubmitError('Session invalide. Reconnecte-toi.');
      return false;
    }
    if (isBrowserOffline()) {
      setSubmitError(t('forms.common.errorOffline'));
      return false;
    }
    if (form.recetteTotale === null) {
      setFieldError('recetteTotale');
      setSubmitError(t('forms.closing.step1Error'));
      return false;
    }
    if (SUMUP_ENABLED && form.espSumup === null) {
      setFieldError('espSumup');
      setSubmitError(t('forms.closing.espSumupHelp'));
      return false;
    }
    if (!photoFile || !form.telecollectePhotoSource) {
      setFieldError('photo');
      setSubmitError(t('forms.closing.errorPhoto'));
      return false;
    }
    if (showParkingPhoto && carteParkingSoir === null) {
      setFieldError('carteParkingSoir');
      setSubmitError(t('forms.closing.errorCarteParkingSoir'));
      return false;
    }
    if (showParkingPhoto && carteParkingSoir === true && !parkingPhoto) {
      setFieldError('parkingPhoto');
      setSubmitError(t('forms.closing.errorParkingPhotoPresent'));
      return false;
    }
    if (showParkingPhoto && carteParkingSoir === false && remarqueMissing) {
      setFieldError('observations');
      setSubmitError(t('forms.closing.errorParkingPhoto'));
      return false;
    }
    if (nettoyageFait === null) {
      setFieldError('nettoyageFait');
      setSubmitError(t('forms.closing.errorNettoyageFait'));
      return false;
    }
    if (nettoyageFait === true && !seauPhoto) {
      setFieldError('seauPhoto');
      setSubmitError(t('forms.closing.errorPhotoSeau'));
      return false;
    }
    if (nettoyageFait === false && remarqueMissing) {
      setFieldError('observations');
      setSubmitError(t('forms.closing.errorNettoyageRaison'));
      return false;
    }
    if (fraisNeedsRemarque) {
      setFieldError('observations');
      setSubmitError(t('forms.closing.errorFraisRaison'));
      return false;
    }
    if (!envelopeConfirmed) {
      setSubmitError(t('forms.closing.envelopeError'));
      return false;
    }
    setFieldError(null);
    return true;
  }

  function handleSubmit() {
    if (!assertClosingFormReady()) return;

    if (needsForceUi) {
      setForceReasonEmpty(false);
      setForceModalOpen(true);
      return;
    }

    if (isBeforeClosingDeadline) {
      return;
    }

    startClosingSubmit(null);
  }

  function handleCloseEarly() {
    if (!assertClosingFormReady()) return;
    setForceRevealed(true);
    setForceReasonEmpty(false);
    setForceModalOpen(true);
  }

  function handleForceConfirm() {
    const reason = remarqueTrim;
    if (reason.length === 0) {
      setForceReasonEmpty(true);
      setFieldError('observations');
      return;
    }
    setForceReasonEmpty(false);
    startClosingSubmit(reason);
  }

  function startClosingSubmit(reason: string | null) {
    if (!mission || !photoFile || !form.telecollectePhotoSource) return;
    if (showParkingPhoto && carteParkingSoir === null) return;
    if (showParkingPhoto && carteParkingSoir === true && !parkingPhoto) return;
    if (showParkingPhoto && carteParkingSoir === false && remarqueMissing) return;
    if (nettoyageFait === null) return;
    if (nettoyageFait === true && !seauPhoto) return;
    if (nettoyageFait === false && remarqueMissing) return;

    const date = `${mission.year}-${pad2(mission.month)}-${pad2(mission.day)}`;
    const siteLat = mission.site_details?.latitude ?? formsStatus?.openingLat;
    const siteLng = mission.site_details?.longitude ?? formsStatus?.openingLng;
    const photoToUpload = photoFile;
    const photoSource = form.telecollectePhotoSource;

    startTransition(async () => {
      try {
        let clientLat: number | null = null;
        let clientLng: number | null = null;
        let clientAccuracyM: number | null = null;
        let clientGeoError: string | null = null;
        const fix = await requestGeolocation();
        setGeoFix(fix);
        if (fix.ok) {
          clientLat = fix.latitude;
          clientLng = fix.longitude;
          clientAccuracyM = fix.accuracyM;
        } else {
          clientGeoError = fix.error;
        }

        const check = evaluateClosingForce({
          anchorLatitude: siteLat,
          anchorLongitude: siteLng,
          clientLatitude: clientLat,
          clientLongitude: clientLng,
          beforeDeadline: closingDeadline !== null && (getDevDateOverride() ?? new Date()) < closingDeadline,
          geoRequiredLatitude: formsStatus?.openingLat,
          geoRequiredLongitude: formsStatus?.openingLng,
        });
        if (check.needsForce || parkingLostForce) {
          const trimmed = (reason ?? '').trim();
          if (trimmed.length === 0) {
            setForceRevealed(true);
            setForceReasonEmpty(false);
            setForceModalOpen(true);
            return;
          }
        }

        const fd = new FormData();
        fd.set('equipment', JSON.stringify(equipment.answers));
        fd.set('siteId', String(mission.site_id));
        fd.set('date', date);

        for (const { key } of ALL_NUMERIC_FIELDS) {
          if (key === 'espSumup' && !SUMUP_ENABLED) continue;
          const dataKey = FORM_FIELD_TO_FORMDATA_KEY[key];
          if (!dataKey) continue;
          const value = form[key];
          fd.set(dataKey, value === null || value === undefined ? '' : String(value));
        }
        fd.set(
          'fraisRaison',
          (form.frais ?? 0) > 0 ? remarqueTrim : form.fraisRaison.trim(),
        );
        fd.set('observations', form.observations);
        fd.set('avisGoogleCount', form.avisGoogleCount === null ? '' : String(form.avisGoogleCount));
        fd.set('checklist', JSON.stringify(checklist));
        fd.set('photo', photoToUpload);
        fd.set('photoSource', photoSource);
        if (form.telecollectePhotoCapturedAtMs != null) {
          fd.set('photoCapturedAtMs', String(form.telecollectePhotoCapturedAtMs));
        }
        if (showParkingPhoto && carteParkingSoir !== null) {
          fd.set('carteParking', carteParkingSoir ? '1' : '0');
        }
        if (showParkingPhoto && carteParkingSoir === true && parkingPhoto) {
          fd.set('parkingPhoto', parkingPhoto.file);
          fd.set('parkingPhotoSource', parkingPhoto.source);
          fd.set('parkingPhotoCapturedAtMs', String(parkingPhoto.capturedAtMs));
        }
        if (showParkingPhoto && carteParkingSoir === false && remarqueTrim) {
          fd.set('parkingPhotoRaison', remarqueTrim);
        }
        fd.set('nettoyageFait', nettoyageFait ? '1' : '0');
        if (nettoyageFait === true && seauPhoto) {
          fd.set('seauPhoto', seauPhoto.file);
          fd.set('seauPhotoSource', seauPhoto.source);
          fd.set('seauPhotoCapturedAtMs', String(seauPhoto.capturedAtMs));
        }
        if (nettoyageFait === false) {
          fd.set('nettoyageRaison', remarqueTrim);
        }
        if (clientLat != null) fd.set('clientLat', String(clientLat));
        if (clientLng != null) fd.set('clientLng', String(clientLng));
        if (clientAccuracyM != null) fd.set('clientAccuracyM', String(clientAccuracyM));
        if (clientGeoError != null) fd.set('clientGeoError', clientGeoError);
        if ((check.needsForce || parkingLostForce) && reason) fd.set('forceReason', reason.trim());

        const result = await submitClosingForm(fd);
        if (!result.ok) {
          setSubmitError(result.error);
          return;
        }

        setForceModalOpen(false);

        queryClient.invalidateQueries({ queryKey: ['missionForms'] });
        queryClient.invalidateQueries({ queryKey: ['existingClosingForm'] });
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
            {t('forms.closing.successTitle')}
          </h2>
          <p className="text-base text-center" style={{ color: colors.TEXT_SECONDARY }}>
            {t('forms.closing.successDescription')}
          </p>
          <PrimaryButton onClick={() => router.back()} className="mt-4 px-6 py-3 text-base">
            Retour au planning
          </PrimaryButton>
        </div>
      </FormScrollLayout>
    );
  }

  if (existingClosingLoading && !existingClosing) {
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
        <div className="px-4 py-3" style={{ backgroundColor: colors.BG_SECONDARY }}>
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
              if (!formValid) {
                setMissingOpen(true);
                return;
              }
              handleSubmit();
            }}
            disabled={pending || (formValid && isBeforeClosingDeadline && !needsForceUi)}
            aria-disabled={!formValid || pending}
            className={`w-full py-4 text-base${!formValid && !pending ? ' opacity-45' : ''}`}
            style={needsForceUi ? { backgroundColor: colors.DANGER } : undefined}
          >
            {pending
              ? '...'
              : needsForceUi
                ? t('forms.closing.forceSubmit')
                : isBeforeClosingDeadline
                  ? t('forms.closing.waitSubmit', { time: closingDeadlineLabel })
                  : t('forms.closing.submit')}
          </PrimaryButton>
          {isBeforeClosingDeadline && !needsForceUi && (
            <PrimaryButton
              onClick={() => {
                if (!formValid) {
                  setMissingOpen(true);
                  return;
                }
                handleCloseEarly();
              }}
              disabled={pending}
              aria-disabled={!formValid || pending}
              className={`mt-2 w-full py-4 text-base${!formValid && !pending ? ' opacity-45' : ''}`}
              style={{ backgroundColor: colors.DANGER }}
            >
              {t('forms.closing.closeEarly')}
            </PrimaryButton>
          )}
            </>
          )}
        </div>
      }
    >
      <div style={{ backgroundColor: colors.BG_SECONDARY }}>
        <FormPinnedPageHeader>
          <PageHeader
            pin="static"
            accent="red"
            title={t('forms.closing.title')}
            showBack
          />
        </FormPinnedPageHeader>
        {mission && (
          <PageSectionTitle
            title={mission.site_name}
            detail={formatMissionDate(mission.year, mission.month, mission.day)}
          />
        )}
        <div className="px-4 pb-3 pt-3">
          {isLocked && <FormLockedBanner label={t('forms.closing.lockedBanner')} />}
          {!isLocked && needsForceUi && isBeforeClosingDeadline && (
            <div
              className="mb-3 rounded-xl border px-3 py-2.5 text-sm font-semibold"
              style={{
                borderColor: colors.DANGER,
                color: colors.DANGER,
                backgroundColor: colors.ACCENT_RED_MUTED,
              }}
              role="status"
            >
              {t('forms.closing.forceEarly', { time: closingDeadlineLabel })}
            </div>
          )}
          {!isLocked && needsForceUi && forceCheck.distanceM != null && (
            <div
              className="mb-3 rounded-xl border px-3 py-2.5 text-sm font-semibold"
              style={{
                borderColor: colors.DANGER,
                color: colors.DANGER,
                backgroundColor: colors.ACCENT_RED_MUTED,
              }}
              role="status"
            >
              {t('forms.closing.forceFar', {
                meters: String(forceCheck.distanceM),
                max: String(GEO_CLOSE_MAX_METERS),
              })}
            </div>
          )}
          {!isLocked && needsForceUi && forceCheck.geoFailed && (
            <div
              className="mb-3 rounded-xl border px-3 py-2.5 text-sm font-semibold"
              style={{
                borderColor: colors.DANGER,
                color: colors.DANGER,
                backgroundColor: colors.ACCENT_RED_MUTED,
              }}
              role="status"
            >
              {t('forms.closing.forceGeoFailed')}
            </div>
          )}
          <div className="card-surface space-y-4 px-4 py-4">
            <FormSection
              title={t('forms.closing.sectionRemarque')}
              optional={!remarqueRequired}
              optionalLabel={t('forms.common.optional')}
            >
              <textarea
                placeholder={isLocked ? undefined : t('forms.closing.observationsPlaceholder')}
                value={form.observations}
                readOnly={isLocked}
                onChange={(e) => {
                  const observations = e.target.value;
                  setForm((f) => ({ ...f, observations }));
                  if (e.target.value.trim()) {
                    if (fieldError === 'observations') setFieldError(null);
                    setForceReasonEmpty(false);
                  }
                }}
                rows={2}
                className="min-h-[72px] w-full resize-none rounded-xl border px-3 py-3 text-base"
                style={{
                  color: colors.TEXT_PRIMARY,
                  borderColor:
                    fieldError === 'observations' ||
                    (remarqueRequired && remarqueMissing)
                      ? colors.DANGER
                      : colors.BORDER,
                  backgroundColor: isLocked ? colors.BG_PRIMARY : colors.BG_SECONDARY,
                  borderRadius: RADIUS.sm,
                  opacity: isLocked ? 0.92 : 1,
                }}
                aria-required={remarqueRequired && !isLocked}
                aria-invalid={
                  fieldError === 'observations' || (remarqueRequired && remarqueMissing)
                }
              />
            </FormSection>

            {EARLY_SECTIONS.map(renderNumericSection)}

            <FormSection title={t('equipment.verify')}>
              <EquipmentControl model={equipment} locked={isLocked ? (existingClosing?.equipment_report ?? null) : undefined} />
            </FormSection>

            {closingChecklistItems && closingChecklistItems.length > 0 && (
              <FormSection title={t('forms.closing.sectionChecklist')}>
                <div className="flex flex-col gap-2.5">
                  {closingChecklistItems.map((item) => (
                    <label
                      key={item}
                      className="flex min-h-[44px] items-center gap-3 text-sm font-medium"
                    >
                      <input
                        type="checkbox"
                        checked={checklist[item] ?? false}
                        disabled={isLocked}
                        onChange={(e) =>
                          setChecklist((prev) => ({ ...prev, [item]: e.target.checked }))
                        }
                        className="size-5 shrink-0"
                        style={{ accentColor: colors.PRIMARY }}
                      />
                      <span style={{ color: colors.TEXT_PRIMARY }}>
                        {t(`forms.closing.checklistItems.${item}`)}
                      </span>
                    </label>
                  ))}
                </div>
              </FormSection>
            )}

            {showParkingPhoto && (
              <FormSection title={t('forms.closing.sectionParkingPhoto')}>
                <ConditionalQuestion
                  label={t('forms.closing.carteParkingSoir')}
                  value={carteParkingSoir}
                  onChange={(v) => {
                    setCarteParkingSoir(v);
                    if (!v) setParkingPhoto(null);
                    if (
                      fieldError === 'carteParkingSoir' ||
                      fieldError === 'parkingPhoto' ||
                      fieldError === 'observations'
                    ) {
                      setFieldError(null);
                    }
                  }}
                  yesLabel={t('forms.opening.fondDeCaisseYes')}
                  noLabel={t('forms.opening.fondDeCaisseNo')}
                  required
                  error={fieldError === 'carteParkingSoir'}
                  disabled={isLocked}
                />
                {isLocked ? (
                  existingClosing?.photo_parking_url ? (
                    <LockedPhotoThumb
                      label={t('forms.closing.parkingPhoto')}
                      signedUrl={parkingSigned.data ?? null}
                      source={existingClosing?.photo_parking_source ?? null}
                      capturedAtIso={existingClosing?.photo_parking_captured_at ?? null}
                    />
                  ) : carteParkingSoir === false ? (
                    <p className="text-sm" style={{ color: colors.TEXT_SECONDARY }}>
                      {existingClosing?.photo_parking_raison?.trim() ||
                        t('forms.closing.parkingPhotoReason')}
                    </p>
                  ) : null
                ) : carteParkingSoir === true ? (
                  <div className="flex flex-col gap-3">
                    <PhotoCaptureField
                      label={t('forms.closing.parkingPhoto')}
                      value={parkingPhoto}
                      onChange={(photo) => {
                        setParkingPhoto(photo);
                        if (fieldError === 'parkingPhoto' || fieldError === 'observations') {
                          setFieldError(null);
                        }
                      }}
                      required
                    />
                    {fieldError === 'parkingPhoto' && (
                      <p className="text-sm font-medium" style={{ color: colors.DANGER }}>
                        {t('forms.closing.errorParkingPhotoPresent')}
                      </p>
                    )}
                  </div>
                ) : carteParkingSoir === false ? (
                  <p className="text-xs" style={{ color: colors.TEXT_SECONDARY }}>
                    {t('forms.closing.parkingPhotoReasonViaRemarque')}
                  </p>
                ) : null}
              </FormSection>
            )}

            <FormSection title={t('forms.closing.sectionAvisGoogle')}>
              <FormNumberInput
                label={t('forms.closing.avisGoogleCount')}
                value={isLocked || reviewsEdited ? form.avisGoogleCount : formsStatus?.reviews ?? null}
                onChange={(v) => {
                  setReviewsEdited(true);
                  setForm((f) => ({ ...f, avisGoogleCount: v }));
                }}
                unit="count"
                inputMode="numeric"
                readOnly={isLocked}
              />
            </FormSection>

            <FormSection title={t('forms.closing.sectionNotes')}>
              <ConditionalQuestion
                label={t('forms.closing.nettoyageFait')}
                value={nettoyageFait}
                onChange={(v) => {
                  setNettoyageFait(v);
                  if (!v) setSeauPhoto(null);
                  if (
                    fieldError === 'nettoyageFait' ||
                    fieldError === 'nettoyageRaison' ||
                    fieldError === 'seauPhoto' ||
                    fieldError === 'observations'
                  ) {
                    setFieldError(null);
                  }
                }}
                yesLabel={t('forms.opening.fondDeCaisseYes')}
                noLabel={t('forms.opening.fondDeCaisseNo')}
                required
                error={fieldError === 'nettoyageFait'}
                disabled={isLocked}
              />
              {nettoyageFait === false && !isLocked && (
                <p className="text-xs" style={{ color: colors.TEXT_SECONDARY }}>
                  {t('forms.closing.nettoyageRaisonViaRemarque')}
                </p>
              )}
              {isLocked && nettoyageFait === false && nettoyageRaison.trim() && (
                <p className="text-sm" style={{ color: colors.TEXT_SECONDARY }}>
                  {nettoyageRaison}
                </p>
              )}
              {nettoyageFait === true &&
                (isLocked ? (
                  <LockedPhotoThumb
                    label={t('forms.closing.photoSeau')}
                    signedUrl={seauSigned.data ?? null}
                    source={existingClosing?.photo_seau_source ?? null}
                    capturedAtIso={existingClosing?.photo_seau_captured_at ?? null}
                  />
                ) : (
                  <PhotoCaptureField
                    label={t('forms.closing.photoSeau')}
                    value={seauPhoto}
                    onChange={(photo) => {
                      setSeauPhoto(photo);
                      if (fieldError === 'seauPhoto') setFieldError(null);
                    }}
                    required
                  />
                ))}

              {isLocked ? (
                <LockedPhotoThumb
                  label={t('forms.closing.telecollectePhoto')}
                  signedUrl={telecollecteSigned.data ?? null}
                  source={existingClosing?.photo_source ?? null}
                  capturedAtIso={existingClosing?.photo_captured_at ?? null}
                />
              ) : (
              <div className="space-y-1.5 pt-2">
                <label className="text-sm font-semibold" style={{ color: colors.TEXT_PRIMARY }}>
                  {t('forms.closing.telecollectePhoto')}
                  <span className="ml-0.5" style={{ color: colors.DANGER }} aria-hidden>
                    *
                  </span>
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleFileChange}
                  className="hidden"
                />
                {form.telecollectePhotoUri ? (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-3">
                      <Image
                        src={form.telecollectePhotoUri}
                        alt="Photo"
                        width={72}
                        height={72}
                        className="rounded-lg object-cover"
                      />
                      <div className="flex flex-1 flex-col gap-1">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="min-h-[44px] rounded-lg border py-2 text-xs font-semibold"
                          style={{
                            borderColor: colors.PRIMARY,
                            backgroundColor: colors.PRIMARY + '15',
                            color: colors.PRIMARY,
                          }}
                        >
                          {t('forms.closing.changePhoto')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPhotoFile(null);
                            setForm((f) => {
                              if (f.telecollectePhotoUri?.startsWith('blob:')) {
                                URL.revokeObjectURL(f.telecollectePhotoUri);
                              }
                              return {
                                ...f,
                                telecollectePhotoUri: null,
                                telecollectePhotoSource: null,
                                telecollectePhotoCapturedAtMs: null,
                              };
                            });
                          }}
                          className="min-h-[44px] rounded-lg border py-2 text-xs font-semibold"
                          style={{ borderColor: colors.BORDER, color: colors.TEXT_SECONDARY }}
                        >
                          {t('forms.closing.removePhoto')}
                        </button>
                      </div>
                    </div>
                    {photoDateLabel && (
                      <div
                        className="rounded-xl border px-3 py-2 text-xs leading-relaxed"
                        style={{
                          borderColor: colors.BORDER,
                          color: colors.TEXT_SECONDARY,
                          backgroundColor: colors.BG_SECONDARY,
                        }}
                      >
                        <p>
                          <span className="font-semibold" style={{ color: colors.TEXT_PRIMARY }}>
                            {t('forms.closing.photoSourceLabel')}
                          </span>{' '}
                          {form.telecollectePhotoSource === 'camera_live'
                            ? t('forms.closing.photoSourceLive')
                            : t('forms.closing.photoSourcePhototheque')}
                        </p>
                        <p className="mt-1">
                          <span className="font-semibold" style={{ color: colors.TEXT_PRIMARY }}>
                            {t('forms.closing.photoCapturedAt')}
                          </span>{' '}
                          {photoDateLabel}
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[52px] w-full rounded-xl border py-3 text-sm font-semibold"
                    style={{
                      borderColor: fieldError === 'photo' ? colors.DANGER : colors.BORDER,
                      backgroundColor: colors.BG_SECONDARY,
                      color: colors.TEXT_PRIMARY,
                    }}
                  >
                    {t('forms.closing.addPhoto')}
                  </button>
                )}
              </div>
              )}
            </FormSection>

            <FormSection title={t('forms.closing.envelopeTitle')}>
              <div className="flex flex-col gap-3">
                {enveloppeAnomaly && (
                  <div
                    className="rounded-xl border px-3 py-2.5 text-sm font-semibold"
                    style={{
                      borderColor: colors.DANGER,
                      color: colors.DANGER,
                      backgroundColor: colors.ACCENT_RED_MUTED,
                    }}
                    role="alert"
                  >
                    {t('forms.closing.envelopeAnomaly', {
                      cash: formatEurAmount(enveloppeEspeces),
                    })}
                  </div>
                )}
                <p className="text-sm leading-relaxed" style={{ color: colors.TEXT_PRIMARY }}>
                  {t('forms.closing.envelopeConfirm', {
                    cash: formatEurAmount(enveloppeEspeces),
                    card: formatEurAmount(enveloppeCb),
                  })}
                </p>
                {form.espSumup !== null && (
                  <p className="text-sm font-medium" style={{ color: colors.TEXT_PRIMARY }}>
                    {t('forms.closing.espSumupSummary', { amount: formatEurAmount(form.espSumup) })}
                  </p>
                )}
                <label className="flex min-h-[44px] items-start gap-3 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={envelopeConfirmed}
                    disabled={isLocked}
                    onChange={(e) => {
                      setEnvelopeConfirmed(e.target.checked);
                      if (e.target.checked) setSubmitError(null);
                    }}
                    className="mt-1 size-5 shrink-0"
                    style={{ accentColor: colors.PRIMARY }}
                  />
                  <span style={{ color: colors.TEXT_PRIMARY }}>
                    {t('forms.closing.envelopeCheckbox')}
                  </span>
                </label>
              </div>
            </FormSection>
          </div>

          {submitError && !showForceModal && (
            <div
              className="mt-3 rounded-xl border px-3 py-2.5 text-sm"
              style={{ borderColor: colors.DANGER, color: colors.DANGER, backgroundColor: colors.ACCENT_RED_MUTED }}
            >
              {submitError}
            </div>
          )}
        </div>
      </div>
    </FormScrollLayout>
    <BottomSheetModal
      isOpen={showForceModal}
      onClose={() => setForceModalOpen(false)}
      colors={colors}
      title={t(forceModalTitleKey, { time: closingDeadlineLabel })}
      titleId="closing-force-reason-title"
      closeAriaLabel={t('common.cancel')}
      doneLabel={t('forms.closing.forceSubmit')}
      hideDoneButton
    >
      <p className="mb-3 text-sm leading-relaxed" style={{ color: colors.TEXT_SECONDARY }}>
        {t(forceModalHintKey, {
          time: closingDeadlineLabel,
          meters:
            forceCheck.distanceM != null
              ? String(forceCheck.distanceM)
              : String(GEO_CLOSE_MAX_METERS),
        })}
      </p>
      <label className="block text-sm" style={{ color: colors.TEXT_PRIMARY }}>
        {t('forms.closing.forceReasonNeedRemarque')}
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
        <p role="alert" style={{ color: colors.DANGER }}>{t('forms.closing.forceTooLong')}</p>
      )}
      {forceReasonEmpty && (
        <p className="mt-2 text-sm font-semibold" style={{ color: colors.DANGER }} role="alert">
          {t('forms.closing.forceReasonError')}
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
        {pending ? '...' : t('forms.closing.forceSubmit')}
      </PrimaryButton>
    </BottomSheetModal>
  </>
  );
}

export default function ClosingPage() {
  return (
    <Suspense>
      <ClosingMission />
    </Suspense>
  );
}
