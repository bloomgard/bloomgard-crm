import { test, expect } from '@playwright/test';
import '../helpers/env';   // loads web/.env.local before any app module reads it
import { useWhenHits, rowLines, pickRate, unitOf } from '../../lib/datasheets';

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

test('a similar item takes the closest row\'s rate, in the unit asked for', () => {
  const pn = { name: 'PN prices', use_when: 'polyester geotextile, nonwoven geotextile', columns: ['GSM', 'Code', 'MRP Rs/kg', 'MRP Rs/sqm', '20% off Rs/sqm (approval needed)'],
    rows: [['150', '36PN55', '282', '42', '34'], ['200', '36PN46', '266', '53', '43']].map((r) => ({ GSM: r[0], Code: r[1], 'MRP Rs/kg': r[2], 'MRP Rs/sqm': r[3], '20% off Rs/sqm (approval needed)': r[4] })) };
  const trade = { name: 'Trading', use_when: 'geocell, HDPE', columns: ['Item', 'Unit', 'MRP Rs'], rows: [{ Item: 'Geocell 356 x 75', Unit: 'SQM', 'MRP Rs': '156' }] };
  expect(pickRate([pn, trade], 'PN 200 GSM polyester geotextile', 'SQUARE METERS')).toMatchObject({ rate: 53, unit: 'sqm', source: 'PN prices', column: 'MRP Rs/sqm 53' });
  expect(pickRate([pn, trade], 'PN 200 GSM polyester geotextile', 'kg')).toMatchObject({ rate: 266, column: 'MRP Rs/kg 266' });
  expect(pickRate([pn, trade], 'geocell 356', 'sqm')).toMatchObject({ rate: 156, unit: 'sqm' });
  expect(pickRate([pn, trade], 'steel rebar', 'tonnes')).toBeNull();
  expect(unitOf('Square Meters')).toBe('sqm');
  const ppn = { name: 'PPN prices', use_when: 'polypropylene geotextile', columns: ['GSM', 'MRP Rs/kg'], rows: [{ GSM: '200', 'MRP Rs/kg': '288' }, { GSM: '250', 'MRP Rs/kg': '280' }] };
  expect(pickRate([ppn], 'PPN 250 GSM polypropylene geotextile', 'square meters')).toMatchObject({ rate: 70, unit: 'sqm' });   // 280/kg × 0.25 kg a sqm
  expect(pickRate([trade], 'geocell 356', 'kg')).toBeNull();   // a sqm rate is never passed off as a kg rate
});
