const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../lib.js');

test('parseReraDate handles RERA format and 1900 sentinel', () => {
  assert.equal(lib.parseReraDate('2025-12-10 00:00:00.000').toISOString(), '2025-12-10T00:00:00.000Z');
  assert.equal(lib.parseReraDate('1900-01-01 00:00:00.000'), null);
  assert.equal(lib.parseReraDate(''), null);
  assert.equal(lib.parseReraDate('garbage'), null);
  assert.equal(lib.formatReraDate('1900-01-01 00:00:00.000'), 'N/A');
  assert.equal(lib.formatReraDate('2027-03-31 00:00:00.000'), '2027-03-31');
});

test('classifyReadiness is relative to now', () => {
  const now = new Date(Date.UTC(2026, 11, 14));
  assert.equal(lib.classifyReadiness('2026-12-01 00:00:00.000', now), 'ready');
  assert.equal(lib.classifyReadiness('2027-06-01 00:00:00.000', now), 'nearing');
  assert.equal(lib.classifyReadiness('2028-01-01 00:00:00.000', now), 'under_construction');
  assert.equal(lib.classifyReadiness('1900-01-01 00:00:00.000', now), 'unknown');
});

test('price range formatting', () => {
  assert.equal(lib.formatPriceRange(2500000, 3500000), '₹25.0 L - ₹35.0 L');
  assert.equal(lib.formatPriceRange(9000000, 15000000), '₹90.0 L - ₹1.50 Cr');
  assert.equal(lib.formatPriceRange(12000000, 20000000), '₹1.20 Cr - ₹2.00 Cr');
  assert.equal(lib.formatPriceRange(null, null), 'Not enough data');
  assert.equal(lib.formatINR(5200000), '₹52,00,000');
});

test('enrichProject does not invent sizes or prices for missing data', () => {
  const now = new Date(Date.UTC(2026, 11, 14));
  const noUnits = lib.enrichProject({ id: '1', district: 'Ernakulam', apartment_count: '0', total_floor_area_sqm: '196.84', buildings_count: '0' }, 0, now);
  assert.equal(noUnits.units, 0);
  assert.equal(noUnits.avg_unit_sqft, 0);
  assert.equal(noUnits.est_price_min, null);
  assert.equal(noUnits.est_price_str, 'Not enough data');
  assert.equal(noUnits.readiness, 'unknown');

  const ok = lib.enrichProject({ id: '2', district: 'Ernakulam', apartment_count: '10', total_floor_area_sqm: '1000', buildings_count: '1', proposed_completion_date: '2028-01-01 00:00:00.000' }, 1, now);
  assert.equal(ok.avg_unit_sqft, 1076);
  assert.equal(ok.est_price_min, 1076 * 5500);
  assert.equal(ok.est_price_max, 1076 * 9500);
  assert.equal(ok.comp_year, 2028);
  assert.equal(ok.readiness, 'under_construction');
});

test('escapeHtml / escapeCsv / normaliseMobile', () => {
  assert.equal(lib.escapeHtml(`<a href='x'>"&"</a>`), '&lt;a href=&#39;x&#39;&gt;&quot;&amp;&quot;&lt;/a&gt;');
  assert.equal(lib.escapeHtml(0), '0');
  assert.equal(lib.escapeCsv('a"b'), '"a""b"');
  assert.equal(lib.escapeCsv('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(lib.normaliseMobile('9847769157'), '9847769157');
  assert.equal(lib.normaliseMobile('+91 98477 69157'), '9847769157');
  assert.equal(lib.normaliseMobile('12345'), null);
});

test('dataset sanity: every record enriches without NaN', () => {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'kerala_projects.json'), 'utf8'));
  assert.ok(data.length > 1600);
  const ids = new Set();
  for (const [i, p] of data.entries()) {
    const e = lib.enrichProject(p, i);
    assert.ok(!ids.has(e.uid), `duplicate id ${e.uid}`);
    ids.add(e.uid);
    for (const k of ['units', 'area_sqm', 'avg_unit_sqft']) assert.ok(Number.isFinite(e[k]), `${k} for ${e.uid}`);
    assert.ok(e.est_price_min === null || Number.isFinite(e.est_price_min));
    assert.ok(['ready', 'nearing', 'under_construction', 'unknown'].includes(e.readiness));
  }
});

test('asArray guards non-array stored favourites', () => {
  assert.deepEqual(lib.asArray(['a', 'b']), ['a', 'b']);
  for (const v of [5, 'abc', { a: 1 }, null, undefined, true]) assert.deepEqual(lib.asArray(v), []);
  assert.doesNotThrow(() => new Set(lib.asArray(5)));
});

test('dataset does not include promoter PAN', () => {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'kerala_projects.json'), 'utf8'));
  assert.ok(data.every(p => !('promoter_pan' in p)));
});

test('parseReraDate rejects impossible calendar dates instead of rolling over', () => {
  for (const bad of ['2027-02-31 00:00:00.000', '2027-02-29 00:00:00.000', '2027-04-31 00:00:00.000',
    '2027-13-01 00:00:00.000', '2027-01-32 00:00:00.000', '1989-12-31 00:00:00.000']) {
    assert.equal(lib.parseReraDate(bad), null, bad);
    assert.equal(lib.formatReraDate(bad), 'N/A', bad);
  }
  assert.equal(lib.parseReraDate('2028-02-29 00:00:00.000').toISOString(), '2028-02-29T00:00:00.000Z');
  assert.equal(lib.parseReraDate('1990-01-01 00:00:00.000').toISOString(), '1990-01-01T00:00:00.000Z');
});

