'use client';

import { useState } from 'react';
import { parseEuroAmount } from '../../lib/euroAmount';
import { useThemeColors } from '../../hooks/useThemeColors';
import { useTranslation } from '../../hooks/useTranslation';
import { RADIUS } from '../../constants/design';
import { FieldHelp } from './FieldHelp';

function parseNumber(value: string): number | null {
  const trimmed = value.replace(',', '.').trim();
  if (trimmed.length === 0) return null;
  const n = Number(trimmed);
  return Number.isNaN(n) ? null : n;
}

interface FormNumberInputProps {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  unit?: 'eur' | 'count';
  required?: boolean;
  error?: boolean;
  helpText?: string;
  placeholder?: string;
  inputMode?: 'decimal' | 'numeric';
  readOnly?: boolean;
  captureEuros?: boolean;
}

export function FormNumberInput({
  label,
  value,
  onChange,
  unit,
  required,
  error,
  helpText,
  placeholder,
  inputMode = 'decimal',
  readOnly = false,
  captureEuros = false,
}: FormNumberInputProps) {
  const { colors } = useThemeColors();
  const { t } = useTranslation();

  const borderColor = error ? colors.DANGER : colors.BORDER;
  // Garder le séparateur et les zéros pendant la saisie de centimes (12,05).
  const [draft, setDraft] = useState<string | null>(null);
  const displayValue = captureEuros && !readOnly && draft !== null
    ? draft
    : value === null ? '' : String(value);
  const resolvedPlaceholder =
    placeholder ??
    (unit === 'eur'
      ? t('forms.common.placeholderAmount')
      : t('forms.common.placeholderCount'));
  const fieldBg = readOnly ? colors.BG_PRIMARY : colors.BG_SECONDARY;

  return (
    <div className="space-y-1.5">
      <div className="flex items-start gap-1.5">
        <label className="text-sm font-semibold leading-snug" style={{ color: colors.TEXT_PRIMARY }}>
          {label}
          {required && !readOnly && (
            <span className="ml-0.5" style={{ color: colors.DANGER }} aria-hidden>
              *
            </span>
          )}
        </label>
        {helpText && !readOnly && <FieldHelp text={helpText} />}
      </div>
      <div className="relative flex items-stretch">
        {unit === 'eur' && (
          <span
            className="flex min-h-[48px] shrink-0 items-center rounded-l-xl border border-r-0 px-3 text-sm font-semibold"
            style={{
              color: colors.TEXT_SECONDARY,
              borderColor,
              backgroundColor: fieldBg,
              borderTopLeftRadius: RADIUS.sm,
              borderBottomLeftRadius: RADIUS.sm,
            }}
          >
            €
          </span>
        )}
        <input
          type="text"
          inputMode={inputMode}
          value={displayValue}
          placeholder={readOnly ? undefined : resolvedPlaceholder}
          onChange={(e) => {
            if (readOnly) return;
            const raw = e.target.value;
            if (captureEuros) {
              setDraft(raw);
              onChange(parseEuroAmount(raw));
            } else {
              onChange(parseNumber(raw));
            }
          }}
          readOnly={readOnly}
          aria-required={required && !readOnly}
          aria-invalid={error || (captureEuros && !!draft && value === null)}
          aria-label={label}
          aria-readonly={readOnly}
          className={`min-h-[48px] w-full border px-3 py-3 text-base ${unit === 'eur' ? 'rounded-r-xl rounded-l-none' : 'rounded-xl'}${readOnly ? ' cursor-default' : ''}`}
          style={{
            color: colors.TEXT_PRIMARY,
            borderColor,
            backgroundColor: fieldBg,
            borderRadius: unit === 'eur' ? undefined : RADIUS.sm,
            opacity: readOnly ? 0.92 : 1,
          }}
        />
      </div>
    </div>
  );
}
