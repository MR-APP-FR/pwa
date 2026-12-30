'use client';

import { useThemeColors } from '../../hooks/useThemeColors';
import { useTranslation } from '../../hooks/useTranslation';
import { YesNoToggle } from '../common/YesNoToggle';
import { RADIUS } from '../../constants/design';
import {
  PANNEAUX_COLLES_KEYS, PANNEAUX_VOLANTS_KEYS, supplyKeys,
  type AffaireKey, type PanneauKey, type PanneauxState, type AffairesState,
} from '../../lib/openingChecks';

interface OpeningChecksProps {
  monday: boolean;
  mode?: 'all' | 'panneaux' | 'affaires';
  panneaux: PanneauxState;
  onPanneauChange: (key: PanneauKey, value: boolean) => void;
  affaires: AffairesState;
  onAffairePresentChange: (key: AffaireKey, value: boolean) => void;
  onAffaireResteChange: (key: AffaireKey, value: string) => void;
  fieldError?: string | null;
  disabled?: boolean;
}

function panneauLabelKey(key: PanneauKey): string {
  return `forms.opening.panneaux.items.${key}`;
}

function affaireLabelKey(key: AffaireKey): string {
  return `forms.opening.affaires.items.${key}`;
}

function PanneauItem({
  label,
  value,
  onChange,
  yesLabel,
  noLabel,
  error,
  disabled,
}: {
  label: string;
  value: boolean | null;
  onChange: (v: boolean) => void;
  yesLabel: string;
  noLabel: string;
  error?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useThemeColors();
  return (
    <div className="space-y-2">
      <label className="text-sm font-medium leading-snug" style={{ color: colors.TEXT_PRIMARY }}>
        {label}
        {!disabled && (
          <span className="ml-0.5" style={{ color: colors.DANGER }} aria-hidden>
            *
          </span>
        )}
      </label>
      <YesNoToggle
        value={value}
        onChange={onChange}
        yesLabel={yesLabel}
        noLabel={noLabel}
        error={error}
        disabled={disabled}
      />
    </div>
  );
}

function PanneauSubgroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const { colors } = useThemeColors();
  return (
    <div
      className="overflow-hidden rounded-xl border"
      style={{
        borderColor: colors.BORDER,
        backgroundColor: colors.BG_SECONDARY,
        borderRadius: RADIUS.md,
      }}
    >
      <div
        className="border-b px-3.5 py-2.5"
        style={{ borderColor: colors.BORDER, backgroundColor: colors.BG_TERTIARY }}
      >
        <p
          className="text-[11px] font-semibold uppercase tracking-wide"
          style={{ color: colors.PRIMARY, fontFamily: 'var(--font-display)' }}
        >
          {title}
        </p>
      </div>
      <div className="space-y-3 px-3.5 py-3.5">{children}</div>
    </div>
  );
}

export function OpeningChecks({
  monday,
  mode = 'all',
  panneaux,
  onPanneauChange,
  affaires,
  onAffairePresentChange,
  onAffaireResteChange,
  fieldError,
  disabled = false,
}: OpeningChecksProps) {
  const { colors } = useThemeColors();
  const { t } = useTranslation();
  const yesLabel = t('forms.opening.fondDeCaisseYes');
  const noLabel = t('forms.opening.fondDeCaisseNo');
  const showPanneaux = mode === 'all' || mode === 'panneaux';
  const showAffaires = mode === 'all' || mode === 'affaires';

  return (
    <div className="space-y-4">
      {showPanneaux && (
        <>
          <PanneauSubgroup title={t('forms.opening.panneaux.colles')}>
            {PANNEAUX_COLLES_KEYS.map((key) => (
              <PanneauItem
                key={key}
                label={t(panneauLabelKey(key))}
                value={panneaux[key]}
                onChange={(v) => onPanneauChange(key, v)}
                yesLabel={yesLabel}
                noLabel={noLabel}
                error={fieldError === `panneau_${key}`}
                disabled={disabled}
              />
            ))}
          </PanneauSubgroup>

          <PanneauSubgroup title={t('forms.opening.panneaux.volants')}>
            {PANNEAUX_VOLANTS_KEYS.map((key) => (
              <PanneauItem
                key={key}
                label={t(panneauLabelKey(key))}
                value={panneaux[key]}
                onChange={(v) => onPanneauChange(key, v)}
                yesLabel={yesLabel}
                noLabel={noLabel}
                error={fieldError === `panneau_${key}`}
                disabled={disabled}
              />
            ))}
          </PanneauSubgroup>
        </>
      )}

      {showAffaires && (
        <div className="space-y-3">
          {mode === 'all' && (
            <p
              className="text-[11px] font-semibold uppercase tracking-wide"
              style={{ color: colors.TEXT_SECONDARY, fontFamily: 'var(--font-display)' }}
            >
              {t('forms.opening.affaires.title')}
            </p>
          )}
          <p className="text-sm" style={{ color: colors.TEXT_SECONDARY }}>
            {t('forms.opening.affaires.intro')}
          </p>
          {supplyKeys(monday).map((key) => {
            const item = affaires[key];
            if (disabled && item.present === null) return null;
            return (
              <div key={key} className="space-y-2">
                <label className="text-sm font-medium leading-snug" style={{ color: colors.TEXT_PRIMARY }}>
                  {t(affaireLabelKey(key))}
                  {!disabled && (
                    <span className="ml-0.5" style={{ color: colors.DANGER }} aria-hidden>
                      *
                    </span>
                  )}
                </label>
                <YesNoToggle
                  value={item.present}
                  onChange={(v) => onAffairePresentChange(key, v)}
                  yesLabel={yesLabel}
                  noLabel={noLabel}
                  error={fieldError === `affaire_${key}`}
                  disabled={disabled}
                />
                {item.present === false && (
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    value={item.reste}
                    readOnly={disabled}
                    onChange={(e) => onAffaireResteChange(key, e.target.value)}
                    placeholder={disabled ? undefined : t('forms.opening.affaires.restePlaceholder')}
                    className="w-full rounded-xl border px-3 py-2.5 text-sm"
                    style={{
                      color: colors.TEXT_PRIMARY,
                      borderColor:
                        fieldError === `affaire_reste_${key}` ? colors.DANGER : colors.BORDER,
                      backgroundColor: disabled ? colors.BG_PRIMARY : colors.BG_SECONDARY,
                      borderRadius: RADIUS.sm,
                      opacity: disabled ? 0.92 : 1,
                    }}
                    aria-invalid={fieldError === `affaire_reste_${key}`}
                    aria-readonly={disabled || undefined}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