test('classifyReadiness honours exact boundaries, leap years and invalid now', () => {
  const now = new Date(Date.UTC(2026, 11, 14));
  assert.equal(lib.classifyReadiness('2026-12-14 00:00:00.000', now), 'ready');
  assert.equal(lib.classifyReadiness('2027-12-14 00:00:00.000', now), 'nearing');
  assert.equal(lib.classifyReadiness('2027-12-15 00:00:00.000', now), 'under_construction');

  const leapNow = new Date(Date.UTC(2028, 1, 29));
  assert.equal(lib.classifyReadiness('2029-02-28 00:00:00.000', leapNow), 'nearing');
  assert.equal(lib.classifyReadiness('2029-03-01 00:00:00.000', leapNow), 'under_construction');

  assert.equal(lib.classifyReadiness('2020-01-01 00:00:00.000', new Date(NaN)), 'unknown');
  assert.equal(lib.classifyReadiness('2030-01-01 00:00:00.000', null), 'unknown');
});

test('estimatePrice handles zero/negative sizes and district casing', () => {
  assert.equal(lib.estimatePrice('Ernakulam', 0), null);
  assert.equal(lib.estimatePrice('Ernakulam', -100), null);
  assert.equal(lib.estimatePrice('Ernakulam', NaN), null);
  assert.deepEqual(lib.estimatePrice('ernakulam', 1000), { min: 5500000, max: 9500000 });
  assert.deepEqual(lib.estimatePrice('  Ernakulam  ', 1000), { min: 5500000, max: 9500000 });
  assert.deepEqual(lib.estimatePrice('Nowhere', 1000), { min: 3800000, max: 6200000 });
  assert.deepEqual(lib.estimatePrice(null, 1000), { min: 3800000, max: 6200000 });
});

test('price formatting promotes at the crore boundary and rejects non-finite values', () => {
  assert.equal(lib.formatPriceRange(9999999, 9999999), '₹1.00 Cr - ₹1.00 Cr');
  assert.equal(lib.formatPriceRange(9999499, 10000000), '₹1.00 Cr - ₹1.00 Cr');
  assert.equal(lib.formatPriceRange(NaN, 100), 'Not enough data');
  assert.equal(lib.formatPriceRange(100, Infinity), 'Not enough data');
  assert.equal(lib.formatPriceRange(undefined, 100), 'Not enough data');
  assert.equal(lib.formatINR(1234.5), '₹1,235');
  assert.equal(lib.formatINR(NaN), '₹0');
  assert.equal(lib.formatINR('garbage'), '₹0');
  assert.equal(lib.formatINR(-5000000), '₹-50,00,000');
});

test('escapeCsv neutralises formulas after leading whitespace and controls', () => {
  assert.equal(lib.escapeCsv(' =SUM(A1)'), `"' =SUM(A1)"`);
  assert.equal(lib.escapeCsv('\n=SUM(A1)'), "\"'\n=SUM(A1)\"");
  assert.equal(lib.escapeCsv('\t=SUM(A1)'), "\"'\t=SUM(A1)\"");
  assert.equal(lib.escapeCsv('@SUM(A1)'), `"'@SUM(A1)"`);
  assert.equal(lib.escapeCsv(' plain'), '" plain"');
  assert.equal(lib.escapeHtml(null), '');
  assert.equal(lib.escapeHtml(undefined), '');
});

test('enrichProject clamps negative counts and tolerates missing/non-object records', () => {
  const now = new Date(Date.UTC(2026, 11, 14));
  const neg = lib.enrichProject(
    { district: 'Ernakulam', apartment_count: '-5', total_floor_area_sqm: '-100', buildings_count: '-2' }, 0, now);
  assert.equal(neg.units, 0);
  assert.equal(neg.area_sqm, 0);
  assert.equal(neg.avg_unit_sqft, 0);
  assert.equal(neg.est_price_min, null);

  const missing = lib.enrichProject(null, 7, now);
  assert.equal(missing.uid, 'prj-7');
  assert.equal(missing.units, 0);
  assert.equal(missing.district, 'Unknown');
  assert.equal(missing.readiness, 'unknown');

  const numericDistrict = lib.enrichProject({ district: 123 }, 0, now);
  assert.equal(numericDistrict.district, '123');
});

test('normaliseMobile rejects unusable shapes', () => {
  assert.equal(lib.normaliseMobile(null), null);
  assert.equal(lib.normaliseMobile(undefined), null);
  assert.equal(lib.normaliseMobile(''), null);
  assert.equal(lib.normaliseMobile('abcdefghij'), null);
  assert.equal(lib.normaliseMobile('5123456789'), null);
  assert.equal(lib.normaliseMobile('111111111111'), null);
  assert.equal(lib.normaliseMobile('01111111111'), null);
});

test('enrichProject treats implausible unit sizes as missing', () => {
  const size = (apartment_count, total_floor_area_sqm) => lib.enrichProject({ district: 'Kollam', apartment_count, total_floor_area_sqm }, 0);
  for (const p of [size('1', '10690'), size('100', '100')]) {
    assert.equal(p.avg_unit_sqft, 0);
    assert.equal(p.est_price_min, null);
    assert.equal(p.est_price_str, 'Not enough data');
    assert.ok(p.area_sqm > 0); // the recorded total is still shown
  }
  assert.equal(size('10', '1000').avg_unit_sqft, 1076);
});
