import assert from 'node:assert/strict';
import test from 'node:test';
import { parseEuroAmount } from '../src/lib/euroAmount.ts';

test('Espèces SumUp : zéro explicite et centimes', () => {
  for (const [text, expected] of [['0', 0], ['0,05', 0.05], ['25.50', 25.5], [' 100 ', 100]]) {
    assert.equal(parseEuroAmount(text), expected);
  }
});

test('Ne pas convertir une absence ou une saisie invalide en zéro', () => {
  for (const value of [null, '', '  ', '-1', 'NaN', '1e3', '4.321', '10000000000']) {
    assert.equal(parseEuroAmount(value), null);
  }
});
