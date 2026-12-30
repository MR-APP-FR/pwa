'use client';

import { Minus, Plus } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { adjustGoogleReviews } from '../../app/review-actions';
import { useMissionForms } from '../../hooks/api/useMissionForms';
import { useThemeColors } from '../../hooks/useThemeColors';
import { useTranslation } from '../../hooks/useTranslation';
import { RADIUS } from '../../constants/design';

export function GoogleReviewCounter({ siteId, date }: { siteId: number; date: string }) {
  const { colors } = useThemeColors();
  const { t } = useTranslation();
  const client = useQueryClient();
  const { data } = useMissionForms(siteId, date);
  const edit = useMutation({
    retry: false,
    mutationFn: async (delta: number) => {
      const count = await adjustGoogleReviews(siteId, date, delta);
      if (count === null) throw new Error('Review update failed');
      return count;
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['missionForms'] }),
  });
  if (!data?.hasOpening || data.hasClosing) return null;

  return (
    <section className="px-3 py-2" style={{
      backgroundColor: colors.SETTINGS_SECTION_BG, color: colors.TEXT_PRIMARY,
      borderRadius: RADIUS.md, boxShadow: colors.CARD_SHADOW, border: `1px solid ${colors.BORDER}`,
    }}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{t('forms.closing.sectionAvisGoogle')}</span>
        <div className="grid shrink-0 grid-cols-[44px_minmax(42px,auto)_44px] items-center">
          {([-1, 0, 1] as const).map(delta => {
            if (!delta) return (
              <output className="text-center font-semibold tabular-nums" key={0}>
                {data.reviews}
              </output>
            );
            const Icon = delta === 1 ? Plus : Minus;
            return (
              <button type="button" key={delta}
                aria-label={t(delta === 1 ? 'screens.home.addReview' : 'screens.home.removeReview')}
                disabled={edit.isPending || (delta < 0 && data.reviews === 0)}
                onClick={() => edit.mutate(delta)}
                className="flex h-11 w-11 items-center justify-center disabled:opacity-40"
                style={{ backgroundColor: colors.BG_PRIMARY, color: colors.PRIMARY, borderRadius: RADIUS.sm }}>
                <Icon size={20} aria-hidden />
              </button>
            );
          })}
        </div>
      </div>
      {edit.isError && <p role="alert" className="text-sm" style={{ color: colors.DANGER }}>
        {t('screens.home.reviewError')}
      </p>}
    </section>
  );
}
