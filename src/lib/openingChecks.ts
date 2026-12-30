import type { OpeningAffaires, OpeningPanneaux } from '../database/types/forms.types';

export const PANNEAUX_COLLES_KEYS = ['prix', 'consigne_securite', 'info'] as const;
export const PANNEAUX_VOLANTS_KEYS = ['reviens_5mn', 'en_panne', 'pause_dej'] as const;
export const AFFAIRES_KEYS = ['produits_entretien', 'fournitures', 'ustensiles', 'rouleaux_cb'] as const;

export type PanneauKey = (typeof PANNEAUX_COLLES_KEYS)[number] | (typeof PANNEAUX_VOLANTS_KEYS)[number];
export type AffaireKey = (typeof AFFAIRES_KEYS)[number];

export type PanneauxState = Record<PanneauKey, boolean | null>;
export type AffairesState = Record<
  AffaireKey,
  { present: boolean | null; reste: string }
>;

export function emptyPanneauxState(): PanneauxState {
  return {
    prix: null,
    consigne_securite: null,
    info: null,
    reviens_5mn: null,
    en_panne: null,
    pause_dej: null,
  };
}

export function emptyAffairesState(): AffairesState {
  return {
    produits_entretien: { present: null, reste: '' },
    ustensiles: { present: null, reste: '' },
    fournitures: { present: null, reste: '' },
    rouleaux_cb: { present: null, reste: '' },
  };
}

export function supplyKeys(monday: boolean): readonly AffaireKey[] {
  return monday ? AFFAIRES_KEYS : ['rouleaux_cb'];
}

export function validStock(value: string) {
  return /^\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value));
}

export function areOpeningChecksComplete(
  panneaux: PanneauxState,
  affaires: AffairesState,
  monday: boolean,
): boolean {
  for (const key of [...PANNEAUX_COLLES_KEYS, ...PANNEAUX_VOLANTS_KEYS]) {
    if (panneaux[key] === null) return false;
  }
  for (const key of supplyKeys(monday)) {
    const item = affaires[key];
    if (item.present === null) return false;
    if (item.present === false && !validStock(item.reste)) return false;
  }
  return true;
}

export function buildOpeningPayload(
  panneaux: PanneauxState,
  affaires: AffairesState,
  monday: boolean,
): { panneaux: OpeningPanneaux; affaires: OpeningAffaires } | null {
  if (!areOpeningChecksComplete(panneaux, affaires, monday)) return null;

  const panneauxOut = {} as OpeningPanneaux;
  for (const key of [...PANNEAUX_COLLES_KEYS, ...PANNEAUX_VOLANTS_KEYS]) {
    panneauxOut[key] = panneaux[key] === true;
  }

  const affairesOut = {} as OpeningAffaires;
  for (const key of supplyKeys(monday)) {
    const item = affaires[key];
    const present = item.present === true;
    const resteRaw = item.reste.trim();
    const reste = present ? null : Number(resteRaw);
    affairesOut[key] = {
      present,
      reste: present || !Number.isFinite(reste) ? null : reste,
    };
  }

  return { panneaux: panneauxOut, affaires: affairesOut };
}

export function isOpeningPayloadValid(panels: unknown, stock: unknown, monday: boolean): boolean {
  if (!panels || !stock || typeof panels !== 'object' || typeof stock !== 'object') return false;
  const keys = supplyKeys(monday);
  const signs = [...PANNEAUX_COLLES_KEYS, ...PANNEAUX_VOLANTS_KEYS];
  return Object.keys(panels).length === signs.length && Object.keys(stock).length === keys.length &&
    signs.every(key => typeof (panels as OpeningPanneaux)[key] === 'boolean') &&
    keys.every(key => {
      const item = (stock as OpeningAffaires)[key];
      return item?.present === true ? item.reste === null :
        item?.present === false && item.reste !== null && Number.isSafeInteger(item.reste) && item.reste >= 0;
    });
}
