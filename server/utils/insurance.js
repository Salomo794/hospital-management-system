'use strict';

// Insurance maths and rules, kept free of Express and the database so the
// money logic can be tested on its own.
//
// All arithmetic is done in integer cents. Percentages are held as whole basis
// points (85.5% = 8550) and the final multiply-and-divide uses BigInt, so no
// floating point value ever decides how much an insurer or a patient owes.

const CENTS = 100;
const BASIS_POINTS = 10000;

function toCents(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round((number + Number.EPSILON * Math.sign(number)) * CENTS);
}

const fromCents = cents => cents / CENTS;

// (a * b) / c rounded half up, for non-negative integers, without overflowing
// the 2^53 limit that a plain Number product would hit on large bills.
function mulDivRound(a, b, c) {
  if (c === 0) return 0;
  const numerator = BigInt(a) * BigInt(b);
  const denominator = BigInt(c);
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

function percentToBasisPoints(percent) {
  const number = Number(percent);
  if (!Number.isFinite(number)) return 0;
  return Math.min(BASIS_POINTS, Math.max(0, Math.round(number * 100)));
}

// Splits a bill's net amount between the insurer and the patient.
//
//   items          [{ total, covered }]  line totals; covered = the insurer pays for it
//   net            the bill's final amount (after discount and tax)
//   coveragePercent  share of the covered part the insurer pays (0-100)
//   copayFixed     a flat amount the patient always pays on the covered part;
//                  the insurer pays the lower of "coverage %" and "covered - copay"
//
// Items the insurer does not cover are paid entirely by the patient. Discount
// and tax are spread across covered and uncovered lines in proportion to their
// value, so excluding a line removes its fair share of them too.
//
// The two shares always add back to the net amount to the cent.
function computeInsuranceSplit({ items, net, coveragePercent, copayFixed = 0 }) {
  const netCents = Math.max(0, toCents(net));
  const lineCents = (items || []).map(item => ({
    total: Math.max(0, toCents(item.total)),
    covered: item.covered !== false && item.covered !== 0,
  }));
  const subtotal = lineCents.reduce((sum, line) => sum + line.total, 0);
  const coveredSubtotal = lineCents.reduce((sum, line) => sum + (line.covered ? line.total : 0), 0);
  const basisPoints = percentToBasisPoints(coveragePercent);

  let insurerCents = 0;
  let coveredNetCents = 0;
  if (netCents > 0 && subtotal > 0 && coveredSubtotal > 0 && basisPoints > 0) {
    coveredNetCents = coveredSubtotal === subtotal ? netCents : mulDivRound(netCents, coveredSubtotal, subtotal);
    const byPercent = mulDivRound(coveredNetCents, basisPoints, BASIS_POINTS);
    const byCopay = Math.max(0, coveredNetCents - Math.max(0, toCents(copayFixed)));
    insurerCents = Math.min(byPercent, byCopay, netCents);
  }

  return {
    insurerShare: fromCents(insurerCents),
    patientShare: fromCents(netCents - insurerCents),
    coveredNet: fromCents(coveredNetCents),
  };
}

// Whether a patient's cover can be applied to a new bill today.
//   none      no insurer on file and no provider text
//   unlinked  free-text provider only; there is no insurer record to bill
//   inactive  the insurer exists but has been switched off
//   expired   the patient's cover ended before today
//   valid     good to go
function coverageStatus(patient, insurer, today) {
  if (!patient) return { status: 'none', warning: null };
  if (!patient.insurer_id) {
    if (patient.insurance_provider) {
      return {
        status: 'unlinked',
        warning: `"${patient.insurance_provider}" is typed in as free text, so no insurance can be applied. Link the patient to an insurer to bill it.`,
      };
    }
    return { status: 'none', warning: null };
  }
  if (!insurer || Number(insurer.is_active) !== 1) {
    return {
      status: 'inactive',
      warning: `${insurer?.name || 'The patient\'s insurer'} is not active, so insurance will not be applied to this bill.`,
    };
  }
  const expiry = patient.insurance_expiry_date ? String(patient.insurance_expiry_date).slice(0, 10) : null;
  if (expiry && today && expiry < today) {
    return {
      status: 'expired',
      warning: `The patient's ${insurer.name} cover expired on ${expiry}, so insurance will not be applied to this bill.`,
    };
  }
  return { status: 'valid', warning: null };
}

// Claim lifecycle. A claim moves forward through these states; a rejected one
// can be sent again. 'paid' is final.
const CLAIM_STATUSES = ['draft', 'submitted', 'approved', 'partially_approved', 'rejected', 'paid'];
const CLAIM_TRANSITIONS = {
  draft: ['submitted'],
  submitted: ['approved', 'partially_approved', 'rejected'],
  approved: ['paid'],
  partially_approved: ['paid'],
  rejected: ['submitted'],
  paid: [],
};

const canTransition = (from, to) => (CLAIM_TRANSITIONS[from] || []).includes(to);

module.exports = {
  CLAIM_STATUSES,
  CLAIM_TRANSITIONS,
  canTransition,
  computeInsuranceSplit,
  coverageStatus,
  fromCents,
  mulDivRound,
  percentToBasisPoints,
  toCents,
};
