// Correspond à numeric(12,2). Une case vide est différente d'un zéro explicite.
export function parseEuroAmount(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const amount = raw.trim().replace(',', '.');
  if (!/^\d{1,10}(?:\.\d{0,2})?$/.test(amount)) return null;
  return Number(amount);
}
