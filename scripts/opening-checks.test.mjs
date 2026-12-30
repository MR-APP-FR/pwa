import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyPanneauxState, emptyAffairesState, buildOpeningPayload, supplyKeys, isOpeningPayloadValid,
} from '../src/lib/openingChecks.ts';

for (const monday of [true, false]) {
  test(monday ? 'Monday also requires supplies, cleaning products and utensils' : 'Daily checks do not submit Monday-only stock', () => {
    const signs = emptyPanneauxState();
    const stock = emptyAffairesState();
    for (const key of Object.keys(signs)) signs[key] = true;
    signs.prix = false;
    stock.rouleaux_cb = { present: false, reste: '0' };
    if (monday) {
      stock.fournitures.present = stock.produits_entretien.present = true;
      assert.equal(buildOpeningPayload(signs, stock, monday), null);
      stock.ustensiles.present = true;
    }
    const result = buildOpeningPayload(signs, stock, monday);
    assert.deepEqual(Object.keys(result.affaires), supplyKeys(monday));
    assert.equal(result.affaires.rouleaux_cb.reste, 0);
    assert.equal(result.panneaux.prix, false);
    assert.ok(isOpeningPayloadValid(result.panneaux, result.affaires, monday));
    assert.equal(isOpeningPayloadValid(result.panneaux, result.affaires, !monday), false);
    assert.equal(isOpeningPayloadValid({}, result.affaires, monday), false);
    for (const reste of ['', ' ', '-1', '0.5', 'abc']) {
      stock.rouleaux_cb.reste = reste;
      assert.equal(buildOpeningPayload(signs, stock, monday), null);
    }
    stock.rouleaux_cb.present = true;
    signs.info = null;
    assert.equal(buildOpeningPayload(signs, stock, monday), null);
  });
}
