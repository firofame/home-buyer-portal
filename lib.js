// Pure helpers shared by the browser app (app.js) and the Node test suite (tests/).
// No DOM access in this file.
(function (root) {
  'use strict';

  const SQM_TO_SQFT = 10.7639;

  // Regional Price Per Sq.Ft Benchmarks in Kerala (₹ / sq.ft) used for the heuristic price guide.
  const REGIONAL_RATES = {
    'Ernakulam': { min: 5500, max: 9500 },
    'Thiruvananthapuram': { min: 5000, max: 8800 },
    'Kozhikode': { min: 4800, max: 7800 },
    'Thrissur': { min: 4500, max: 7200 },
    'Kottayam': { min: 4200, max: 6800 },
    'Kollam': { min: 3800, max: 6000 },
    'Palakkad': { min: 3500, max: 5800 },
    'Kannur': { min: 4000, max: 6500 },
    'DEFAULT': { min: 3800, max: 6200 }
  };

  // Some RERA records have a wrong area or unit count (11 sq.ft or 1,15,071 sq.ft per unit); a size
  // outside these limits is treated as missing, so it gives no misleading size or price.
  const MIN_UNIT_SQFT = 200;
  const MAX_UNIT_SQFT = 10000;

  const toNum = (v) => {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  };


  /**
   * Parse RERA date strings like "2025-12-10 00:00:00.000".
   * `new Date()` with a space separator is Invalid Date in Safari, so parse manually.
   * The "1900-01-01" sentinel (and anything before 1990) means "not provided" → null.
   */
  function parseReraDate(str) {
    if (!str) return null;
    const m = String(str).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    if (y < 1990 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const date = new Date(Date.UTC(y, mo - 1, d));
    // Date.UTC rolls impossible dates over (2027-02-31 becomes 2027-03-03); reject those.
    return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d ? date : null;
  }

  function formatReraDate(str) {
    const d = parseReraDate(str);
    return d ? d.toISOString().slice(0, 10) : 'N/A';
  }

  /**
   * Bucket a project by its *proposed* completion date relative to `now`.
   *  - 'ready'              target date already passed
   *  - 'nearing'            due within the next 12 months
   *  - 'under_construction' due later than that
   *  - 'unknown'            no usable date
   */
  function classifyReadiness(dateStr, now = new Date()) {
    const d = parseReraDate(dateStr);
    if (!d) return 'unknown';
    const t = d.getTime();
    const nowT = now instanceof Date ? now.getTime() : NaN;
    if (!Number.isFinite(nowT)) return 'unknown';
    if (t <= nowT) return 'ready';
    const inAYear = new Date(nowT);
    // 2028-02-29 + 1 year must clamp to 2029-02-28, not roll over to 2029-03-01.
    if (inAYear.getUTCMonth() === 1 && inAYear.getUTCDate() === 29) inAYear.setUTCDate(28);
    inAYear.setUTCFullYear(inAYear.getUTCFullYear() + 1);
    if (t <= inAYear.getTime()) return 'nearing';
    return 'under_construction';
  }

  /**
   * Heuristic price guide from district ₹/sq.ft benchmarks × average unit size.
   * Returns null when RERA data lacks units or floor area (no invented sizes).
   */
  function estimatePrice(district, avgUnitSqft) {
    if (!(avgUnitSqft > 0)) return null;
    const wanted = String(district ?? '').trim().toLowerCase();
    const key = Object.keys(REGIONAL_RATES).find(name => name.toLowerCase() === wanted);
    const rates = key ? REGIONAL_RATES[key] : REGIONAL_RATES.DEFAULT;
    return {
      min: Math.max(2500000, avgUnitSqft * rates.min),
      max: Math.max(3500000, avgUnitSqft * rates.max)
    };
  }

  function formatRupeesShort(v) {
    // Promote to crore once the lakh figure would round up to 100.0 L (₹99,99,999).
    if (v >= 10000000 || Number((v / 100000).toFixed(1)) >= 100) return `₹${(v / 10000000).toFixed(2)} Cr`;
    return `₹${(v / 100000).toFixed(1)} L`;
  }

  function formatPriceRange(min, max) {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return 'Not enough data';
    return `${formatRupeesShort(min)} - ${formatRupeesShort(max)}`;
  }

  /** Indian digit grouping (12,34,567) independent of the browser locale. */
  function formatINR(v) {
    return '₹' + Math.round(toNum(v)).toLocaleString('en-IN');
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeCsv(val) {
    let s = String(val ?? '');
    // Neutralise spreadsheet formula injection, including after leading
    // whitespace/control characters that spreadsheet apps trim before parsing.
    if (/^\s*[=+\-@]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  }

  /** Derive buyer metrics from a raw RERA record. Missing values stay missing. */
  function enrichProject(p, index, now = new Date()) {
    if (!p || typeof p !== 'object') p = {};
    const units = Math.max(0, parseInt(p.apartment_count || 0, 10) || 0);
    const areaSqm = Math.max(0, toNum(p.total_floor_area_sqm));
    const areaSqft = areaSqm * SQM_TO_SQFT;
    const perUnit = units > 0 ? Math.round(areaSqft / units) : 0;
    const avgSqftPerUnit = perUnit >= MIN_UNIT_SQFT && perUnit <= MAX_UNIT_SQFT ? perUnit : 0;

    const bldCount = Math.max(0, parseInt(p.buildings_count || 0, 10) || 0);
    let propType = 'apartment';
    if (bldCount >= 4 && units / (bldCount || 1) <= 3) {
      propType = 'villa';
    } else if (bldCount === 0 || (areaSqm > 0 && units > 0 && areaSqm / units > 400)) {
      propType = 'plot';
    }

    const district = String(p.district ?? '').trim() || 'Unknown';
    const est = estimatePrice(district, avgSqftPerUnit);
    const compDate = parseReraDate(p.proposed_completion_date);

    return {
      ...p,
      uid: String(p.id || `prj-${index}`),
      district,
      units,
      area_sqm: areaSqm,
      area_sqft: Math.round(areaSqft),
      avg_unit_sqft: avgSqftPerUnit,
      prop_type: propType,
      est_price_min: est ? est.min : null,
      est_price_max: est ? est.max : null,
      est_price_str: est ? formatPriceRange(est.min, est.max) : 'Not enough data',
      comp_time: compDate ? compDate.getTime() : null,
      comp_year: compDate ? compDate.getUTCFullYear() : 'N/A',
      readiness: classifyReadiness(p.proposed_completion_date, now)
    };
  }

  /** Normalise a 10-digit Indian mobile for wa.me / tel: links; null if not usable. */
  function normaliseMobile(raw) {
    let digits = String(raw || '').replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
    if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    return /^[6-9]\d{9}$/.test(digits) ? digits : null;
  }

  /** Stored favourites must be an array; anything else (corrupt/tampered storage) becomes []. */
  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  const api = {
    SQM_TO_SQFT, REGIONAL_RATES, parseReraDate, formatReraDate, classifyReadiness,
    estimatePrice, formatPriceRange, formatINR, escapeHtml, escapeCsv, enrichProject, normaliseMobile, asArray
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HBP = api;
})(typeof window !== 'undefined' ? window : globalThis);
