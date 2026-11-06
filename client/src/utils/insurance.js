// Turns the patient form's insurance fields into what the API expects: an empty
// insurer or expiry date is sent as null (not an empty string), and the member
// and policy-holder fields are dropped when no insurer is chosen.
export function withInsurancePayload(form) {
  const insurerId = form.insurer_id ? Number(form.insurer_id) : null
  return {
    ...form,
    insurer_id: insurerId,
    insurance_policy_holder: insurerId ? (form.insurance_policy_holder || '') : '',
    insurance_expiry_date: insurerId && form.insurance_expiry_date ? form.insurance_expiry_date : null
  }
}

// Money display helper for split amounts coming back from the API as numbers or strings.
export function asNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

export const CLAIM_STATUS_LABELS = {
  draft: 'Draft',
  submitted: 'Submitted',
  approved: 'Approved',
  partially_approved: 'Partly approved',
  rejected: 'Rejected',
  paid: 'Paid'
}

export const CLAIM_STATUS_BADGES = {
  draft: 'badge-secondary',
  submitted: 'badge-info',
  approved: 'badge-success',
  partially_approved: 'badge-warning',
  rejected: 'badge-danger',
  paid: 'badge-success'
}

// Which statuses a claim can move to next. Mirrors the server's rules, which
// remain the authority; this only decides which buttons to show.
export const CLAIM_NEXT_STATUSES = {
  draft: ['submitted'],
  submitted: ['approved', 'partially_approved', 'rejected'],
  approved: ['paid'],
  partially_approved: ['paid'],
  rejected: ['submitted'],
  paid: []
}
