import test from 'node:test';
import assert from 'node:assert/strict';
import { dateIsoToJourSemaineKey } from '../src/lib/parisTime.ts';
import { CHRONO_WEEKDAY_KEY } from '../src/app/opening/chrono.ts';
import {
  emptyPanneauxState, emptyAffairesState, buildOpeningPayload, isOpeningPayloadValid,
} from '../src/lib/openingChecks.ts';

test('La campagne du lundi reste limitée au lundi même au changement d’année', () => {
  const dates = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31',
    '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'];
  assert.deepEqual(dates.filter(day => dateIsoToJourSemaineKey(day) === CHRONO_WEEKDAY_KEY),
    ['2026-12-28', '2027-01-04']);
});

test('Le lundi, les panneaux et tous les stocks sont obligatoires, zéro est valide', () => {
  const signs = emptyPanneauxState();
  const stock = emptyAffairesState();
  for (const key of Object.keys(signs)) signs[key] = true;
  signs.prix = false;
  stock.fournitures.present = stock.produits_entretien.present = true;
  stock.ustensiles.present = true;
  assert.equal(buildOpeningPayload(signs, stock), null);
  stock.rouleaux_cb = { present: false, reste: '0' };
  const result = buildOpeningPayload(signs, stock);
  assert.equal(result.affaires.rouleaux_cb.reste, 0);
  assert.equal(result.panneaux.prix, false);
  assert.ok(isOpeningPayloadValid(result.panneaux, result.affaires));
  assert.equal(isOpeningPayloadValid({}, result.affaires), false);
  assert.equal(isOpeningPayloadValid(result.panneaux, { rouleaux_cb: result.affaires.rouleaux_cb }), false);
  for (const reste of ['', ' ', '-1', '0.5', 'abc']) {
    stock.rouleaux_cb.reste = reste;
    assert.equal(buildOpeningPayload(signs, stock), null);
  }
  stock.rouleaux_cb.present = true;
  signs.info = null;
  assert.equal(buildOpeningPayload(signs, stock), null);
});
