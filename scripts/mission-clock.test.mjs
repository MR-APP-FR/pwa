import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchTime } from '../src/lib/watchTime.ts';
import { getExpectedClosingDeadline, toParisLocalDate, toIsoDateString } from '../src/lib/parisTime.ts';

function setup(t, at) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse(at) });
  const win = new EventTarget();
  const doc = new EventTarget();
  globalThis.window = win;
  globalThis.document = doc;
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
}

test('Confluence peut fermer à 20 h 05 précises sans nouvelle saisie', t => {
  setup(t, '2026-12-29T20:04:40+01:00');
  const end = getExpectedClosingDeadline('2026-12-29', { 2: { ferme: '20:05:00' } });
  let early;
  const stop = watchTime(end.getTime(), () => { early = Date.now() < end.getTime(); });
  t.mock.timers.tick(19999);
  assert.equal(early, true);
  t.mock.timers.tick(1);
  assert.equal(early, false);
  stop();
});

for (const days of [1, 2, 3]) {
  test('Reprise après ' + days + ' jour(s) sur une autre mission', t => {
    setup(t, '2026-12-' + (30-days) + 'T20:04:00+01:00');
    let day;
    const stop = watchTime(Date.now() + 4*3600000, () => {
      day = toIsoDateString(toParisLocalDate(new Date()));
    });
    assert.equal(day, '2026-12-' + (30-days));
    t.mock.timers.setTime(Date.parse('2026-12-30T09:00:00+01:00'));
    window.dispatchEvent(new Event('pageshow'));
    assert.equal(day, '2026-12-30');
    stop();
    t.mock.timers.tick(86400000);
    window.dispatchEvent(new Event('focus'));
    assert.equal(day, '2026-12-30');
  });
}
