export interface OpeningFormData {
  missionId: number;
  feuilleDuJour: number | null;
  ticketsOuverture: number | null;
  fondDeCaisse100: boolean | null;
  observations: string;
}

export interface ClosingFormData {
  missionId: number;
  recetteTotale: number | null;
  carteBleue: number | null;
  espSumup: number | null;
  nombreEnfants: number | null;
  ticketsOuverture: number | null;
  ticketsFermeture: number | null;
  payeDuJour: number | null;
  payeManquanteRecuperee: number | null;
  payeDuDouble: number | null;
  frais: number | null;
  fraisRaison: string;
  pointCaisse13h: number | null;
  pointCaisse20h: number | null;
  avisGoogleCount: number | null;
  /** CA confiserie (sites `stand_confiserie`). */
  confiserie: number | null;
  observations: string;
  telecollectePhotoUri: string | null;
  /** Provenance de la photo (cf. closing_form.photo_source). */
  telecollectePhotoSource: 'camera_live' | 'phototheque' | null;
  /** ms depuis epoch — alimente closing_form.photo_captured_at. */
  telecollectePhotoCapturedAtMs: number | null;
}
