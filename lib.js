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

  const toNum = (v) => {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  };

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /**
   * Home-loan EMI (reducing balance, monthly compounding).
   * EMI = P·r·(1+r)^n / ((1+r)^n − 1), r = annual% / 1200, n = months.
   * Inputs are sanitised: negatives → 0, down payment clamped to 0–100 %,
   * tenure clamped to 1–40 years and rounded to whole months.
   */
  function computeEmi({ price, downPaymentPct, annualRatePct, tenureYears }) {
    const p = Math.max(0, toNum(price));
    const down = clamp(toNum(downPaymentPct), 0, 100);
    const rate = clamp(toNum(annualRatePct), 0, 100);
    const years = clamp(toNum(tenureYears) || 1, 1, 40);

    const months = Math.max(1, Math.round(years * 12));
    const downPayment = p * down / 100;
    const loanAmount = p - downPayment;
    const r = rate / 12 / 100;

    let emi;
    if (loanAmount <= 0) {
      emi = 0;
    } else if (r === 0) {
      emi = loanAmount / months;
    } else {
      const f = Math.pow(1 + r, months);
      emi = loanAmount * r * f / (f - 1);
    }

    const totalPayable = emi * months;
    const totalInterest = Math.max(0, totalPayable - loanAmount);
    return { emi, months, loanAmount, downPayment, totalPayable, totalInterest };
  }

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
    return new Date(Date.UTC(y, mo - 1, d));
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
    const nowT = now.getTime();
    if (t <= nowT) return 'ready';
    const inAYear = new Date(nowT);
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
    const rates = REGIONAL_RATES[district] || REGIONAL_RATES.DEFAULT;
    return {
      min: Math.max(2500000, avgUnitSqft * rates.min),
      max: Math.max(3500000, avgUnitSqft * rates.max)
    };
  }

  function formatRupeesShort(v) {
    if (v >= 10000000) return `₹${(v / 10000000).toFixed(2)} Cr`;
    return `₹${(v / 100000).toFixed(1)} L`;
  }

  function formatPriceRange(min, max) {
    if (min == null || max == null) return 'Not enough data';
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
    // Neutralise spreadsheet formula injection.
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  }

  /** Derive buyer metrics from a raw RERA record. Missing values stay missing. */
  function enrichProject(p, index, now = new Date()) {
    const units = parseInt(p.apartment_count || 0, 10) || 0;
    const areaSqm = toNum(p.total_floor_area_sqm);
    const areaSqft = areaSqm * SQM_TO_SQFT;
    const avgSqftPerUnit = units > 0 && areaSqft > 0 ? Math.round(areaSqft / units) : 0;

    const bldCount = parseInt(p.buildings_count || 0, 10) || 0;
    let propType = 'apartment';
    if (bldCount >= 4 && units / (bldCount || 1) <= 3) {
      propType = 'villa';
    } else if (bldCount === 0 || (areaSqm > 0 && units > 0 && areaSqm / units > 400)) {
      propType = 'plot';
    }

    const district = (p.district || '').trim() || 'Unknown';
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

  const api = {
    SQM_TO_SQFT, REGIONAL_RATES, computeEmi, parseReraDate, formatReraDate, classifyReadiness,
    estimatePrice, formatPriceRange, formatINR, escapeHtml, escapeCsv, enrichProject, normaliseMobile
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HBP = api;
})(typeof window !== 'undefined' ? window : globalThis);
