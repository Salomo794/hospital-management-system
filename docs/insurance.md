# Medical insurance

How the hospital bills an insurer, tracks the claim, and chases the money.

## Setting up insurers (administrator)

Open **Insurers**. A fresh or upgraded database contains example insurers (RAMA/RSSB, Mutuelle de Santé, MMI,
Radiant, Sanlam, Prime). They are **inactive** and marked `EXAMPLE VALUES ONLY`: the coverage percentages are
placeholders. For each insurer you really work with:

1. Confirm the real coverage and any fixed co-pay with the insurer.
2. Edit the percentage, co-pay and contact details.
3. Switch it **Active**. Only active insurers can be chosen for patients or billed.

An insurer that patients, bills or claims already use cannot be deleted; deactivate it instead.

## Patients

Registration and the patient edit form have an **Insurer** dropdown, **member number**, **policy holder** and
**cover expiry date**. Existing patients whose free-text provider matches an insurer's name or code are linked
automatically when the database is upgraded; the rest keep their text and can be linked by hand.

## Billing

When a patient with valid cover is chosen on a new bill, the form shows who covers them. The desk can untick
**Bill the insurer** to make the bill self-pay, or untick **Insured** on single items the insurer does not cover.
If the cover is expired, the insurer inactive, or the patient has no linked insurer, a warning says insurance
will not be applied and the patient pays everything.

The split:

- Discount and tax are spread across covered and uncovered items in proportion.
- The insurer pays `coverage %` of the covered part, never more than the covered part minus the insurer's fixed
  co-pay, if one is set.
- The patient pays the rest. The two shares always add up to the bill to the cent.
- All money is calculated in whole cents with half-up rounding, never floating point.

The split is stored on the bill (`insurance_claim_amount`, `patient_payable_amount`) and shown on the bill page, the
printed bill and the patient portal.

## Payments

Desk and portal payments only settle the **patient's share**. The insurer's share is settled when its claim is
marked paid. The `insurance` payment method cannot be used by hand on an insured bill. The bill stays *partial*
until the insurer pays.

## Claims

Creating an insured bill creates a **draft claim**. Claims are worked by administrators and receptionists on the
**Insurance Claims** screen:

| From | To |
| --- | --- |
| draft | submitted |
| submitted | approved, partially approved (with amount), rejected (with reason) |
| approved / partially approved | paid (records the insurer's payment on the bill) |
| rejected | submitted (to send it again) |

Insurer payments can be recorded in installments; the approved balance remains outstanding until it is fully
received. `paid` is final only after that balance reaches zero. Every change is recorded in the claim history and
the audit log. Draft claims for one insurer can be downloaded as a CSV or PDF batch for one insurer at a time.

## Insurers owe us

The second tab of the claims screen shows, per insurer, what is still owed, aged 0-30, 31-60, 61-90 and 90+ days
from the day the claim was sent, plus rejected claims. The dashboard shows the number of claims waiting on
insurers and the amount.

What counts as owed: submitted claims owe the whole amount claimed; approved or partly approved claims owe the
approved amount not yet paid. A legacy claim marked paid with an approved balance still outstanding remains in the
ageing report until that balance is collected. Drafts are not sent and rejected claims are disputed.

## Things to know

- If an insurer approves less than claimed, or rejects a claim, its shortfall stays unresolved until an admin or
  receptionist explicitly assigns it to the patient or writes it off, with a reason. Assigning it to the patient
  raises the patient's share; writing it off records a bill adjustment without changing the original net amount.
  A shortfall cannot be resolved until any approved amount has been fully collected, or after the bill is settled.
  Resolved claims cannot be resubmitted. Each decision appears in claim history and the audit log.
- Existing "unpaid bills" totals include the insurer's share that has not been paid yet.

## Rwanda setup and external requirements

RSSB/RAMA, Mutuelle de Santé and private insurer examples are seeded inactive with placeholder percentages. Before
activating any insurer, obtain and confirm its current plan-specific coverage rules, co-pay, excluded services,
member validation process, claim forms, and submission requirements from that insurer. Do not rely on the example
values as Rwanda-wide policy.

The claims module tracks claims and exports batches; it does not connect to insurer systems or submit claims
automatically. Any electronic submission needs the insurer's approved integration contract, technical
specification, credentials, and permission to process patient data.
