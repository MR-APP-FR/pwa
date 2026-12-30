export type EquipmentAnswer = {
  recheck?: number;
  id: number;
  state: 'unreported' | 'ok' | 'unknown' | 'fault';
  codes: string[];
  note: string;
};
export type EquipmentFault = {
  code: string;
  scope: 'subject' | 'site' | 'both';
  label: string;
  label_en: string;
};
export type KnownFault = { equipment_id: number; code: string | null; description: string };
