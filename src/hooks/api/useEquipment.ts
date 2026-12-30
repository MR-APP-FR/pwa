import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSujets } from './useSujets';
import { createClient } from '../../lib/supabase/client';
import type {
  EquipmentAnswer,
  EquipmentFault,
  KnownFault,
} from '../../database/types/equipment.types';

export function useEquipment(site: number | undefined, day: string | null, closing = false) {
  const subjects = useSujets(site);
  const catalog = useQuery({
    queryKey: ['equipmentFaults'],
    queryFn: async () => {
      const { data, error } = await createClient()
        .from('equipment_fault')
        .select('*')
        .order('position');
      if (error || !data?.length) throw new Error('Catalogue indisponible');
      return data as EquipmentFault[];
    },
  });
  const known = useQuery({
    queryKey: ['openEquipment', site, day],
    enabled: !!site && !!day && !closing,
    queryFn: async () => {
      const { data, error } = await createClient().rpc('open_equipment_faults', {
        p_site_id: site,
        p_date: day,
      });
      if (error) throw error;
      return data as KnownFault[];
    },
  });
  const requests = useQuery({
    queryKey: ['pendingRechecks', site, day],
    enabled: !!site && !!day && !closing,
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () => {
      const { data, error } = await createClient().rpc('pending_rechecks', {
        p_site: site,
        p_day: day,
      });
      if (error) throw error;
      return data as { id: number; equipment_id: number; prompt: string }[];
    },
  });
  const request = (id: number) =>
    closing ? undefined : requests.data?.find((r) => r.equipment_id === id);
  const key = site + '/' + day;
  const [form, setForm] = useState<{
    key: string;
    answers: EquipmentAnswer[];
    current: number | null;
    yes: boolean | null;
  }>({ key, answers: [], current: null, yes: null });
  const empty = { key, answers: [] as EquipmentAnswer[], current: null, yes: null };
  const state = form.key === key ? form : empty;
  const { answers, current, yes } = state;
  const ids = [...(subjects.data ?? []).map((s) => s.id), 0].sort(
    (a, b) => Number(!!request(b)) - Number(!!request(a)),
  );
  const answer = (id: number) => answers.find((a) => a.id === id);
  const valid = (a: EquipmentAnswer) =>
    ids.includes(a.id) &&
    a.recheck === request(a.id)?.id &&
    (a.state !== 'unknown' || !!a.note.trim()) &&
    (a.state !== 'fault' ||
      (a.codes.length > 0 &&
        (!a.codes.includes('other') || !!a.note.trim()) &&
        !a.codes.some((c) =>
          subjects.data?.find((s) => s.id === a.id)?.disabled_faults.includes(c),
        )));
  const ready = !!subjects.data && !!catalog.data && (closing || !!requests.data);
  const complete =
    ready &&
    answers.every(valid) &&
    (closing ? yes !== null && yes === answers.length > 0 : ids.every((id) => answer(id)));
  function put(a: EquipmentAnswer, advance = false) {
    a = { ...a, recheck: request(a.id)?.id };
    const next = [...answers.filter((v) => v.id !== a.id), a];
    const missing = ids.find((id) => !next.some((v) => v.id === id && valid(v)));
    setForm({ ...state, answers: next, current: advance ? (missing ?? a.id) : a.id });
  }
  return {
    request,
    subjects: subjects.data ?? [],
    ids,
    catalog: catalog.data ?? [],
    known: known.data ?? [],
    closing,
    failed: subjects.isError || catalog.isError || (!closing && requests.isError && !requests.data),
    retry: () => {
      if (!closing) void requests.refetch();
      void subjects.refetch();
      void catalog.refetch();
    },
    ready,
    complete,
    answers,
    current: current !== null && ids.includes(current) ? current : ids[0],
    yes,
    pick: (id: number) => setForm({ ...state, current: id }),
    answer,
    put,
    valid,
    choose: (value: boolean) => setForm({ ...state, yes: value, answers: value ? answers : [] }),
    remove: (id: number) => setForm({ ...state, answers: answers.filter((a) => a.id !== id) }),
  };
}
