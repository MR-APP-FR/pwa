'use server';

import { parseEuroAmount } from '../../lib/euroAmount';
import { SUMUP_ENABLED } from '../../lib/cashReporting';
import type { SupabaseClient } from '@supabase/supabase-js';
import { requireEmployeeSession } from '../../lib/auth/employee';
import type { PhotoSource } from '../../database/types';
import { evaluateClosingForce } from '../../lib/geo';
import {
  getExpectedClosingDeadline,
  type HeuresSemaine,
} from '../../lib/parisTime';
import { effectiveHeuresForDate } from '../../lib/siteDayHours';
import { getDevOverrideNow } from '../../lib/dev/dateOverrideServer';

/**
 * Submit fermeture : upload photo télécollecte puis upsert `closing_form`.
 * `user_id` dérivé de la session, jamais du client.
 * Distance / horaire recalculés côté serveur : une fermeture loin du
 * GPS habituel du manège ou avant `ferme` n'est acceptée qu'avec une raison,
 * et alerte le canal bureau.
 */

export type SubmitClosingResult =
  | { ok: true; id: number; photoPath: string }
  | { ok: false; error: string };

const PHOTO_BUCKET = 'telecollecte-photos';

function nullableNumber(formData: FormData, key: string): number | null {
  const raw = formData.get(key);
  if (raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function optionalCoord(formData: FormData, key: string, min: number, max: number): number | null {
  const n = nullableNumber(formData, key);
  if (n === null) return null;
  if (n < min || n > max) return null;
  return n;
}

function optionalCoordFromDb(value: unknown, min: number, max: number): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

const GEO_ERROR_CODES = new Set(['denied', 'timeout', 'unavailable', 'unsupported']);

function optionalGeoError(
  formData: FormData,
): 'denied' | 'timeout' | 'unavailable' | 'unsupported' | null {
  const raw = String(formData.get('clientGeoError') ?? '').trim();
  if (!GEO_ERROR_CODES.has(raw)) return null;
  return raw as 'denied' | 'timeout' | 'unavailable' | 'unsupported';
}

function nullableText(formData: FormData, key: string): string | null {
  const raw = formData.get(key);
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function isPhotoSource(value: unknown): value is PhotoSource {
  return value === 'camera_live' || value === 'phototheque';
}

function parseChecklist(formData: FormData): Record<string, boolean> {
  const raw = formData.get('checklist');
  if (typeof raw !== 'string' || raw.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, boolean>;
    }
  } catch {
    // ignore JSON invalide → checklist vide
  }
  return {};
}

async function siteRequiresParkingPhoto(
  supabase: SupabaseClient,
  siteId: number,
): Promise<boolean> {
  const { data } = await supabase
    .from('site_infos')
    .select('carte_parking')
    .eq('site_id', siteId)
    .maybeSingle();
  return data?.carte_parking === true;
}

async function siteRequiresConfiserie(
  supabase: SupabaseClient,
  siteId: number,
): Promise<boolean> {
  const { data } = await supabase
    .from('site_infos')
    .select('stand_confiserie')
    .eq('site_id', siteId)
    .maybeSingle();
  return data?.stand_confiserie === true;
}

async function uploadClosingPhoto(
  supabase: SupabaseClient,
  photo: File,
  pathPrefix: string,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const ext = photo.name.includes('.') ? photo.name.split('.').pop() : 'jpg';
  const objectPath = `${pathPrefix}/${Date.now()}.${ext}`;
  const upload = await supabase.storage.from(PHOTO_BUCKET).upload(objectPath, photo, {
    cacheControl: '3600',
    contentType: photo.type || 'image/jpeg',
    upsert: false,
  });
  if (upload.error) {
    return { ok: false, error: upload.error.message };
  }
  return { ok: true, path: upload.data.path };
}

export async function submitClosingForm(formData: FormData): Promise<SubmitClosingResult> {
  let report: unknown;
  try {
    report = JSON.parse(String(formData.get('equipment')));
  } catch {
    return { ok: false, error: 'Contrôle invalide.' };
  }
  if (!Array.isArray(report)) return { ok: false, error: 'Contrôle manquant.' };
  const siteId = Number(formData.get('siteId'));
  const date = String(formData.get('date') ?? '');
  const recetteTotale = Number(formData.get('recetteTotale'));
  const espSumup = parseEuroAmount(formData.get('espSumup'));
  if (SUMUP_ENABLED && espSumup === null) {
    return { ok: false, error: 'Indique les espèces enregistrées sur SumUp, ou 0 € si aucune.' };
  }
  const photoSourceRaw = formData.get('photoSource');
  const photoCapturedAtMsRaw = formData.get('photoCapturedAtMs');
  const photo = formData.get('photo');
  const parkingPhotoSourceRaw = formData.get('parkingPhotoSource');
  const parkingPhotoCapturedAtMsRaw = formData.get('parkingPhotoCapturedAtMs');
  const parkingPhoto = formData.get('parkingPhoto');
  const seauPhotoSourceRaw = formData.get('seauPhotoSource');
  const seauPhotoCapturedAtMsRaw = formData.get('seauPhotoCapturedAtMs');
  const seauPhoto = formData.get('seauPhoto');
  const reviews = nullableNumber(formData, 'avisGoogleCount');
  if (reviews !== null && (!Number.isSafeInteger(reviews) || reviews < 0 || reviews > 2147483647)) {
    return { ok: false, error: 'Nombre d’avis Google invalide.' };
  }
  const nettoyageFaitRaw = formData.get('nettoyageFait');
  const nettoyageRaison = nullableText(formData, 'nettoyageRaison');

  if (!Number.isFinite(siteId) || siteId <= 0) return { ok: false, error: 'Site invalide.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'Date invalide.' };
  if (!Number.isFinite(recetteTotale)) return { ok: false, error: 'Recette totale manquante.' };
  if (recetteTotale < 0) {
    return { ok: false, error: 'Recette totale invalide.' };
  }
  if (!(photo instanceof File) || photo.size === 0) {
    return { ok: false, error: 'Photo de télécollecte manquante.' };
  }
  if (!isPhotoSource(photoSourceRaw)) {
    return { ok: false, error: 'Source de la photo invalide.' };
  }
  if (nettoyageFaitRaw !== '0' && nettoyageFaitRaw !== '1') {
    return { ok: false, error: 'Indique si le nettoyage a été fait.' };
  }
  const nettoyageFait = nettoyageFaitRaw === '1';
  if (nettoyageFait) {
    if (!(seauPhoto instanceof File) || seauPhoto.size === 0) {
      return { ok: false, error: 'Photo du seau manquante.' };
    }
    if (!isPhotoSource(seauPhotoSourceRaw)) {
      return { ok: false, error: 'Source de la photo seau invalide.' };
    }
  } else if (!nettoyageRaison) {
    return { ok: false, error: 'Précise la raison du non-nettoyage.' };
  }

  const session = await requireEmployeeSession();
  if (!session.ok) {
    return { ok: false, error: session.error };
  }
  const { userId, supabase } = session;

  const fraisAmount = nullableNumber(formData, 'frais');
  if (fraisAmount != null && fraisAmount < 0) {
    return { ok: false, error: 'Montant des frais invalide.' };
  }
  if (fraisAmount != null && fraisAmount > 0 && !nullableText(formData, 'fraisRaison')) {
    return { ok: false, error: 'Indique le motif des frais.' };
  }

  const parkingRequired = await siteRequiresParkingPhoto(supabase, siteId);
  const parkingPhotoRaison = nullableText(formData, 'parkingPhotoRaison');
  const carteParkingRaw = formData.get('carteParking');
  const carteParking =
    carteParkingRaw === '1' ? true : carteParkingRaw === '0' ? false : null;
  if (parkingRequired) {
    if (carteParking == null) {
      return { ok: false, error: 'Indique si la carte parking est dans la caisse.' };
    }
    const hasParkingPhoto = parkingPhoto instanceof File && parkingPhoto.size > 0;
    if (carteParking && !hasParkingPhoto) {
      return { ok: false, error: 'Photo de la carte parking rangée manquante.' };
    }
    if (!carteParking && !parkingPhotoRaison) {
      return {
        ok: false,
        error: 'Carte parking absente : indique pourquoi dans la Remarque.',
      };
    }
    if (hasParkingPhoto && !isPhotoSource(parkingPhotoSourceRaw)) {
      return { ok: false, error: 'Source de la photo parking invalide.' };
    }
  }

  const confiserieRequired = await siteRequiresConfiserie(supabase, siteId);
  const confiserieAmount = nullableNumber(formData, 'confiserie');
  if (confiserieRequired && confiserieAmount == null) {
    return { ok: false, error: 'Montant confiserie manquant.' };
  }
  if (confiserieAmount != null && confiserieAmount < 0) {
    return { ok: false, error: 'Montant confiserie invalide.' };
  }

  const [{ data: siteRow }, { data: openingRow }, { data: siteInfosRow }, { data: dayHoursRow }, { data: dailyRow }] =
    await Promise.all([
      supabase.from('site').select('latitude, longitude').eq('id', siteId).maybeSingle(),
      supabase
        .from('opening_form')
        .select('client_lat, client_lng, avis_google_live')
        .eq('site_id', siteId)
        .eq('date', date)
        .maybeSingle(),
      supabase.from('site_infos').select('heures_semaine').eq('site_id', siteId).maybeSingle(),
      supabase.from('site_day_hours').select('ouvre, ferme').eq('site_id', siteId).eq('day', date).maybeSingle(),
      supabase.from('daily_info').select('carte_parking').eq('site_id', siteId).eq('date', date).maybeSingle(),
    ]);

  const deadline = getExpectedClosingDeadline(
    date,
    effectiveHeuresForDate(
      (siteInfosRow?.heures_semaine ?? null) as HeuresSemaine | null,
      date,
      dayHoursRow
        ? { ouvre: dayHoursRow.ouvre ?? null, ferme: dayHoursRow.ferme ?? null }
        : null,
    ),
  );
  const effectiveNow = (await getDevOverrideNow()) ?? new Date();
  const beforeDeadline = deadline !== null && effectiveNow < deadline;

  const clientLat = optionalCoord(formData, 'clientLat', -90, 90);
  const clientLng = optionalCoord(formData, 'clientLng', -180, 180);
  const clientAccuracyRaw = nullableNumber(formData, 'clientAccuracyM');
  const clientAccuracyM =
    clientLat != null &&
    clientLng != null &&
    clientAccuracyRaw != null &&
    clientAccuracyRaw >= 0
      ? clientAccuracyRaw
      : null;
  const clientGeoError =
    clientLat == null && clientLng == null ? optionalGeoError(formData) : null;
  const siteLat = optionalCoordFromDb(siteRow?.latitude, -90, 90);
  const siteLng = optionalCoordFromDb(siteRow?.longitude, -180, 180);
  const forceCheck = evaluateClosingForce({
    anchorLatitude: siteLat ?? optionalCoordFromDb(openingRow?.client_lat, -90, 90),
    anchorLongitude: siteLng ?? optionalCoordFromDb(openingRow?.client_lng, -180, 180),
    clientLatitude: clientLat,
    clientLongitude: clientLng,
    beforeDeadline,
    geoRequiredLatitude: optionalCoordFromDb(openingRow?.client_lat, -90, 90),
    geoRequiredLongitude: optionalCoordFromDb(openingRow?.client_lng, -180, 180),
  });

  const parkingLost = parkingRequired && dailyRow?.carte_parking === true && carteParking === false;
  const needsForce = forceCheck.needsForce || parkingLost;
  const forceReason = nullableText(formData, 'forceReason');
  if (needsForce) {
    if (!forceReason) {
      return {
        ok: false,
        error: 'Indique une raison pour forcer la fermeture.',
      };
    }
    if (forceReason.length > 500) {
      return { ok: false, error: 'Raison trop longue (500 caractères max).' };
    }
  }

  const photoCapturedAtIso =
    typeof photoCapturedAtMsRaw === 'string' && photoCapturedAtMsRaw.length > 0
      ? new Date(Number(photoCapturedAtMsRaw)).toISOString()
      : null;

  const parkingPhotoCapturedAtIso =
    typeof parkingPhotoCapturedAtMsRaw === 'string' && parkingPhotoCapturedAtMsRaw.length > 0
      ? new Date(Number(parkingPhotoCapturedAtMsRaw)).toISOString()
      : null;

  const seauPhotoCapturedAtIso =
    typeof seauPhotoCapturedAtMsRaw === 'string' && seauPhotoCapturedAtMsRaw.length > 0
      ? new Date(Number(seauPhotoCapturedAtMsRaw)).toISOString()
      : null;

  const photoUpload = await uploadClosingPhoto(
    supabase,
    photo,
    `${date}/site-${siteId}/user-${userId}`,
  );
  if (!photoUpload.ok) {
    return { ok: false, error: `Upload photo échoué : ${photoUpload.error}` };
  }
  const photoPath = photoUpload.path;

  let parkingPhotoPath: string | null = null;
  let parkingPhotoSource: PhotoSource | null = null;
  if (
    parkingRequired &&
    parkingPhoto instanceof File &&
    parkingPhoto.size > 0 &&
    isPhotoSource(parkingPhotoSourceRaw)
  ) {
    const parkingUpload = await uploadClosingPhoto(
      supabase,
      parkingPhoto,
      `${date}/site-${siteId}/user-${userId}/parking`,
    );
    if (!parkingUpload.ok) {
      return { ok: false, error: `Upload photo parking échoué : ${parkingUpload.error}` };
    }
    parkingPhotoPath = parkingUpload.path;
    parkingPhotoSource = parkingPhotoSourceRaw;
  }

  let seauPhotoPath: string | null = null;
  let seauPhotoSource: PhotoSource | null = null;
  if (nettoyageFait && seauPhoto instanceof File && isPhotoSource(seauPhotoSourceRaw)) {
    const seauUpload = await uploadClosingPhoto(
      supabase,
      seauPhoto,
      `${date}/site-${siteId}/user-${userId}/seau`,
    );
    if (!seauUpload.ok) {
      return { ok: false, error: `Upload photo seau échoué : ${seauUpload.error}` };
    }
    seauPhotoPath = seauUpload.path;
    seauPhotoSource = seauPhotoSourceRaw;
  }

  const [y, m, d] = date.split('-').map(Number);
  const { data: planningRow } = await supabase
    .from('planning')
    .select('user_id, double_id')
    .eq('site_id', siteId)
    .eq('year', y)
    .eq('month', m)
    .eq('day', d)
    .maybeSingle();
  const partnerUserId =
    planningRow?.user_id === userId
      ? (planningRow?.double_id ?? null)
      : planningRow?.double_id === userId
        ? (planningRow?.user_id ?? null)
        : null;

  const { data, error } = await supabase
    .from('closing_form')
    .upsert(
      {
        site_id: siteId,
        equipment_report: report,
        user_id: userId,
        partner_user_id: partnerUserId,
        date,
        recette_totale: recetteTotale,
        carte_bleue: nullableNumber(formData, 'carteBleue'),
        ...(SUMUP_ENABLED ? { esp_sumup: espSumup } : {}),
        nb_enfants: nullableNumber(formData, 'nbEnfants'),
        tickets_ouverture: nullableNumber(formData, 'ticketsOuverture'),
        tickets_fermeture: nullableNumber(formData, 'ticketsFermeture'),
        paye_jour: nullableNumber(formData, 'payeJour'),
        paye_manquante_recuperee: nullableNumber(formData, 'payeManquanteRecuperee'),
        paye_double: nullableNumber(formData, 'payeDouble'),
        frais: nullableNumber(formData, 'frais'),
        frais_raison: (() => {
          const frais = nullableNumber(formData, 'frais');
          if (frais == null || frais <= 0) return null;
          return nullableText(formData, 'fraisRaison');
        })(),
        point_caisse_13_14: nullableNumber(formData, 'pointCaisse13h'),
        point_caisse_20_2035: nullableNumber(formData, 'pointCaisse20h'),
        confiserie: confiserieAmount,
        observations: nullableText(formData, 'observations'),
        photo_url: photoPath,
        photo_source: photoSourceRaw,
        photo_captured_at: photoCapturedAtIso,
        ...(parkingRequired ? { carte_parking: carteParking } : {}),
        ...(parkingPhotoPath != null
          ? {
              photo_parking_url: parkingPhotoPath,
              photo_parking_source: parkingPhotoSource,
              photo_parking_captured_at: parkingPhotoCapturedAtIso,
              photo_parking_raison: null,
            }
          : parkingRequired
            ? {
                photo_parking_url: null,
                photo_parking_source: null,
                photo_parking_captured_at: null,
                photo_parking_raison: parkingPhotoRaison,
              }
            : {}),
        nettoyage_fait: nettoyageFait,
        nettoyage_raison: nettoyageFait ? null : nettoyageRaison,
        ...(seauPhotoPath != null
          ? {
              photo_seau_url: seauPhotoPath,
              photo_seau_source: seauPhotoSource,
              photo_seau_captured_at: seauPhotoCapturedAtIso,
            }
          : {
              photo_seau_url: null,
              photo_seau_source: null,
              photo_seau_captured_at: null,
            }),
        checklist: parseChecklist(formData),
        avis_google_count: reviews ?? openingRow?.avis_google_live ?? 0,
        force_reason: needsForce ? forceReason : null,
        force_early: Boolean(forceCheck.needsForce && forceCheck.early),
        force_distance_m: forceCheck.needsForce ? forceCheck.distanceM : null,
        force_geo_failed: Boolean(forceCheck.needsForce && forceCheck.geoFailed),
        force_parking_lost: Boolean(parkingLost),
        force_client_lat: forceCheck.needsForce && !forceCheck.geoFailed ? clientLat : null,
        force_client_lng: forceCheck.needsForce && !forceCheck.geoFailed ? clientLng : null,
        ...(clientLat != null && clientLng != null
          ? {
              client_lat: clientLat,
              client_lng: clientLng,
              client_accuracy_m: clientAccuracyM,
              client_geo_error: null,
            }
          : {
              client_geo_error: clientGeoError,
            }),
      },
      { onConflict: 'site_id,date' },
    )
    .select('id')
    .single();

  if (error) {
    return { ok: false, error: `Enregistrement closing_form a échoué : ${error.message}` };
  }

  if (needsForce && forceReason) {
    const { error: rpcError } = await supabase.rpc('report_forced_closing_to_bureau', {
      p_site_id: siteId,
      p_date: date,
      p_reason: forceReason,
      p_distance_m: forceCheck.distanceM,
      p_early: forceCheck.early,
      p_geo_failed: forceCheck.geoFailed,
      p_client_lat: forceCheck.geoFailed ? null : (clientLat ?? null),
      p_client_lng: forceCheck.geoFailed ? null : (clientLng ?? null),
      p_parking_lost: parkingLost,
    });
    if (rpcError) {
      return {
        ok: false,
        error: `Fermeture enregistrée, mais l'alerte bureau a échoué : ${rpcError.message}`,
      };
    }
  }

  if (parkingRequired && carteParking != null) {
    const { error: rpcError } = await supabase.rpc('report_closing_parking_card', {
      p_site_id: siteId,
      p_date: date,
      p_present: carteParking,
    });
    if (rpcError) {
      return {
        ok: false,
        error: `Fermeture enregistrée, mais l'alerte carte parking a échoué : ${rpcError.message}`,
      };
    }
  }

  if (!nettoyageFait) {
    const { error: rpcError } = await supabase.rpc('report_closing_nettoyage_skipped', {
      p_site_id: siteId,
      p_date: date,
      p_reason: nettoyageRaison,
    });
    if (rpcError) {
      return {
        ok: false,
        error: `Fermeture enregistrée, mais l'alerte nettoyage a échoué : ${rpcError.message}`,
      };
    }
  }

  // Vision seau / parking (fire-and-forget) si nettoyage ou site carte parking.
  {
    const edgeBase = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, '');
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (edgeBase && anon) {
      void fetch(`${edgeBase}/functions/v1/closing-vision`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${anon}`,
          apikey: anon,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ site_id: siteId, date }),
      }).catch(() => {});
    }
  }

  return { ok: true, id: data.id, photoPath };
}
