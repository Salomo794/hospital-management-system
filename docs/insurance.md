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

`paid` is final. Every change is recorded in the claim history and the audit log. Draft claims for one insurer can
be downloaded as a CSV batch (PDF export is not built).

## Insurers owe us

The second tab of the claims screen shows, per insurer, what is still owed, aged 0-30, 31-60, 61-90 and 90+ days
from the day the claim was sent, plus rejected claims. The dashboard shows the number of claims waiting on
insurers and the amount.

What counts as owed: submitted claims owe the whole amount claimed; approved or partly approved claims owe the
approved amount not yet paid. Drafts are not sent, rejected claims are disputed, paid claims are settled.

## Things to know

- If an insurer approves less than claimed, or rejects a claim, the shortfall stays open on the bill. An admin
  or receptionist can resolve it explicitly: write it off (with a reason) or move it to the patient, which raises the
  patient's share on the bill. The bill is never changed once fully settled. Recorded in claim history and audit log.
- Existing "unpaid bills" totals include the insurer's share that has not been paid yet.
