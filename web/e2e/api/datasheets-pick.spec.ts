import { test, expect } from '@playwright/test';
import '../helpers/env';   // loads web/.env.local before any app module reads it
import { useWhenHits, rowLines } from '../../lib/datasheets';

// Which Company data reaches an email draft. Pure functions: no database, no AI.

test('use-when words match whole words, plurals included', () => {
  expect(useWhenHits('geocell, EcoCell', 'Need price for geocells, 100 mm')).toBe(1);
  expect(useWhenHits('drain cell', 'Excellent, thanks')).toBe(0);                 // "cell" is not inside "excellent"
  expect(useWhenHits('paving fabric', 'prefabricated vertical drains')).toBe(0);  // nor "fabric" inside "prefabricated"
  expect(useWhenHits('GCL, bentonite', 'Rate for GCL 4800')).toBe(1);             // short product names count
  expect(useWhenHits('pipe sizes or pipe prices', 'What are your prices for 110 mm pipes?')).toBe(2);
  expect(useWhenHits('when a client asks about the terms', 'the client asks when')).toBe(0);
  expect(useWhenHits('always', 'anything at all')).toBe(0.5);
  expect(useWhenHits('polyester geotextile, PN geotextile', 'PN 200 GSM polyester geotextile')).toBe(2);   // two-letter "PN" is too short to count
  expect(useWhenHits('polypropylene geotextile, PPN geotextile', 'PN 200 GSM polyester geotextile')).toBe(1);
});

test('rows that share telling words go first, and only they go in', () => {
  const rows = [80, 100, 150, 200, 250].map((g) => ({ GSM: String(g), Code: g < 150 ? '3PN' : '36PN46', Unit: 'gsm sqm' }));
  const lines = rowLines(rows, 'Please quote PN 200 GSM, 5000 sqm');
  expect(lines).toEqual(['GSM: 200; Code: 36PN46; Unit: gsm sqm']);             // "gsm" and "sqm" are in every row: they rank nothing
  expect(rowLines(rows, 'Your rates please')).toHaveLength(5);                   // nothing matches: the table as it is
  const paras = [{ Text: 'HDPE geomembrane data sheet' }, { Text: 'Thickness 1.5 mm' }, { Text: 'Tensile 25 kN' }, { Text: 'Colour black' }, { Text: 'Puncture 480 N' }];
  expect(rowLines(paras, 'HDPE 1.5 mm thickness', { keepFirst: true })[0]).toBe('Text: HDPE geomembrane data sheet');
  expect(rowLines(paras, 'tensile strength?', { keepFirst: true })).toEqual(['Text: HDPE geomembrane data sheet', 'Text: Tensile 25 kN']);
});
