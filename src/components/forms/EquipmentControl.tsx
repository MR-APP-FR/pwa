'use client';
import { useTranslation } from '../../hooks/useTranslation';
import { useThemeColors } from '../../hooks/useThemeColors';
import type { EquipmentAnswer } from '../../database/types/equipment.types';
import type { useEquipment } from '../../hooks/api/useEquipment';

const labels: Record<string, [string, string]> = {
  lift: ['Élévateur', 'Lift'],
  motion: ['Balancement', 'Rocking'],
  light: ['Lumière', 'Lights'],
  cover: ['Cabochon', 'Light cover'],
  wheel: ['Volant', 'Steering wheel'],
  handle: ['Guidon', 'Handlebar'],
  belt: ['Ceinture', 'Belt'],
  rotation: ['Rotation', 'Rotation'],
  speed: ['Vitesse', 'Speed'],
  timer: ['Minuterie', 'Timer'],
  music: ['Musique', 'Music'],
  pompon: ['Pompon', 'Tassel'],
  power: ['Électricité', 'Power'],
  other: ['Autre', 'Other'],
};
const subjectCodes = ['lift', 'motion', 'light', 'cover', 'wheel', 'handle', 'belt', 'other'];
const generalCodes = ['rotation', 'speed', 'timer', 'music', 'light', 'pompon', 'power', 'other'];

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
  const en = language === 'en';
  const name = (id: number) =>
    id === 0 ? tr('general') : (m.subjects.find((s) => s.id === id)?.name ?? '#' + id);
  const label = (code: string) =>
    labels[code]?.[en ? 1 : 0] ??
    m.catalog.find((f) => f.code === code)?.[en ? 'label_en' : 'label'] ??
    code;
  const summary = (v: EquipmentAnswer) =>
    v.state === 'ok'
      ? 'OK'
      : v.state === 'unknown'
        ? tr('unknown')
        : v.codes.map(label).join(' · ');
  if (locked === null) return <span>—</span>;
  if (!locked && m.failed)
    return (
      <button type="button" className="min-h-11 font-bold" onClick={m.retry}>
        {tr('retry')}
      </button>
    );
  if (!locked && !m.ready) return <p>{tr('loading')}</p>;
  if (locked) {
    const rows = locked.filter((v) => v.state !== 'unreported');
    return (
      <div className="space-y-2 text-sm">
        {rows.length
          ? rows.map((v) => (
              <p key={v.id}>
                <b>{name(v.id)}</b> · {summary(v)}
                {v.note && ' · ' + v.note}
              </p>
            ))
          : tr('none')}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {m.closing && (
        <>
          <p className="font-semibold">{tr('new')}</p>
          <div className="flex gap-2">
            {[false, true].map((value) => (
              <button
                type="button"
                key={String(value)}
                aria-pressed={m.yes === value}
                className="min-h-11 flex-1 rounded-xl border font-bold"
                style={{
                  background: m.yes === value ? c.PRIMARY : c.BG_PRIMARY,
                  color: m.yes === value ? c.TEXT_INVERSE : c.PRIMARY,
                  borderColor: c.BORDER,
                }}
                onClick={() => m.choose(value)}
              >
                {tr(value ? 'yes' : 'no')}
              </button>
            ))}
          </div>
        </>
      )}
      {(!m.closing || m.yes) && (
        <>
          <p className="text-sm" style={{ color: c.TEXT_SECONDARY }}>
            {en
              ? 'Select an item only if there is a problem.'
              : 'Coche uniquement les pannes constatées.'}
          </p>
          {m.ids.map((id) => {
            const a = m.answer(id),
              req = m.request(id),
              codes = a?.codes ?? [],
              disabled = m.subjects.find((s) => s.id === id)?.disabled_faults ?? [];
            const options = (id === 0 ? generalCodes : subjectCodes).filter(
              (code) => !disabled.includes(code) && m.catalog.some((f) => f.code === code),
            );
            const note = a?.note ?? '';
            function toggle(code: string) {
              const next = codes.includes(code)
                ? codes.filter((v) => v !== code)
                : [...codes, code];
              if (!next.length) m.remove(id);
              else
                m.put({
                  id,
                  state: 'fault',
                  codes: next,
                  note: req || next.includes('other') ? note : '',
                });
            }
            return (
              <details
                key={id}
                className="group rounded-xl border"
                style={{ borderColor: a ? c.PRIMARY : c.BORDER, background: c.BG_PRIMARY }}
              >
                <summary
                  className="min-h-11 cursor-pointer px-3 py-3 text-sm font-semibold"
                  style={{ color: c.PRIMARY }}
                >
                  {name(id).replace(/ avec élévateur$/i, '')}
                  {req && !a && (
                    <span
                      className="ml-2 inline-block rounded-md px-2 py-0.5 text-xs"
                      style={{ background: c.ACCENT_ORANGE_MUTED }}
                    >
                      {en ? 'Check requested' : 'À vérifier'}
                    </span>
                  )}
                  {req && <span className="mt-1 block text-xs font-normal">{req.prompt}</span>}
                  {a && (
                    <span
                      className="mt-1 block text-xs group-open:hidden"
                      style={{ color: m.valid(a) ? c.PRIMARY : c.DANGER_STRONG }}
                    >
                      {summary(a)}
                      {!m.valid(a) && ' · ' + tr('missing')}
                    </span>
                  )}
                </summary>
                <div className="px-3 pb-3">
                  {req && (
                    <div
                      className="mb-2 rounded-lg p-2 text-sm"
                      style={{ background: c.PRIMARY_MUTED }}
                    >
                      <div className="grid grid-cols-2 gap-2">
                        {(['ok', 'unknown'] as const).map((state) => (
                          <button
                            key={state}
                            className="min-h-11 rounded-lg border px-2 text-xs font-bold"
                            style={{
                              background: a?.state === state ? c.PRIMARY : c.BG_PRIMARY,
                              color: a?.state === state ? c.TEXT_INVERSE : c.PRIMARY,
                              borderColor: c.BORDER,
                            }}
                            type="button"
                            aria-pressed={a?.state === state}
                            onClick={() =>
                              a?.state === state
                                ? m.remove(id)
                                : m.put({ id, state, codes: [], note: '' })
                            }
                          >
                            {state === 'ok' ? '✓ OK' : en ? 'Not checked' : 'Non vérifié'}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-x-2">
                    {options.map((code) => (
                      <label
                        key={code}
                        className="flex min-h-11 items-center gap-2 border-t text-sm"
                        style={{ borderColor: c.BORDER }}
                      >
                        <input
                          type="checkbox"
                          className="size-5 shrink-0"
                          style={{ accentColor: c.PRIMARY }}
                          checked={codes.includes(code)}
                          onChange={() => toggle(code)}
                        />
                        <span className="min-w-0 break-words">{label(code)}</span>
                      </label>
                    ))}
                  </div>
                  {(codes.includes('other') ||
                    a?.state === 'unknown' ||
                    (req && a?.state === 'fault')) &&
                    a && (
                      <label className="block text-sm">
                        {tr('note')}
                        {codes.includes('other') ? ' *' : ''}
                        <textarea
                          className="mt-1 block w-full rounded-xl border p-2 text-base"
                          maxLength={500}
                          required={codes.includes('other')}
                          value={note}
                          onChange={(e) => m.put({ ...a, note: e.target.value })}
                        />
                      </label>
                    )}
                </div>
              </details>
            );
          })}
        </>
      )}
    </div>
  );
}
