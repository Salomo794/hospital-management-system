const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  CLAIM_STATUSES,
  CLAIM_TRANSITIONS,
  canTransition,
  computeInsuranceSplit,
  coverageStatus,
  mulDivRound,
  percentToBasisPoints,
  toCents,
} = require('../utils/insurance');

const one = total => [{ total, covered: true }];
const split = (args) => computeInsuranceSplit(args);

test('toCents turns decimal money into whole cents without float drift', () => {
  assert.equal(toCents(19.99), 1999);
  assert.equal(toCents(0.1 + 0.2), 30);
  assert.equal(toCents('12.50'), 1250);
  assert.equal(toCents(1.005), 101);
  assert.equal(toCents(0), 0);
  assert.equal(toCents('abc'), 0);
  assert.equal(toCents(undefined), 0);
});

test('mulDivRound rounds half up and survives numbers larger than a double can multiply', () => {
  assert.equal(mulDivRound(10001, 8500, 10000), 8501); // 8500.85
  assert.equal(mulDivRound(5, 5000, 10000), 3); // 2.5 rounds up
  assert.equal(mulDivRound(7, 1, 3), 2); // 2.33
  assert.equal(mulDivRound(0, 5, 3), 0);
  assert.equal(mulDivRound(5, 5, 0), 0);
  // 9e12 cents x 9999 is above 2^53, where a plain Number product would be wrong.
  assert.equal(mulDivRound(9_000_000_000_000, 8500, 10000), 7_650_000_000_000);
});

test('percentToBasisPoints clamps and keeps two decimals', () => {
  assert.equal(percentToBasisPoints(85), 8500);
  assert.equal(percentToBasisPoints(85.5), 8550);
  assert.equal(percentToBasisPoints(100), 10000);
  assert.equal(percentToBasisPoints(150), 10000);
  assert.equal(percentToBasisPoints(-5), 0);
  assert.equal(percentToBasisPoints('nope'), 0);
});

test('a covered bill is split by the coverage percentage', () => {
  assert.deepEqual(split({ items: one(100), net: 110, coveragePercent: 80 }), {
    insurerShare: 88, patientShare: 22, coveredNet: 110,
  });
});

test('100% cover leaves the patient nothing to pay, and 0% leaves the insurer nothing', () => {
  const full = split({ items: one(100), net: 110, coveragePercent: 100 });
  assert.equal(full.insurerShare, 110);
  assert.equal(full.patientShare, 0);
  const none = split({ items: one(100), net: 110, coveragePercent: 0 });
  assert.equal(none.insurerShare, 0);
  assert.equal(none.patientShare, 110);
});

test('items the insurer does not cover are paid entirely by the patient', () => {
  // 60 covered + 40 excluded, 10 tax. The covered part carries 60% of the net.
  const result = split({
    items: [{ total: 60, covered: true }, { total: 40, covered: false }],
    net: 110,
    coveragePercent: 80,
  });
  assert.equal(result.coveredNet, 66);
  assert.equal(result.insurerShare, 52.8);
  assert.equal(result.patientShare, 57.2);
});

test('a bill where every item is excluded is entirely the patient\'s', () => {
  const result = split({
    items: [{ total: 50, covered: false }, { total: 50, covered: false }],
    net: 100,
    coveragePercent: 90,
  });
  assert.equal(result.insurerShare, 0);
  assert.equal(result.patientShare, 100);
});

test('a discount reduces the insurer share in proportion, not just the patient\'s', () => {
  // 100 of items, 20 discount, no tax: net 80. At 75% cover the insurer pays 60.
  const result = split({ items: one(100), net: 80, coveragePercent: 75 });
  assert.equal(result.insurerShare, 60);
  assert.equal(result.patientShare, 20);
});

test('rounding goes to the nearest cent and the two shares always add back to the bill', () => {
  const odd = split({ items: one(100.01), net: 100.01, coveragePercent: 85 });
  assert.equal(odd.insurerShare, 85.01);
  assert.equal(odd.patientShare, 15);
  const half = split({ items: one(0.05), net: 0.05, coveragePercent: 50 });
  assert.equal(half.insurerShare, 0.03);
  assert.equal(half.patientShare, 0.02);
});

test('insurer share plus patient share equals the bill to the cent across many amounts and rates', () => {
  const rates = [0, 1, 12.5, 33.33, 50, 66.67, 80, 85, 90, 99.99, 100];
  for (let cents = 0; cents <= 5000; cents += 37) {
    const net = cents / 100;
    for (const rate of rates) {
      for (const items of [one(net), [{ total: net / 2, covered: true }, { total: net / 2, covered: false }]]) {
        const result = split({ items, net, coveragePercent: rate });
        assert.equal(
          toCents(result.insurerShare) + toCents(result.patientShare),
          toCents(net),
          `net ${net} at ${rate}%`
        );
        assert.ok(result.insurerShare >= 0 && result.patientShare >= 0, `negative share for ${net} at ${rate}%`);
        assert.ok(toCents(result.insurerShare) <= toCents(net), `insurer pays more than the bill for ${net} at ${rate}%`);
      }
    }
  }
});

