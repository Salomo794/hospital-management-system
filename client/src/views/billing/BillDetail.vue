<template>
  <div class="bill-detail">
    <div v-if="loading" class="loading-state">
      <div class="spinner"></div>
      <p>Loading bill details...</p>
    </div>

    <div v-else-if="error" class="loading-state">
      <p>{{ error }}</p>
      <button class="btn btn-primary" @click="loadBill">Retry</button>
    </div>

    <template v-else-if="bill">
      <div class="detail-header">
        <button class="btn btn-sm" @click="$router.back()">&larr; Back</button>
        <div class="record-title">
          <h2>Bill {{ bill.bill_number }}</h2>
          <span class="text-muted">{{ formatDateTime(bill.created_at) }}</span>
        </div>
        <span class="badge" :class="'badge-' + getStatusColor(bill.payment_status)">{{ bill.payment_status }}</span>
        <button class="btn btn-sm btn-outline" @click="printBill"><AppIcon name="printer" :size="15" /> Print</button>
      </div>

      <div class="bill-grid">
        <div class="card">
          <div class="card-header"><h3>Patient Details</h3></div>
          <div class="card-body">
            <div class="info-row"><label>Name:</label><span>{{ bill.patient_first_name }} {{ bill.patient_last_name }}</span></div>
            <div class="info-row"><label>MRN:</label><span>{{ bill.mrn }}</span></div>
            <div class="info-row" v-if="bill.patient_phone"><label>Phone:</label><span>{{ bill.patient_phone }}</span></div>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><h3>Bill Summary</h3></div>
          <div class="card-body">
            <div class="info-row"><label>Total:</label><span>{{ formatCurrency(bill.total_amount) }}</span></div>
            <div class="info-row"><label>Discount:</label><span>-{{ formatCurrency(bill.discount) }}</span></div>
            <div class="info-row"><label>Tax:</label><span>{{ formatCurrency(bill.tax) }}</span></div>
            <div class="info-row total"><label>Net Amount:</label><span>{{ formatCurrency(bill.net_amount) }}</span></div>
            <template v-if="isInsured">
              <div class="info-row" data-test="insurer-share"><label>{{ t('insurance.insurerLabel', { name: bill.insurer_name || t('insurance.insurer') }) }}</label><span>{{ formatCurrency(bill.insurance_claim_amount) }}</span></div>
              <div class="info-row" data-test="patient-share"><label>{{ t('insurance.patientPays') }}</label><span>{{ formatCurrency(bill.patient_payable_amount) }}</span></div>
              <div class="info-row" v-if="bill.claim">
                <label>{{ t('insurance.claim') }}</label>
                <span><router-link :to="{ path: '/claims', query: { claim: bill.claim.id } }">{{ bill.claim.claim_number }}</router-link>
                  <span class="badge" :class="claimBadge(bill.claim.status)" style="margin-left:6px">{{ claimLabel(bill.claim.status) }}</span></span>
              </div>
            </template>
            <div class="info-row"><label>Paid:</label><span class="text-success">{{ formatCurrency(bill.paid_amount) }}</span></div>
            <div class="info-row"><label>{{ isInsured ? t('insurance.patientBalance') : t('insurance.balance') }}</label><span class="text-danger">{{ formatCurrency(outstandingBalance) }}</span></div>
          </div>
        </div>
      </div>

      <div class="card" style="margin-top:16px">
        <div class="card-header"><h3>Bill Items</h3></div>
        <table class="data-table">
          <thead><tr><th>Description</th><th>Category</th><th>Qty</th><th>Unit Price</th><th>Total</th><th v-if="isInsured">{{ t('insurance.insurer') }}</th></tr></thead>
          <tbody>
            <tr v-for="item in bill.items" :key="item.id">
              <td>{{ item.description }}</td>
              <td><span class="badge badge-info">{{ item.category }}</span></td>
              <td>{{ item.quantity }}</td>
              <td>{{ formatCurrency(item.unit_price) }}</td>
              <td>{{ formatCurrency(item.total) }}</td>
              <td v-if="isInsured">{{ Number(item.insurance_covered) ? t('insurance.covered') : t('insurance.notCovered') }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="card" style="margin-top:16px">
        <div class="card-header"><h3>Payment History</h3></div>
        <div class="card-body">
          <div v-if="bill.payments && bill.payments.length">
            <div v-for="p in bill.payments" :key="p.id" class="payment-item">
              <div class="payment-info">
                <strong>{{ formatCurrency(p.amount) }}</strong>
                <span>{{ paymentMethodLabel(p.payment_method) }} | {{ formatDate(p.payment_date) }}</span>
                <span v-if="p.transaction_reference" class="text-muted">Ref: {{ p.transaction_reference }}</span>
                <span v-if="Number(p.refunded_amount) > 0" class="badge badge-danger">
                  Refunded {{ formatCurrency(p.refunded_amount) }}
                </span>
                <span v-if="p.status && p.status !== 'completed'" class="badge" :class="'badge-' + (p.status === 'failed' ? 'danger' : 'warning')">
                  {{ p.status }}
                </span>
              </div>
              <button
                v-if="refundableFor(p) > 0"
                class="btn btn-sm btn-outline"
                @click="openRefundModal(p)"
              >
                Refund
              </button>
            </div>
          </div>
          <div v-else class="empty-state">
            <span class="empty-icon"><AppIcon name="receipt" :size="30" /></span>
            <p>No payments recorded yet.</p>
          </div>
        </div>
      </div>

      <div class="card" style="margin-top:16px" v-if="bill.refunds && bill.refunds.length">
        <div class="card-header"><h3>Refunds</h3></div>
        <table class="data-table">
          <thead>
            <tr><th>Refund #</th><th>Amount</th><th>Method</th><th>Reason</th><th>By</th><th>Date</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in bill.refunds" :key="r.id">
              <td>{{ r.refund_number }}</td>
              <td class="text-danger">{{ formatCurrency(r.amount) }}</td>
              <td>{{ paymentMethodLabel(r.payment_method) }}</td>
              <td>{{ r.reason }}</td>
              <td>{{ r.refunded_by_name }} {{ r.refunded_by_last_name }}</td>
              <td>{{ formatDate(r.refund_date) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="action-bar" v-if="outstandingBalance > 0 && bill.payment_status !== 'cancelled'">
        <button class="btn btn-success" @click="openPaymentModal">Record Payment</button>
      </div>

      <!-- Payment Modal -->
      <div class="modal-overlay" v-if="showPaymentModal" @click.self="showPaymentModal = false">
        <div class="modal">
          <div class="modal-header">
            <h3>Record Payment</h3>
            <button class="modal-close" @click="showPaymentModal = false">&times;</button>
          </div>
          <div class="modal-body">
            <form @submit.prevent="recordPayment">
              <div class="form-group">
                <label>Amount *</label>
                <input type="number" step="0.01" min="0.01" v-model.number="paymentForm.amount" :max="outstandingBalance" required />
              </div>
              <div class="form-group">
                <label>Payment Method *</label>
                <select v-model="paymentForm.payment_method" required>
                  <option v-for="method in paymentMethods" :key="method.value" :value="method.value">
                    {{ method.label }}
                  </option>
                </select>
              </div>
              <div class="form-group">
              <label>Transaction Reference</label>
                <input
                  v-model.trim="paymentForm.transaction_reference"
                  placeholder="Receipt, terminal, or confirmation reference"
                />
              </div>
              <div class="modal-footer">
                <button type="button" class="btn btn-secondary" @click="showPaymentModal = false">Cancel</button>
                <button type="submit" class="btn btn-success" :disabled="recordingPayment">
                  {{ recordingPayment ? 'Saving...' : 'Record Payment' }}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>

      <!-- Refund Modal -->
      <div class="modal-overlay" v-if="showRefundModal" @click.self="closeRefundModal">
        <div class="modal">
          <div class="modal-header">
            <h3>Refund Payment</h3>
            <button class="modal-close" @click="closeRefundModal">&times;</button>
          </div>
          <div class="modal-body">
            <form @submit.prevent="submitRefund">
              <p class="text-muted" style="margin-bottom:12px">
                Reversing <strong>{{ refundTarget?.payment_number }}</strong> of
                {{ formatCurrency(refundTarget?.amount) }} taken by
                {{ paymentMethodLabel(refundTarget?.payment_method) }}.
                The original payment is kept and a refund record is added.
              </p>
              <div class="form-group">
                <label>Refund Amount *</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  v-model.number="refundForm.amount"
                  :max="refundTarget ? refundableFor(refundTarget) : 0"
                  required
                />
                <small class="text-muted">Maximum refundable: {{ formatCurrency(refundTarget ? refundableFor(refundTarget) : 0) }}</small>
              </div>
              <div class="form-group">
                <label>Reason *</label>
                <textarea
                  v-model="refundForm.reason"
                  rows="2"
                  maxlength="500"
                  placeholder="Why is this being reversed? This is recorded in the audit log."
                  required
                ></textarea>
              </div>
              <div class="modal-footer">
                <button type="button" class="btn btn-secondary" @click="closeRefundModal">Cancel</button>
                <button
                  type="submit"
                  class="btn btn-danger"
                  :disabled="processingRefund || refundForm.reason.trim().length < 3"
                >
                  {{ processingRefund ? 'Processing...' : 'Confirm Refund' }}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<script>
import AppIcon from '../../components/AppIcon.vue'
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import axios from 'axios'
import { useToast } from '../../store/toast'
import { formatDate, formatDateTime, formatCurrency, getStatusColor } from '../../utils/helpers'
import { CLAIM_STATUS_BADGES } from '../../utils/insurance'
import { useI18n } from '../../i18n'
import { fetchPaymentMethods, paymentMethodLabel } from '../../utils/paymentMethods'

export default {
  components: { AppIcon },
  name: 'BillDetail',
  setup() {
    const route = useRoute()
    const toast = useToast()
    const { t } = useI18n()
    const bill = ref(null)
    const loading = ref(true)
    const error = ref('')
    const showPaymentModal = ref(false)
    const recordingPayment = ref(false)
    const paymentForm = ref({ amount: 0, payment_method: 'cash', transaction_reference: '' })
    const paymentMethods = ref([])
    const showRefundModal = ref(false)
    const processingRefund = ref(false)
    const refundTarget = ref(null)
    const refundForm = ref({ amount: 0, reason: '' })
    // On an insured bill the desk only collects the patient's share; the
    // insurer's share is settled through its claim.
    const isInsured = computed(() => !!bill.value?.insurer_id && Number(bill.value?.insurance_claim_amount) > 0)
    const outstandingBalance = computed(() => {
      if (bill.value?.patient_balance !== undefined && bill.value?.patient_balance !== null) {
        return Math.max(Number(bill.value.patient_balance) || 0, 0)
      }
      return Math.max(Number(bill.value?.net_amount || 0) - Number(bill.value?.paid_amount || 0), 0)
    })
    const claimLabel = status => t(`insurance.status.${status}`)
    const claimBadge = status => CLAIM_STATUS_BADGES[status] || 'badge-secondary'

    const loadBill = async () => {
      loading.value = true
      error.value = ''
      bill.value = null
      try {
        const { data } = await axios.get(`/api/billing/${route.params.id}`)
        bill.value = data
      } catch (e) {
        error.value = e.response?.data?.message || 'Failed to load bill details.'
        toast.error(error.value)
      } finally {
        loading.value = false
      }
    }

    const openPaymentModal = () => {
      paymentForm.value = {
        amount: outstandingBalance.value,
        payment_method: 'cash',
        transaction_reference: ''
      }
      showPaymentModal.value = true
    }

    const recordPayment = async () => {
      const amount = Number(paymentForm.value.amount)
      if (!Number.isFinite(amount) || amount <= 0 || amount > outstandingBalance.value) {
        toast.warning('Enter a positive amount within the outstanding balance.')
        return
      }
      recordingPayment.value = true
      try {
        await axios.post(`/api/billing/${route.params.id}/payments`, paymentForm.value)
        showPaymentModal.value = false
        paymentForm.value = { amount: 0, payment_method: 'cash', transaction_reference: '' }
        toast.success('Payment recorded successfully.')
        loadBill()
      } catch (e) {
        toast.error(e.response?.data?.message || 'Error recording payment')
      } finally {
        recordingPayment.value = false
      }
    }

    const printBill = () => {
      window.print()
    }

    // Only settled money can be given back, and only what is left of it.
    const refundableFor = (payment) => {
      if (!payment) return 0
      if (payment.status && payment.status !== 'completed') return 0
      const amount = Number(payment.amount || 0)
      const refunded = Number(payment.refunded_amount || 0)
      return Math.max(Number((amount - refunded).toFixed(2)), 0)
    }

    const openRefundModal = (payment) => {
      refundTarget.value = payment
      refundForm.value = { amount: refundableFor(payment), reason: '' }
      showRefundModal.value = true
    }

    const closeRefundModal = () => {
      showRefundModal.value = false
      refundTarget.value = null
      refundForm.value = { amount: 0, reason: '' }
    }

    const submitRefund = async () => {
      const amount = Number(refundForm.value.amount)
      const max = refundableFor(refundTarget.value)
      if (!Number.isFinite(amount) || amount <= 0 || amount > max) {
        toast.warning(`Enter an amount between 0.01 and ${max}.`)
        return
      }
      if (refundForm.value.reason.trim().length < 3) {
        toast.warning('A reason is required so the reversal can be explained later.')
        return
      }
      processingRefund.value = true
      try {
        const { data } = await axios.post(
          `/api/billing/payments/${refundTarget.value.id}/refund`,
          { amount, reason: refundForm.value.reason.trim() }
        )
        toast.success(`Refund ${data.refund.refund_number} recorded.`)
        closeRefundModal()
        loadBill()
      } catch (e) {
        toast.error(e.response?.data?.message || 'Error recording refund')
      } finally {
        processingRefund.value = false
      }
    }

    onMounted(() => {
      loadBill()
      fetchPaymentMethods().then(methods => { paymentMethods.value = methods })
    })
    watch(() => route.params.id, loadBill)
    return {
      bill, loading, error, showPaymentModal, recordingPayment, paymentForm, paymentMethods,
      isInsured, claimLabel, claimBadge, outstandingBalance, loadBill, openPaymentModal, recordPayment, printBill, paymentMethodLabel, t,
      showRefundModal, processingRefund, refundTarget, refundForm,
      refundableFor, openRefundModal, closeRefundModal, submitRefund,
      formatDate, formatDateTime, formatCurrency, getStatusColor
    }
  }
}
</script>

<style scoped>
.detail-header { display: flex; align-items: center; gap: 20px; margin-bottom: 24px; }
.record-title { flex: 1; }
.text-muted { color: var(--text-subtle); font-size: 12px; }
.bill-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.info-row { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid var(--gray-100); font-size: 14px; }
.info-row label { color: var(--text-muted); }
.info-row span { font-weight: 500; }
.info-row.total { border-bottom: none; font-weight: 700; font-size: 16px; }
.payment-item { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid var(--gray-100); }
.payment-info { display: flex; gap: 16px; align-items: center; font-size: 14px; }
.action-bar { margin-top: 20px; display: flex; justify-content: flex-end; }
.modal-close { background: none; border: none; font-size: 24px; cursor: pointer; color: var(--text-muted); }

.btn-outline { border: 1px solid var(--gray-200); background: var(--white); color: var(--gray-600); }
.btn-outline:hover { background: var(--gray-50); border-color: var(--gray-300); }

.empty-state { text-align: center; padding: 32px 16px; color: var(--text-subtle); }
.empty-icon { font-size: 32px; display: block; margin-bottom: 8px; }

/* Explains that the money has not arrived yet, so it is never mistaken for a
   confirmation that it has. */
.notice {
  background: var(--warning-bg);
    border: 1px solid var(--warning);
    border-left: 4px solid var(--warning-fg);
  border-radius: 6px;
  padding: 12px 14px;
  margin-bottom: 16px;
  font-size: 13px;
  color: var(--warning-fg);
  line-height: 1.5;
}

.radio-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: var(--gray-700);
  font-weight: 400;
  margin-bottom: 6px;
  cursor: pointer;
}

.loading-state { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 80px 20px; color: var(--text-muted); }
.spinner { width: 40px; height: 40px; border: 4px solid var(--gray-200); border-top-color: var(--primary); border-radius: 50%; animation: spin 0.8s linear infinite; margin-bottom: 16px; }
@keyframes spin { to { transform: rotate(360deg); } }

@media (max-width: 768px) {
  .bill-grid { grid-template-columns: 1fr; }
  .detail-header { flex-wrap: wrap; gap: 12px; }
  .action-bar { flex-direction: column; }
  .action-bar .btn { width: 100%; }
  .payment-info { flex-direction: column; gap: 4px; align-items: flex-start; }
}
@media print { .detail-header .btn, .action-bar { display: none; } .modal-overlay { display: none !important; } }
</style>
