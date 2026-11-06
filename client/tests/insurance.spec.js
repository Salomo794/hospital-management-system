import { describe, expect, it } from 'vitest'
import {
  CLAIM_NEXT_STATUSES, CLAIM_STATUS_BADGES, CLAIM_STATUS_LABELS, asNumber, withInsurancePayload
} from '../src/utils/insurance'
import { messages } from '../src/i18n/messages'

describe('withInsurancePayload', () => {
  it('sends null for an empty insurer and clears the policy fields', () => {
    const payload = withInsurancePayload({
      insurer_id: '', insurance_policy_holder: 'Someone', insurance_expiry_date: '2030-01-01', insurance_provider: 'Old'
    })
    expect(payload.insurer_id).toBeNull()
    expect(payload.insurance_policy_holder).toBe('')
    expect(payload.insurance_expiry_date).toBeNull()
    expect(payload.insurance_provider).toBe('Old')
  })

  it('converts the insurer id to a number and keeps the policy fields', () => {
    const payload = withInsurancePayload({
      insurer_id: '4', insurance_policy_holder: 'Parent', insurance_expiry_date: '2030-01-01'
    })
    expect(payload.insurer_id).toBe(4)
    expect(payload.insurance_policy_holder).toBe('Parent')
    expect(payload.insurance_expiry_date).toBe('2030-01-01')
  })

  it('sends null when the insurer is set but no expiry date was entered', () => {
    expect(withInsurancePayload({ insurer_id: 2, insurance_expiry_date: '' }).insurance_expiry_date).toBeNull()
  })
})

describe('claim statuses', () => {
  it('has a label and badge for every status and only allows forward moves', () => {
    for (const status of Object.keys(CLAIM_STATUS_LABELS)) {
      expect(CLAIM_STATUS_BADGES[status]).toBeTruthy()
      expect(CLAIM_NEXT_STATUSES[status]).toBeDefined()
    }
    expect(CLAIM_NEXT_STATUSES.draft).toEqual(['submitted'])
    expect(CLAIM_NEXT_STATUSES.submitted).toEqual(['approved', 'partially_approved', 'rejected'])
    expect(CLAIM_NEXT_STATUSES.rejected).toEqual(['submitted'])
    expect(CLAIM_NEXT_STATUSES.paid).toEqual([])
  })

  it('asNumber never returns NaN', () => {
    expect(asNumber('12.5')).toBe(12.5)
    expect(asNumber('abc')).toBe(0)
    expect(asNumber(undefined)).toBe(0)
  })
})

describe('insurance strings', () => {
  it('exist in every language', () => {
    for (const lang of ['en', 'fr', 'rw']) {
      for (const key of ['nav.claims', 'nav.insurers', 'page.claims', 'page.insurers', 'kpi.claims', 'kpi.claims.caption', 'kpi.claims.amount']) {
        expect(messages[lang][key], `${lang} ${key}`).toBeTruthy()
      }
    }
  })
})
