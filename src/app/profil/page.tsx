'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import type { UserSitePreference } from '../../database/types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X, Search, MapPin, Check, LogOut, Phone, Lightbulb } from 'lucide-react';
import { useThemeColors } from '../../hooks/useThemeColors';
import { useTranslation } from '../../hooks/useTranslation';
import { useCurrentUser } from '../../hooks/api/useCurrentUser';
import { isPushAttentionNeeded, usePushStatus } from '../../hooks/usePushStatus';
import { useHasPayslips } from '../../hooks/useHasPayslips';
import { useSites } from '../../hooks/api/useSites';
import { createClient } from '../../lib/supabase/client';
import { isBrowserOffline } from '../../lib/offline';
import { isMaintenanceRole } from '../../lib/staff-role';
import { PageHeader } from '../../components/layout/PageHeader';
import { PrimaryButton } from '../../components/common/PrimaryButton';
import { AdminViewPanel } from '../../components/auth/AdminViewPanel';
import { DevToolsPanel } from '../../components/dev/DevToolsPanel';
import { PushSettingsRow } from '../../components/pwa/PushSettingsRow';
import { AppVersionLabel } from '../../components/pwa/AppVersionLabel';
import { clearAdminViewCookies } from '../../lib/auth/adminViewActions';
import { updatePreferredSites } from './actions';
import { ProfileMediaCard } from '../../components/profil/ProfileMediaCard';
import { PayslipsSection } from '../../components/profil/PayslipsSection';

