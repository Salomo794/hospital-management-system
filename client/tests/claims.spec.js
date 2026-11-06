import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('axios', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), defaults: { headers: { common: {} } } } }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }))
import axios from 'axios'
import Claims from '../src/views/insurance/Claims.vue'

const claim = {
  id: 7, claim_number: 'CLM-1', bill_id: 3, bill_number: 'B-3', status: 'submitted', amount_claimed: 800,
  amount_approved: null, amount_paid: 0, amount_owed: 800, insurer_name: 'RAMA', patient_first_name: 'Ana',
  patient_last_name: 'Uwase', mrn: 'MRN1', events: []
}

function respond() {
  axios.get.mockImplementation(async (url) => {
    if (url === '/api/insurers') return { data: { insurers: [{ id: 1, name: 'RAMA' }] } }
    if (url === '/api/claims/summary') return { data: { by_status: { submitted: { count: 1 } } } }
    if (url === '/api/claims/report') {
      return { data: { as_of: '2026-11-06', insurers: [{ insurer_id: 1, insurer_name: 'RAMA', open_claims: 1, owed: 800,
        ageing: { '0-30': 800, '31-60': 0, '61-90': 0, '90+': 0 }, rejected_claims: 0, rejected_amount: 0 }],
      totals: { owed: 800, ageing: { '0-30': 800, '31-60': 0, '61-90': 0, '90+': 0 }, rejected_amount: 0 } } }
    }
    if (url === '/api/claims/7') return { data: claim }
    return { data: { claims: [claim], pagination: { pages: 1 } } }
  })
}

describe('Claims screen', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    Object.assign(claim, {
      status: 'submitted', amount_approved: null, amount_paid: 0, amount_owed: 800, shortfall_resolution: null
    })
    respond()
  })

  it('lists claims and shows the insurer report', async () => {
    const wrapper = mount(Claims, { global: { stubs: { 'router-link': { template: '<a><slot /></a>' } } } })
    await flushPromises()
    expect(wrapper.text()).toContain('CLM-1')
    await wrapper.find('[data-test="tab-owed"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="owed-report"]').text()).toContain('RAMA')
  })

  it('rejecting a claim needs a reason and then posts the transition', async () => {
    axios.post.mockResolvedValue({ data: {} })
    const wrapper = mount(Claims, { global: { stubs: { 'router-link': { template: '<a><slot /></a>' } } } })
    await flushPromises()
    await wrapper.find('tbody button').trigger('click')
    await flushPromises()
    await wrapper.find('[data-test="move-rejected"]').trigger('click')
    await wrapper.find('[data-test="confirm-move"]').trigger('click')
    expect(axios.post).not.toHaveBeenCalled()
    await wrapper.find('#claim-reason').setValue('Not covered')
    await wrapper.find('[data-test="confirm-move"]').trigger('click')
    await flushPromises()
    expect(axios.post).toHaveBeenCalledWith('/api/claims/7/transition', { status: 'rejected', rejection_reason: 'Not covered' })
  })

  it('records insurer installments without marking the claim paid early', async () => {
    claim.status = 'approved'
    claim.amount_approved = 80
    claim.amount_paid = 0
    claim.amount_owed = 80
    axios.post.mockResolvedValue({ data: {} })
    const wrapper = mount(Claims, { global: { stubs: { 'router-link': { template: '<a><slot /></a>' } } } })
    await flushPromises()
    await wrapper.find('tbody button').trigger('click')
    await flushPromises()
    await wrapper.find('#insurer-payment-amount').setValue('30')
    await wrapper.find('#insurer-payment-note').setValue('First transfer')
    await wrapper.find('[data-test="record-payment"]').trigger('click')
    await flushPromises()
    expect(axios.post).toHaveBeenCalledWith('/api/claims/7/payments', { amount: 30, note: 'First transfer' })
  })

  it('submits the reason when resolving a rejected claim shortfall', async () => {
    claim.status = 'rejected'
    claim.amount_approved = null
    claim.amount_paid = 0
    claim.amount_owed = 0
    claim.shortfall_resolution = null
    axios.post.mockResolvedValue({ data: {} })
    const wrapper = mount(Claims, { global: { stubs: { 'router-link': { template: '<a><slot /></a>' } } } })
    await flushPromises()
    await wrapper.find('tbody button').trigger('click')
    await flushPromises()
    await wrapper.find('#shortfall-resolution').setValue('write_off')
    await wrapper.find('#shortfall-reason').setValue('Contract adjustment')
    await wrapper.find('[data-test="confirm-shortfall"]').trigger('click')
    await flushPromises()
    expect(axios.post).toHaveBeenCalledWith('/api/claims/7/resolve-shortfall', {
      resolution: 'write_off',
      reason: 'Contract adjustment'
    })
  })
})
