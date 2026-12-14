const test = require('node:test');
const assert = require('node:assert/strict');
const { computeEmi } = require('../lib.js');

// Independent check: simulate the amortisation schedule month by month.
function simulate(loan, annualPct, months, emi) {
  let bal = loan;
  let interest = 0;
  const r = annualPct / 1200;
  for (let i = 0; i < months; i++) {
    const int = bal * r;
    interest += int;
    bal = bal + int - emi;
  }
  return { balance: bal, interest };
}

test('known EMI: ₹52L @ 8.5% for 20y ≈ ₹45,127', () => {
  const r = computeEmi({ price: 6500000, downPaymentPct: 20, annualRatePct: 8.5, tenureYears: 20 });
  assert.equal(r.loanAmount, 5200000);
  assert.equal(r.downPayment, 1300000);
  assert.equal(r.months, 240);
  assert.equal(Math.round(r.emi), 45127);
  assert.equal(Math.round(r.totalInterest), 5630434);
  assert.equal(Math.round(r.totalPayable), 10830434);
});

test('known EMI: ₹10L @ 10% for 10y ≈ ₹13,215', () => {
  const r = computeEmi({ price: 1000000, downPaymentPct: 0, annualRatePct: 10, tenureYears: 10 });
  assert.equal(Math.round(r.emi), 13215);
});

test('EMI fully amortises the loan across rates and tenures', () => {
  for (const rate of [0.5, 6.75, 8.5, 9.4, 12, 18]) {
    for (const years of [1, 5, 15, 30]) {
      const r = computeEmi({ price: 7500000, downPaymentPct: 15, annualRatePct: rate, tenureYears: years });
      const sim = simulate(r.loanAmount, rate, r.months, r.emi);
      assert.ok(Math.abs(sim.balance) < 0.01, `balance ${sim.balance} @ ${rate}% ${years}y`);
      assert.ok(Math.abs(sim.interest - r.totalInterest) < 0.01);
    }
  }
});

test('zero interest rate divides principal evenly', () => {
  const r = computeEmi({ price: 1200000, downPaymentPct: 0, annualRatePct: 0, tenureYears: 10 });
  assert.equal(r.emi, 10000);
  assert.equal(r.totalInterest, 0);
});

test('100% down payment means no loan and no EMI', () => {
  const r = computeEmi({ price: 5000000, downPaymentPct: 100, annualRatePct: 9, tenureYears: 20 });
  assert.equal(r.loanAmount, 0);
  assert.equal(r.emi, 0);
  assert.equal(r.totalInterest, 0);
});

test('invalid / out-of-range inputs are sanitised, never NaN or negative', () => {
  const cases = [
    { price: '', downPaymentPct: '', annualRatePct: '', tenureYears: '' },
    { price: -100, downPaymentPct: 150, annualRatePct: -5, tenureYears: 0 },
    { price: 'abc', downPaymentPct: -10, annualRatePct: 'x', tenureYears: -3 },
    { price: 5e6, downPaymentPct: 20, annualRatePct: 8, tenureYears: 999 }
  ];
  for (const c of cases) {
    const r = computeEmi(c);
    for (const k of ['emi', 'loanAmount', 'downPayment', 'totalPayable', 'totalInterest']) {
      assert.ok(Number.isFinite(r[k]) && r[k] >= 0, `${k}=${r[k]} for ${JSON.stringify(c)}`);
    }
  }
  assert.equal(computeEmi({ price: 1e6, downPaymentPct: 150, annualRatePct: 9, tenureYears: 10 }).loanAmount, 0);
  assert.equal(computeEmi({ price: 1e6, downPaymentPct: -10, annualRatePct: 9, tenureYears: 10 }).loanAmount, 1e6);
  assert.equal(computeEmi({ price: 1e6, downPaymentPct: 0, annualRatePct: 9, tenureYears: 999 }).months, 480);
});

test('fractional tenure rounds to whole months', () => {
  assert.equal(computeEmi({ price: 1e6, downPaymentPct: 0, annualRatePct: 9, tenureYears: 2.5 }).months, 30);
  assert.equal(computeEmi({ price: 1e6, downPaymentPct: 0, annualRatePct: 9, tenureYears: 1.04 }).months, 12);
});

test('higher rate or shorter tenure never lowers EMI', () => {
  const base = { price: 6e6, downPaymentPct: 20, annualRatePct: 8.5, tenureYears: 20 };
  const e = computeEmi(base).emi;
  assert.ok(computeEmi({ ...base, annualRatePct: 9 }).emi > e);
  assert.ok(computeEmi({ ...base, tenureYears: 15 }).emi > e);
});