test('a fixed co-pay caps the insurer at the covered amount less the co-pay', () => {
  // 90% of 100 would be 90, but the patient always pays 15 first: insurer pays 85.
  const capped = split({ items: one(100), net: 100, coveragePercent: 90, copayFixed: 15 });
  assert.equal(capped.insurerShare, 85);
  assert.equal(capped.patientShare, 15);
  // A small co-pay does not matter when the percentage already leaves more.
  const loose = split({ items: one(100), net: 100, coveragePercent: 50, copayFixed: 10 });
  assert.equal(loose.insurerShare, 50);
  // A co-pay larger than the covered amount means the insurer pays nothing.
  const swallowed = split({ items: one(10), net: 10, coveragePercent: 80, copayFixed: 50 });
  assert.equal(swallowed.insurerShare, 0);
  assert.equal(swallowed.patientShare, 10);
});

test('large bills are split exactly', () => {
  const result = split({ items: one(90_000_000_000), net: 90_000_000_000, coveragePercent: 85 });
  assert.equal(result.insurerShare, 76_500_000_000);
  assert.equal(result.patientShare, 13_500_000_000);
});

test('empty, zero, negative or invalid input never produces an insurer share', () => {
  for (const args of [
    { items: [], net: 100, coveragePercent: 80 },
    { items: undefined, net: 100, coveragePercent: 80 },
    { items: one(100), net: 0, coveragePercent: 80 },
    { items: one(100), net: -50, coveragePercent: 80 },
    { items: one(100), net: 'abc', coveragePercent: 80 },
    { items: one(100), net: 100, coveragePercent: 'abc' },
    { items: one(0), net: 100, coveragePercent: 80 },
  ]) {
    const result = split(args);
    assert.equal(result.insurerShare, 0, JSON.stringify(args));
    assert.ok(result.patientShare >= 0);
  }
});

test('coverageStatus explains why insurance would not be applied', () => {
  const today = '2026-11-06';
  const insurer = { id: 1, name: 'Acme Health', is_active: 1 };

  assert.equal(coverageStatus(null, null, today).status, 'none');
  assert.equal(coverageStatus({}, null, today).status, 'none');

  const unlinked = coverageStatus({ insurance_provider: 'Aetna' }, null, today);
  assert.equal(unlinked.status, 'unlinked');
  assert.match(unlinked.warning, /Aetna/);

  const inactive = coverageStatus({ insurer_id: 1 }, { ...insurer, is_active: 0 }, today);
  assert.equal(inactive.status, 'inactive');
  assert.match(inactive.warning, /Acme Health/);

  const missing = coverageStatus({ insurer_id: 1 }, null, today);
  assert.equal(missing.status, 'inactive');

  const expired = coverageStatus({ insurer_id: 1, insurance_expiry_date: '2026-11-05' }, insurer, today);
  assert.equal(expired.status, 'expired');
  assert.match(expired.warning, /2026-11-05/);

  // Cover that ends today still works today.
  assert.equal(coverageStatus({ insurer_id: 1, insurance_expiry_date: '2026-11-06' }, insurer, today).status, 'valid');
  assert.equal(coverageStatus({ insurer_id: 1, insurance_expiry_date: new Date('2030-01-01T00:00:00Z') }, insurer, today).status, 'valid');
  assert.equal(coverageStatus({ insurer_id: 1 }, insurer, today).status, 'valid');
  assert.equal(coverageStatus({ insurer_id: 1 }, insurer, today).warning, null);
});

test('claims follow the allowed lifecycle only', () => {
  assert.deepEqual([...CLAIM_STATUSES], ['draft', 'submitted', 'approved', 'partially_approved', 'rejected', 'paid']);

  assert.ok(canTransition('draft', 'submitted'));
  for (const to of ['approved', 'partially_approved', 'rejected']) assert.ok(canTransition('submitted', to), to);
  assert.ok(canTransition('approved', 'paid'));
  assert.ok(canTransition('partially_approved', 'paid'));
  assert.ok(canTransition('rejected', 'submitted'), 'a rejected claim can be sent again');

  // Nothing skips a step, goes backwards, or leaves "paid".
  assert.ok(!canTransition('draft', 'paid'));
  assert.ok(!canTransition('draft', 'approved'));
  assert.ok(!canTransition('submitted', 'paid'));
  assert.ok(!canTransition('approved', 'rejected'));
  assert.ok(!canTransition('approved', 'draft'));
  for (const to of CLAIM_STATUSES) assert.ok(!canTransition('paid', to), `paid -> ${to}`);
  assert.ok(!canTransition('nonsense', 'submitted'));

  // Every status has an entry, and every target is a real status.
  for (const status of CLAIM_STATUSES) assert.ok(status in CLAIM_TRANSITIONS, status);
  for (const targets of Object.values(CLAIM_TRANSITIONS)) {
    for (const target of targets) assert.ok(CLAIM_STATUSES.includes(target), target);
  }
});