function EditSitesModal({
  isOpen,
  onClose,
  colors,
  initialSelectedIds,
}: {
  isOpen: boolean;
  onClose: () => void;
  colors: Record<string, string>;
  initialSelectedIds: number[];
}) {
  const { t } = useTranslation();
  const { data: sitesData, isError: sitesError } = useSites();
  const allSites = useMemo(() => sitesData?.sites ?? [], [sitesData]);
  const groupes = sitesData?.groupes ?? [];
  const [selectedIds, setSelectedIds] = useState<number[]>(initialSelectedIds);

  useEffect(() => {
    if (allSites.length === 0) return;
    const activeIds = new Set(allSites.filter((site) => site.statut === 'actif').map((site) => site.id));
    setSelectedIds((prev) => prev.filter((id) => activeIds.has(id)));
  }, [allSites]);
  const [searchQuery, setSearchQuery] = useState('');
  const [isVisible, setIsVisible] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, startSaving] = useTransition();
  const backdropRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();

  // Hydrate une seule fois à l’ouverture — pas à chaque nouvelle ref de initialSelectedIds
  // (évite d’écraser les coches en cours si le parent re-render).
  useEffect(() => {
    if (isOpen) {
      setSelectedIds(initialSelectedIds);
      setSearchQuery('');
      setSaveError(null);
      requestAnimationFrame(() => setIsVisible(true));
    } else {
      setIsVisible(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-seed when opening
  }, [isOpen]);

  const handleClose = () => {
    setIsVisible(false);
    setTimeout(onClose, 200);
  };

  const handleSave = () => {
    if (!sitesData || sitesError || isSaving) return;
    if (isBrowserOffline()) {
      setSaveError(t('settings.profile.offline'));
      return;
    }
    setSaveError(null);
    startSaving(async () => {
      const result = await updatePreferredSites(selectedIds);
      if (!result.ok) {
        setSaveError(result.error);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['sitePreferences'] });
      handleClose();
    });
  };

  const toggleSite = (siteId: number) => {
    setSelectedIds((prev) =>
      prev.includes(siteId) ? prev.filter((id) => id !== siteId) : [...prev, siteId],
    );
  };

  const query = searchQuery.toLowerCase().trim();
  const filteredGroupes = groupes
    .map((groupe) => {
      const groupSites = allSites.filter((s) => {
        if (s.statut !== 'actif') return false;
        if (s.group_id !== groupe.id) return false;
        if (!query) return true;
        return (
          s.name.toLowerCase().includes(query) ||
          (s.ville && s.ville.toLowerCase().includes(query)) ||
          (s.cp_ville && s.cp_ville.toLowerCase().includes(query))
        );
      });
      return { groupe, sites: groupSites };
    })
    .filter((g) => g.sites.length > 0);

  const selectedCount = selectedIds.length;

  if (!isOpen) return null;

  return createPortal(
    <div
      ref={backdropRef}
      onClick={(e) => {
        if (e.target === backdropRef.current) handleClose();
      }}
      className="fixed inset-0 z-[9999] flex items-center justify-center px-4"
      style={{
        backgroundColor: isVisible ? 'rgba(0,0,0,0.5)' : 'rgba(0,0,0,0)',
        transition: 'background-color 0.2s ease',
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl overflow-hidden flex flex-col"
        style={{
          backgroundColor: colors.BG_PRIMARY,
          maxHeight: '80vh',
          boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
          transform: isVisible ? 'scale(1)' : 'scale(0.95)',
          opacity: isVisible ? 1 : 0,
          transition: 'transform 0.2s ease, opacity 0.2s ease',
        }}
      >
        <div className="flex justify-center pt-3">
          <div className="w-9 h-1 rounded-full" style={{ backgroundColor: colors.TEXT_SECONDARY + '30' }} />
        </div>
        <div className="flex items-start justify-between px-5 pt-4 pb-2">
          <div>
            <h2 className="text-xl font-bold" style={{ color: colors.TEXT_PRIMARY }}>
              {t('settings.profile.editPreferences')}
            </h2>
            <p className="text-xs mt-1" style={{ color: colors.TEXT_SECONDARY }}>
              {t('settings.profile.selectedSites')} · {selectedCount}
            </p>
          </div>
          <button
            onClick={handleClose}
            className="w-8 h-8 rounded-full flex items-center justify-center"
            style={{ backgroundColor: colors.TEXT_SECONDARY + '15' }}
          >
            <X size={16} color={colors.TEXT_SECONDARY} />
          </button>
        </div>
        <div className="px-5 py-2">
          <div
            className="flex items-center rounded-xl px-3 h-10 border"
            style={{
              backgroundColor: colors.TEXT_SECONDARY + '08',
              borderColor: colors.TEXT_SECONDARY + '15',
            }}
          >
            <Search size={16} color={colors.TEXT_SECONDARY} className="mr-2 flex-shrink-0" />
            <input
              type="text"
              placeholder={t('settings.profile.siteSearch')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="flex-1 bg-transparent text-sm outline-none"
              style={{ color: colors.TEXT_PRIMARY }}
            />
            {searchQuery && (
              <button onClick={() => setSearchQuery('')} className="ml-2">
                <X size={14} color={colors.TEXT_SECONDARY} />
              </button>
            )}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-5 pb-3" style={{ minHeight: 0 }}>
          {filteredGroupes.length === 0 ? (
            <div className="flex flex-col items-center py-10 gap-3">
              <MapPin size={36} color={colors.TEXT_SECONDARY + '40'} />
              <p className="text-sm" style={{ color: colors.TEXT_SECONDARY }}>{t(sitesError ? 'settings.profile.preferencesError' : 'settings.profile.noResults')}</p>
            </div>
          ) : (
            filteredGroupes.map(({ groupe, sites }, idx) => (
              <div key={groupe.id} className={idx > 0 ? 'mt-4' : 'mt-1'}>
                <div className="flex items-center gap-2 mb-1.5">
                  <div className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: colors.PRIMARY }} />
                  <span
                    className="text-[10px] font-semibold uppercase tracking-wider"
                    style={{ color: colors.TEXT_SECONDARY }}
                  >
                    {groupe.name}
                  </span>
                  <div className="flex-1 h-px" style={{ backgroundColor: colors.TEXT_SECONDARY + '12' }} />
                </div>
                {sites.map((site) => {
                  const isSelected = selectedIds.includes(site.id);
                  return (
                    <button
                      key={site.id}
                      disabled={isSaving}
                      aria-pressed={isSelected}
                      onClick={() => toggleSite(site.id)}
                      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg mb-1 text-left transition-colors duration-150"
                      style={{
                        backgroundColor: isSelected ? colors.SUCCESS_STRONG + '0D' : 'transparent',
                        border: `1px solid ${
                          isSelected ? colors.SUCCESS_STRONG + '40' : colors.TEXT_SECONDARY + '10'
                        }`,
                      }}
                    >
                      <div
                        className="w-5 h-5 rounded-md flex items-center justify-center flex-shrink-0 transition-colors duration-150"
                        style={{
                          backgroundColor: isSelected ? colors.SUCCESS_STRONG : 'transparent',
                          border: `1.5px solid ${
                            isSelected ? colors.SUCCESS_STRONG : colors.TEXT_SECONDARY + '35'
                          }`,
                        }}
                      >
                        {isSelected && <Check size={13} color="#fff" strokeWidth={3} />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate" style={{ color: colors.TEXT_PRIMARY }}>
                          {site.name}
                        </p>
                        {(site.ville || site.cp_ville) && (
                          <p className="text-[11px] truncate" style={{ color: colors.TEXT_SECONDARY }}>
                            {site.ville ?? site.cp_ville}
                          </p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
        {saveError && (
          <p className="px-5 pb-1 text-xs" style={{ color: colors.ACCENT_RED ?? '#EB5757' }}>
            {saveError}
          </p>
        )}
        <div
          className="flex gap-3 px-5 py-4 border-t"
          style={{ borderColor: colors.TEXT_SECONDARY + '12' }}
        >
          <button
            onClick={handleClose}
            disabled={isSaving}
            className="flex-1 py-2.5 rounded-xl text-sm font-medium border transition-colors duration-150"
            style={{ borderColor: colors.TEXT_SECONDARY + '20', color: colors.TEXT_SECONDARY }}
          >
            {t('settings.profile.cancelPreferences')}
          </button>
          <PrimaryButton
            onClick={handleSave}
            disabled={isSaving || !sitesData || sitesError}
            className="flex flex-[1.5] items-center justify-center gap-1.5 py-2.5 text-sm"
          >
            <Check size={16} />
            {t(isSaving ? 'settings.profile.savingPreferences' : 'settings.profile.savePreferences')}
          </PrimaryButton>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default function ProfilPage() {
  const { colors } = useThemeColors();
  const { t } = useTranslation();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: currentUserData, isLoading: isUserLoading } = useCurrentUser();
  const { status: pushStatus } = usePushStatus();
  const showPushOnTop = isPushAttentionNeeded(pushStatus);
  const isMaintenance = isMaintenanceRole(currentUserData?.user.role);
  const hasPayslips = useHasPayslips();
  const approvedSites = (currentUserData?.sites ?? []).filter((site) => site.statut === 'actif');
  const infoId = currentUserData?.userInfo?.id;
  const { data: sitesData, isError: siteLoadError } = useSites();
  const preferences = useQuery({
    queryKey: ['sitePreferences', infoId],
    enabled: infoId != null && !isMaintenance,
    queryFn: async () => {
      const { data, error } = await createClient()
        .from('user_site_preferences')
        .select('user_info_id, site_id')
        .eq('user_info_id', infoId!);
      if (error) throw error;
      return (data as UserSitePreference[]).map((row) => row.site_id);
    },
  });
  const preferredSites = (sitesData?.sites ?? []).filter(
    (site) => site.statut === 'actif' && preferences.data?.includes(site.id),
  );
  const [isEditSitesOpen, setIsEditSitesOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const recordUpload = (field: 'avatar_url' | 'cni_url', path: string) => {
    queryClient.setQueryData<typeof currentUserData>(['currentUser'], (data) =>
      data?.userInfo && data.userInfo.id === infoId
        ? { ...data, userInfo: { ...data.userInfo, [field]: path } }
        : data,
    );
    void queryClient.invalidateQueries({ queryKey: ['currentUser'] });
  };

  const fullname = useMemo(() => {
    if (currentUserData?.user?.fullname) return currentUserData.user.fullname;
    const first = currentUserData?.userInfo?.first_name ?? '';
    const last = currentUserData?.userInfo?.last_name ?? '';
    return `${first} ${last}`.trim() || currentUserData?.user?.login || '';
  }, [currentUserData]);

  const email = currentUserData?.user?.email ?? currentUserData?.userInfo?.email ?? '';
  const telephone = currentUserData?.userInfo?.telephone ?? '';
  const ville = currentUserData?.userInfo?.reste_tout_lhiver_sur ?? '';

  async function handleSignOut() {
    setSigningOut(true);
    await clearAdminViewCookies();
    const supabase = createClient();
    await supabase.auth.signOut();
    router.replace('/login');
    router.refresh();
  }

  return (
    <div className="flex-1 flex flex-col overflow-y-auto pb-10" style={{ backgroundColor: colors.BG_SECONDARY }}>
      <PageHeader accent="primary" title={t('screens.profil.title')} />

      {showPushOnTop ? <PushSettingsRow className="mt-3" /> : null}

      <p
        className="text-xs font-semibold uppercase tracking-wider px-5 pt-7 pb-2"
        style={{ color: colors.TEXT_SECONDARY }}
      >
        {t('settings.profile.title')}
      </p>
      <div
        className="mx-5 overflow-hidden rounded-2xl"
        style={{ backgroundColor: colors.SETTINGS_SECTION_BG, boxShadow: colors.CARD_SHADOW }}
      >
        <div className="px-5 py-4">
          <p className="text-lg font-semibold" style={{ color: colors.TEXT_PRIMARY }}>
            {isUserLoading ? '...' : fullname}
          </p>
          {email && <p className="text-sm" style={{ color: colors.TEXT_SECONDARY }}>{email}</p>}
          {ville && <p className="text-sm" style={{ color: colors.TEXT_SECONDARY }}>{ville}</p>}
        </div>
      </div>

      {!isMaintenance ? (
        <>
          <div
            className="mx-5 mt-3 overflow-hidden rounded-2xl"
            style={{ backgroundColor: colors.SETTINGS_SECTION_BG, boxShadow: colors.CARD_SHADOW }}
          >
            <div className="flex items-center gap-3 px-5 py-4">
              <div
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl"
                style={{ backgroundColor: colors.PRIMARY_MUTED }}
              >
                <Phone size={18} color={colors.PRIMARY} strokeWidth={2.25} />
              </div>
              <div className="min-w-0 flex-1">
                <p
                  className="text-xs font-semibold uppercase tracking-wider"
                  style={{ color: colors.TEXT_SECONDARY }}
                >
                  {t('settings.profile.phone')}
                </p>
                <p
                  className="text-base font-medium"
                  style={{ color: telephone ? colors.TEXT_PRIMARY : colors.TEXT_SECONDARY }}
                >
                  {telephone || t('settings.profile.phoneMissing')}
                </p>
              </div>
            </div>
          </div>

          <div className="mt-3">
            <ProfileMediaCard
              kind="avatar"
              path={currentUserData?.userInfo?.avatar_url ?? null}
              onUploaded={(path) => recordUpload('avatar_url', path)}
            />
          </div>

          <div className="mt-3">
            <ProfileMediaCard
              kind="cni"
              path={currentUserData?.userInfo?.cni_url ?? null}
              onUploaded={(path) => recordUpload('cni_url', path)}
            />
          </div>

          <PayslipsSection />

          <p className="px-5 pt-7 pb-2 text-sm uppercase" style={{ color: colors.TEXT_SECONDARY }}>
            {t('settings.profile.approvedSites')}
          </p>
          <div
            className="mx-5 overflow-hidden rounded-2xl"
            style={{ backgroundColor: colors.SETTINGS_SECTION_BG, boxShadow: colors.CARD_SHADOW }}
          >
            {approvedSites.length === 0 ? (
              <div className="px-4 py-3">
                <p className="text-sm" style={{ color: colors.TEXT_SECONDARY }}>
                  {t('settings.profile.noApprovedSites')}
                </p>
              </div>
            ) : (
              approvedSites.map((site) => (
                <div key={site.id} className="flex items-center px-5 py-3">
                  <div
                    className="w-2 h-2 rounded-full mr-3"
                    style={{ backgroundColor: colors.SUCCESS_STRONG }}
                  />
                  <div className="flex-1">
                    <p className="text-base font-medium" style={{ color: colors.TEXT_PRIMARY }}>
                      {site.site_name}
                    </p>
                    <p className="text-sm" style={{ color: colors.TEXT_SECONDARY }}>
                      {site.ville}
                      {site.ville ? ' • ' : ''}
                      {site.statut}
                    </p>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="flex items-center justify-between px-5 pt-7 pb-2">
            <p className="text-sm uppercase" style={{ color: colors.TEXT_SECONDARY }}>
              {t('settings.profile.preferredSitesTitle')}
            </p>
            <button
              disabled={!preferences.isSuccess || !sitesData}
              onClick={() => setIsEditSitesOpen(true)}
              className="text-sm font-medium disabled:opacity-40"
              style={{ color: colors.PRIMARY }}
            >
              {t('common.edit')}
            </button>
          </div>
          <div
            className="mx-5 rounded-2xl px-4 py-3"
            style={{ backgroundColor: colors.SETTINGS_SECTION_BG, boxShadow: colors.CARD_SHADOW }}
          >
            <p className="text-sm" style={{ color: colors.TEXT_PRIMARY }}>
              {preferences.isError || siteLoadError || (infoId == null && !isUserLoading)
                ? t('settings.profile.preferencesError')
                : !preferences.isSuccess || !sitesData
                  ? '…'
                  : preferredSites.map((site) => site.name).join(' · ') || t('settings.profile.noPreferredSites')}
            </p>
            <p className="mt-1 text-xs" style={{ color: colors.TEXT_SECONDARY }}>
              {t('settings.profile.preferencesHint')}
            </p>
          </div>
        </>
      ) : null}

      {showPushOnTop ? null : <PushSettingsRow />}

      {!isMaintenance && hasPayslips === true ? (
        <div className="mx-5 mt-6">
          <button
            type="button"
            onClick={() => router.push('/suggestions')}
            className="flex w-full items-center gap-3 rounded-2xl border px-4 py-3.5 text-left transition-opacity active:opacity-80"
            style={{
              borderColor: colors.BORDER,
              backgroundColor: colors.SETTINGS_SECTION_BG,
              boxShadow: colors.CARD_SHADOW,
            }}
          >
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl"
              style={{ backgroundColor: colors.ACCENT_ORANGE_MUTED }}
            >
              <Lightbulb size={18} color={colors.ACCENT_ORANGE} strokeWidth={2.25} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-base font-semibold" style={{ color: colors.TEXT_PRIMARY }}>
                {t('settings.profile.suggestionsButton')}
              </p>
              <p className="text-sm" style={{ color: colors.TEXT_SECONDARY }}>
                {t('settings.profile.suggestionsHint')}
              </p>
            </div>
          </button>
        </div>
      ) : null}

      <AdminViewPanel colors={colors} />
      <DevToolsPanel colors={colors} />

      <div className="mx-5 mt-8">
        <button
          type="button"
          onClick={() => void handleSignOut()}
          disabled={signingOut}
          className="flex w-full items-center justify-center gap-2 rounded-2xl border px-4 py-3 text-sm font-semibold transition-opacity active:opacity-80"
          style={{
            borderColor: colors.BORDER,
            backgroundColor: colors.SETTINGS_SECTION_BG,
            color: colors.DANGER_STRONG ?? '#EB5757',
            boxShadow: colors.CARD_SHADOW,
          }}
        >
          <LogOut size={16} />
          {signingOut ? t('auth.signingOut') : t('auth.signOut')}
        </button>
      </div>

      <AppVersionLabel className="mt-6 text-center text-xs tabular-nums" />

      <EditSitesModal
        isOpen={isEditSitesOpen}
        onClose={() => setIsEditSitesOpen(false)}
        colors={colors}
        initialSelectedIds={preferredSites.map((s) => s.id)}
      />
    </div>
  );
}
