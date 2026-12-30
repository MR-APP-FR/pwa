'use server';

import { requireEmployeeSession } from '../lib/auth/employee';

export async function adjustGoogleReviews(siteId: number, date: string, delta: number) {
  if (!Number.isSafeInteger(siteId) || siteId <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      (delta !== 1 && delta !== -1)) return null;
  const session = await requireEmployeeSession();
  if (!session.ok) return null;
  const { data, error } = await session.supabase.rpc('adjust_google_reviews', {
    p_site_id: siteId, p_date: date, p_delta: delta,
  });
  return error || typeof data !== 'number' ? null : data;
}
