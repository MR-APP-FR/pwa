'use client';
import { useTranslation } from '../../hooks/useTranslation';
import { useThemeColors } from '../../hooks/useThemeColors';
import type { EquipmentAnswer } from '../../database/types/equipment.types';
import type { useEquipment } from '../../hooks/api/useEquipment';

export function EquipmentControl({
  model: m,
  locked,
}: {
  model: ReturnType<typeof useEquipment>;
  locked?: EquipmentAnswer[] | null;
}) {
  const { t, language } = useTranslation();
  const { colors: c } = useThemeColors();
  const tr = (key: string) => t('equipment.' + key);
  const id = m.current;
  const request = m.request(id);
  const a = m.answer(id)?.recheck === request?.id ? m.answer(id) : undefined;
  const title = language === 'en' ? 'Verification requested' : 'Vérification demandée';
  const name = (key: number) => m.subjects.find((s) => s.id === key)?.name ?? tr('general');
  const options = m.catalog.filter(
    (f) =>
      f.code !== 'inspect' &&
      f.scope !== (id === 0 ? 'subject' : 'site') &&
      !m.subjects.find((s) => s.id === id)?.disabled_faults.includes(f.code),
  );
  const label = (code: string) => {
    const f = m.catalog.find((v) => v.code === code);
    return (language === 'en' ? f?.label_en : f?.label) ?? code;
  };
  const known = m.known.filter((k) => k.equipment_id === id);
  const same = known.flatMap((k) =>
    k.code && k.code !== 'other' && options.some((f) => f.code === k.code) ? [k.code] : [],
  );
  const count = m.answers.filter(m.valid).length;
  const button = (text: string, selected: boolean, action: () => void) => (
    <button
      type="button"
      className="min-h-11 flex-1 rounded-xl border px-3 text-sm font-bold"
      aria-pressed={selected}
      style={{
        backgroundColor: selected ? c.PRIMARY : c.BG_PRIMARY,
        color: selected ? c.TEXT_INVERSE : c.PRIMARY,
        borderColor: selected ? c.PRIMARY : c.BORDER,
      }}
      onClick={action}
    >
      {text}
    </button>
  );
  if (locked === null) return <span>—</span>;
  if (m.failed) return button(tr('retry'), false, m.retry);
  if (!m.ready) return <p>{tr('loading')}</p>;
  if (locked)
    return (
      <div className="space-y-2 text-sm">
        {locked.length === 0
          ? tr('none')
          : locked.map((v) => (
              <p key={v.id}>
                <b>{v.id !== 0 && !m.ids.includes(v.id) ? '#' + v.id : name(v.id)}</b> ·{' '}
                {v.state === 'ok'
                  ? 'OK'
                  : v.state === 'unknown'
                    ? tr('unknown')
                    : v.codes.map(label).join(', ')}
                {v.note && ' · ' + v.note}
              </p>
            ))}
      </div>
    );
  return (
    <div className="space-y-3">
      {m.closing && (
        <>
          <p className="font-semibold">{tr('new')}</p>
          <div className="flex gap-2">
            {button(tr('no'), m.yes === false, () => m.choose(false))}
            {button(tr('yes'), m.yes === true, () => m.choose(true))}
          </div>
        </>
      )}
      {(!m.closing || m.yes) && (
        <>
          {!m.closing && (
            <>
              <div className="flex justify-between font-semibold">
                <span>{tr('verify')}</span>
                <span>
                  {count} / {m.ids.length}
                </span>
              </div>
              <div
                className="h-1.5 overflow-hidden rounded-full"
                style={{ background: c.BG_TERTIARY }}
              >
                <div
                  className="h-full"
                  style={{ width: (100 * count) / m.ids.length + '%', background: c.SUCCESS }}
                />
              </div>
            </>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            {m.ids.map((key, index) => {
              const v = m.answer(key);
              return (
                <button
                  type="button"
                  key={key}
                  aria-pressed={id === key}
                  onClick={() => m.pick(key)}
                  className="flex min-h-11 items-center gap-1.5 rounded-xl border p-2 text-left text-xs font-semibold"
                  style={{
                    borderColor: id === key ? c.PRIMARY : c.BORDER,
                    background: id === key ? c.PRIMARY_MUTED : c.BG_PRIMARY,
                  }}
                >
                  <span
                    style={{
                      color:
                        v?.state === 'ok'
                          ? c.SUCCESS_STRONG
                          : v
                            ? c.DANGER_STRONG
                            : c.TEXT_SECONDARY,
                    }}
                  >
                    {v
                      ? !m.valid(v)
                        ? '…'
                        : v.state === 'ok'
                          ? '✓'
                          : v.state === 'unknown'
                            ? '?'
                            : '⚠'
                      : key === 0
                        ? '•'
                        : index + 1}
                  </span>
                  <span className="min-w-0 break-words">
                    {name(key)}
                    {m.request(key) && (
                      <span className="block text-xs" style={{ color: c.PRIMARY }}>
                        {title}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="space-y-2 rounded-2xl border p-3" style={{ borderColor: c.BORDER }}>
            <p className="font-bold" style={{ color: c.PRIMARY }}>
              {name(id)}
            </p>
            {request && (
              <div className="rounded-xl p-3 text-sm" style={{ background: c.PRIMARY_MUTED }}>
                <strong>{title}</strong>
                <p className="break-words">{request.prompt}</p>
                <p className="mt-1">
                  {language === 'en'
                    ? 'If you cannot check, explain why. OK does not close a ticket.'
                    : 'Si vous ne pouvez pas vérifier, indiquez pourquoi. Un OK ne clôture pas la panne.'}
                </p>
              </div>
            )}
            {known.map((k, i) => (
              <p
                key={i}
                className="rounded-lg p-2 text-sm"
                style={{ background: c.ACCENT_ORANGE_MUTED }}
              >
                {tr('reported')} · {k.code && k.code !== 'other' ? label(k.code) : k.description}
              </p>
            ))}
            <div className="flex gap-2">
              {!m.closing &&
                button(
                  request ? (language === 'en' ? '✓ Working' : '✓ Tout fonctionne') : '✓ OK',
                  a?.state === 'ok',
                  () => m.put({ id, state: 'ok', codes: [], note: '' }, true),
                )}
              {button(tr('fault'), a?.state === 'fault', () => {
                if (a?.state !== 'fault') m.put({ id, state: 'fault', codes: [], note: '' });
              })}
              {m.closing && a && button(tr('remove'), false, () => m.remove(id))}
            </div>
            {!m.closing &&
              !a &&
              !request &&
              same.length > 0 &&
              same.length === known.length &&
              button(tr('same'), false, () =>
                m.put({ id, state: 'fault', codes: [...new Set(same)], note: '' }, true),
              )}
            {a?.state === 'fault' && (
              <>
                <p className="text-sm">{tr('choose')}</p>
                {options.map((f) => (
                  <label
                    key={f.code}
                    className="flex min-h-11 items-center gap-3 border-b text-sm"
                    style={{ borderColor: c.BORDER }}
                  >
                    <input
                      className="size-5 shrink-0"
                      type="checkbox"
                      checked={a.codes.includes(f.code)}
                      onChange={(e) =>
                        m.put({
                          ...a,
                          codes: e.target.checked
                            ? [...a.codes, f.code]
                            : a.codes.filter((v) => v !== f.code),
                        })
                      }
                    />
                    {label(f.code)}
                  </label>
                ))}
              </>
            )}
            {!m.closing &&
              button(tr('unknown'), a?.state === 'unknown', () =>
                m.put({ id, state: 'unknown', codes: [], note: '' }),
              )}
            {a && a.state !== 'ok' && (
              <>
                <label className="block text-sm">
                  {tr('note')}
                  {a.state === 'unknown' || a.codes.includes('other') ? ' *' : ''}
                  <textarea
                    maxLength={500}
                    className="mt-1 block w-full rounded-xl border p-2 text-base"
                    value={a.note}
                    onChange={(e) => m.put({ ...a, note: e.target.value })}
                  />
                </label>
                {m.valid(a) &&
                  !m.closing &&
                  !m.complete &&
                  button(tr('next'), true, () => m.put(a, true))}
              </>
            )}
          </div>
          {m.answers
            .filter((v) => v.state !== 'ok')
            .map((v) => (
              <button
                type="button"
                key={v.id}
                className="block min-h-11 w-full rounded-xl p-2 text-left text-sm"
                style={{ background: c.ACCENT_ORANGE_MUTED }}
                onClick={() => m.pick(v.id)}
              >
                <b>{name(v.id)}</b> ·{' '}
                {v.state === 'unknown' ? tr('unknown') : v.codes.map(label).join(', ')}{' '}
                {!m.valid(v) && tr('missing')}
              </button>
            ))}
        </>
      )}
    </div>
  );
}
