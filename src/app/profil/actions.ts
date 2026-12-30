'use server';

import { requireEmployeeSession } from '../../lib/auth/employee';

export type UpdatePreferredSitesResult = { ok: true } | { ok: false; error: string };

/** Les souhaits n'accordent aucun accès. La RPC résout l'employé de la session. */
export async function updatePreferredSites(siteIds: number[]): Promise<UpdatePreferredSitesResult> {
  if (!Array.isArray(siteIds) || siteIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    return { ok: false, error: 'Liste de sites invalide.' };
  }
  const session = await requireEmployeeSession();
  if (!session.ok) return { ok: false, error: session.error };

  const { error } = await session.supabase.rpc('set_my_site_preferences', {
    p_site_ids: [...new Set(siteIds)],
  });
  if (error) {
    return { ok: false, error: 'Impossible d’enregistrer tes souhaits. Vérifie les sites et réessaie.' };
  }
  return { ok: true };
}

const STAFF_DOCUMENTS_BUCKET = 'staff-documents';
const MAX_STAFF_MEDIA_BYTES = 4 * 1024 * 1024;
const AVATAR_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const CNI_MIME = new Set([...AVATAR_MIME, 'application/pdf']);

export type StaffMediaKind = 'avatar' | 'cni';

export type UploadStaffMediaResult =
  | { ok: true; path: string; signedUrl: string | null }
  | { ok: false; error: string };

function fileExtension(file: File): string {
  const fromName = file.name.split('.').pop()?.toLowerCase() ?? '';
  const cleaned = fromName.replace(/[^a-z0-9]/g, '');
  if (cleaned) return cleaned;
  if (file.type === 'application/pdf') return 'pdf';
  if (file.type === 'image/png') return 'png';
  if (file.type === 'image/webp') return 'webp';
  return 'jpg';
}

/**
 * Upload CNI ou photo de profil. `user_id` vient de la session, jamais du client.
 * Path `{userId}/{kind}-{ts}.{ext}` dans le bucket privé `staff-documents`.
 */
export async function uploadStaffMedia(formData: FormData): Promise<UploadStaffMediaResult> {
  const kindRaw = formData.get('kind');
  const file = formData.get('file');
  if (kindRaw !== 'avatar' && kindRaw !== 'cni') {
    return { ok: false, error: 'Type de document invalide.' };
  }
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, error: 'Fichier manquant.' };
  }
  if (file.size > MAX_STAFF_MEDIA_BYTES) {
    return { ok: false, error: 'Fichier trop lourd (max 4 Mo).' };
  }
  const allowed = kindRaw === 'avatar' ? AVATAR_MIME : CNI_MIME;
  if (file.type && !allowed.has(file.type)) {
    return {
      ok: false,
      error: kindRaw === 'avatar' ? 'Photo : JPEG, PNG ou WebP.' : 'CNI : photo ou PDF.',
    };
  }

  const session = await requireEmployeeSession();
  if (!session.ok) {
    return { ok: false, error: session.error };
  }
  const { userId, supabase } = session;

  const ext = fileExtension(file);
  const path = `${userId}/${kindRaw}-${Date.now()}.${ext}`;
  const upload = await supabase.storage.from(STAFF_DOCUMENTS_BUCKET).upload(path, file, {
    cacheControl: '3600',
    contentType: file.type || (ext === 'pdf' ? 'application/pdf' : 'image/jpeg'),
    upsert: true,
  });
  if (upload.error) {
    return { ok: false, error: `Upload échoué : ${upload.error.message}` };
  }

  const column = kindRaw === 'avatar' ? 'avatar_url' : 'cni_url';
  const { error } = await supabase.from('user_info').update({ [column]: path }).eq('user_id', userId);
  if (error) {
    return { ok: false, error: `Enregistrement échoué : ${error.message}` };
  }

  const { data: signed } = await supabase.storage
    .from(STAFF_DOCUMENTS_BUCKET)
    .createSignedUrl(path, 60 * 60);

  return { ok: true, path, signedUrl: signed?.signedUrl ?? null };
}

export async function getStaffMediaSignedUrl(path: string): Promise<string | null> {
  const trimmed = path.trim();
  if (!trimmed) return null;

  const session = await requireEmployeeSession();
  if (!session.ok) return null;
  if (!trimmed.startsWith(`${session.userId}/`)) return null;

  const { data, error } = await session.supabase.storage
    .from(STAFF_DOCUMENTS_BUCKET)
    .createSignedUrl(trimmed, 60 * 60);
  if (error) {
    console.error('getStaffMediaSignedUrl:', error);
    return null;
  }
  return data?.signedUrl ?? null;
}

const PAYSLIPS_BUCKET = 'payslips';

export type MyPayslipItem = {
  id: number;
  period: string;
  file_path: string;
};

export async function listMyPayslips(): Promise<MyPayslipItem[]> {
  const session = await requireEmployeeSession();
  if (!session.ok) return [];

  const { data, error } = await session.supabase
    .from('payslip')
    .select('id, period, file_path')
    .eq('user_id', session.userId)
    .order('period', { ascending: false });

  if (error) {
    console.error('listMyPayslips:', error);
    return [];
  }

  return (data ?? []).map((row) => ({
    id: row.id as number,
    period: String(row.period),
    file_path: String(row.file_path),
  }));
}

/** True si l’employé a au moins une fiche (home / profil, sans charger la liste). */
export async function hasMyPayslips(): Promise<boolean> {
  const session = await requireEmployeeSession();
  if (!session.ok) return false;

  const { data, error } = await session.supabase
    .from('payslip')
    .select('id')
    .eq('user_id', session.userId)
    .limit(1);

  if (error) {
    console.error('hasMyPayslips:', error);
    return false;
  }

  return (data?.length ?? 0) > 0;
}

export async function getPayslipSignedUrl(path: string): Promise<string | null> {
  const trimmed = path.trim();
  if (!trimmed) return null;

  const session = await requireEmployeeSession();
  if (!session.ok) return null;
  if (!trimmed.startsWith(`${session.userId}/`)) return null;

  const { data, error } = await session.supabase.storage
    .from(PAYSLIPS_BUCKET)
    .createSignedUrl(trimmed, 60 * 60);
  if (error) {
    console.error('getPayslipSignedUrl:', error);
    return null;
  }
  return data?.signedUrl ?? null;
}
