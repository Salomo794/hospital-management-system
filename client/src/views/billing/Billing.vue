<template>
  <div class="billing-page">
    <div class="page-header">
      <div class="search-filters">
        <select v-model="statusFilter" @change="page = 1; loadBills()">
          <option value="">All Status</option>
          <option value="pending">Pending</option>
          <option value="partial">Partial</option>
          <option value="paid">Paid</option>
        </select>
        <input type="date" v-model="fromDate" @change="page = 1; loadBills()" />
        <input type="date" v-model="toDate" @change="page = 1; loadBills()" />
      </div>
      <div class="page-header-actions">
        <button class="btn btn-secondary" :disabled="exporting" @click="exportBills">
          {{ exporting ? 'Exporting...' : 'Export CSV' }}
        </button>
        <button class="btn btn-primary" @click="openNewBillModal">+ New Bill</button>
      </div>
    </div>

    <div class="billing-stats">
      <div class="stat-card stat-pending">
        <div class="stat-value">{{ formatCurrency(totalPending) }}</div>
        <div class="stat-label">Total Pending</div>
      </div>
      <div class="stat-card stat-collected">
        <div class="stat-value">{{ formatCurrency(totalCollectedToday) }}</div>
        <div class="stat-label">Collected Today</div>
      </div>
      <div class="stat-card stat-unpaid">
        <div class="stat-value">{{ unpaidCount }}</div>
        <div class="stat-label">Unpaid Bills</div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h3>Bills ({{ total }})</h3>
      </div>

      <div v-if="loading" class="loading-state">
        <div class="spinner"></div>
        <span>Loading bills...</span>
      </div>

      <template v-else>
        <table class="data-table" v-if="bills.length > 0">
          <thead>
            <tr>
              <th>Bill #</th>
              <th>Date</th>
              <th>Patient</th>
              <th>Total</th>
              <th>Paid</th>
              <th>Balance</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="b in bills" :key="b.id">
              <td class="text-mono">{{ b.bill_number }}</td>
              <td>{{ formatDate(b.created_at) }}</td>
              <td>{{ b.patient_first_name }} {{ b.patient_last_name }}</td>
              <td>{{ formatCurrency(b.net_amount) }}</td>
              <td>{{ formatCurrency(b.paid_amount) }}</td>
              <td class="text-danger">{{ formatCurrency(parseFloat(b.net_amount) - parseFloat(b.paid_amount)) }}</td>
              <td>
                <span class="badge" :class="'badge-' + getStatusColor(b.payment_status)">
                  {{ b.payment_status }}
                </span>
              </td>
              <td>
                <router-link :to="`/billing/${b.id}`" class="btn btn-sm btn-outline">View</router-link>
              </td>
            </tr>
          </tbody>
        </table>

        <div v-else class="empty-state">
          <div class="empty-icon"><AppIcon name="receipt" :size="30" /></div>
          <h4>No bills found</h4>
          <p>No bills match your current filters. Try adjusting the filters or create a new bill.</p>
        </div>
      </template>
      <div class="pagination" v-if="total > limit">
        <button class="btn btn-sm" :disabled="page <= 1" @click="page--; loadBills()">Previous</button>
        <span>Page {{ page }} of {{ Math.ceil(total / limit) }}</span>
        <button class="btn btn-sm" :disabled="page >= Math.ceil(total / limit)" @click="page++; loadBills()">Next</button>
      </div>
    </div>

    <div class="modal-overlay" v-if="showBillModal" @click.self="closeModal">
      <div class="modal">
        <div class="modal-header">
          <h3>New Bill</h3>
          <button class="modal-close" @click="closeModal">&times;</button>
        </div>

        <div class="modal-body">
          <div class="form-group">
            <label>Patient</label>
            <div class="patient-search">
              <input
                v-model="billForm.patientSearch"
                @input="searchPatients"
                type="text"
                placeholder="Search patient by name..."
              />
              <div class="search-results" v-if="patientResults.length > 0 && billForm.patientSearch">
                <div
                  class="search-result-item"
                  v-for="p in patientResults"
                  :key="p.id"
                  @click="selectPatient(p)"
                >
                  {{ p.first_name }} {{ p.last_name }} — {{ p.phone || '' }}
                </div>
              </div>
              <div class="selected-patient" v-if="billForm.patient_id">
                <span>Selected: {{ billForm.patientFirst }} {{ billForm.patientLast }}</span>
                <button class="btn-clear" @click="clearPatient">&times;</button>
              </div>
            </div>
          </div>

          <div v-if="coverage && billForm.patient_id" class="coverage-banner" :class="`coverage-${coverage.status}`" data-test="coverage-banner">
            <template v-if="coverage.status === 'valid'">
              <strong>{{ coverage.insurer.name }}</strong> {{ t('insurance.covers', { percent: Number(coverage.insurer.coverage_percent) }) }}
              <span v-if="coverage.member_number"> &middot; {{ t('insurance.member', { number: coverage.member_number }) }}</span>
              <span v-if="coverage.expiry_date"> &middot; {{ t('insurance.validUntil', { date: coverage.expiry_date }) }}</span>
              <label class="apply-insurance">
                <input type="checkbox" v-model="billForm.apply_insurance" data-test="apply-insurance" /> {{ t('insurance.billInsurer') }}
              </label>
            </template>
            <template v-else-if="coverage.status !== 'none'">
              <strong>{{ t('insurance.coverageNotApplied') }}</strong> {{ coverageWarning }} {{ t('insurance.patientPaysFull') }}
            </template>
          </div>

          <div class="form-group">
            <label>Bill Items</label>
            <div class="bill-items">
              <div class="bill-item" v-for="(item, index) in billForm.items" :key="index">
                <input v-model="item.description" type="text" placeholder="Description" class="input-desc" required />
                <select v-model="item.category">
                  <option value="consultation">Consultation</option>
                  <option value="medicine">Medicine</option>
                  <option value="lab_test">Lab Test</option>
                  <option value="procedure">Procedure</option>
                  <option value="room">Room</option>
                  <option value="other">Other</option>
                </select>
                <input v-model.number="item.quantity" type="number" min="1" placeholder="Qty" class="input-num" />
                <input v-model.number="item.unit_price" type="number" min="0" step="0.01" placeholder="Unit Price" class="input-price" required />
                <label v-if="insuranceApplies" class="item-covered" :title="t('insurance.itemNotCovered')">
                  <input type="checkbox" v-model="item.insurance_covered" /> {{ t('insurance.covered') }}
                </label>
                <button class="btn-remove" @click="removeItem(index)" :disabled="billForm.items.length <= 1">&times;</button>
              </div>
            </div>
            <button class="btn btn-sm btn-outline btn-add-item" @click="addItem">+ {{ t('insurance.addItem') }}</button>
          </div>

          <div class="totals-row">
            <div class="form-group">
              <label>Discount</label>
              <input v-model.number="billForm.discount" type="number" min="0" step="0.01" placeholder="0.00" />
            </div>
            <div class="totals-display">
              <div class="total-line">
                <span>{{ t('insurance.subtotal') }}</span>
                <span>{{ formatCurrency(subtotal) }}</span>
              </div>
              <div class="total-line">
                <span>{{ t('insurance.discount') }}</span>
                <span class="text-danger">-{{ formatCurrency(billForm.discount || 0) }}</span>
              </div>
              <div class="total-line">
                <span>{{ t('insurance.tax') }}</span>
                <span>{{ formatCurrency(taxAmount) }}</span>
              </div>
              <div class="total-line total-net">
                <span>{{ t('insurance.netAmount') }}</span>
                <span>{{ formatCurrency(netAmount) }}</span>
              </div>
              <template v-if="preview && preview.insurance_applied">
                <div class="total-line" data-test="insurer-share">
                  <span>{{ t('insurance.insurerPays', { name: preview.insurer.name }) }}</span>
                  <span>{{ formatCurrency(preview.insurer_share) }}</span>
                </div>
                <div class="total-line total-net" data-test="patient-share">
                  <span>{{ t('insurance.patientPays') }}</span>
                  <span>{{ formatCurrency(preview.patient_share) }}</span>
                </div>
              </template>
            </div>
          </div>

          <div class="form-row">
            <div class="form-group">
              <label>Payment Method</label>
              <select v-model="billForm.payment_method">
                <option v-for="method in paymentMethods" :key="method.value" :value="method.value">
                  {{ method.label }}
                </option>
              </select>
            </div>
            <div class="form-group">
              <label>Due Date</label>
              <input v-model="billForm.due_date" type="date" />
            </div>
          </div>

          <div class="form-group">
            <label>Notes</label>
            <textarea v-model="billForm.notes" rows="3" placeholder="Additional notes..."></textarea>
          </div>
        </div>

        <div class="modal-footer">
          <button class="btn btn-outline" @click="closeModal">Cancel</button>
          <button class="btn btn-primary" @click="submitBill" :disabled="submitting || !billForm.patient_id">
            {{ submitting ? 'Creating...' : 'Create Bill' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import AppIcon from '../../components/AppIcon.vue'
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import axios from 'axios'
import { formatDate, formatCurrency, getStatusColor } from '../../utils/helpers'
import { fetchPaymentMethods } from '../../utils/paymentMethods'
import { useToast } from '../../store/toast'
import { useI18n } from '../../i18n'

export default {
  components: { AppIcon },
  name: 'Billing',
  setup() {
    const toast = useToast()
    const { t } = useI18n()

    const bills = ref([])
    const total = ref(0)
    const page = ref(1)
    const limit = ref(20)
    const summary = ref({ unpaid_count: 0, pending_amount: 0, collected_today: 0 })
    const loading = ref(false)
    const exporting = ref(false)
    const statusFilter = ref('')
    const fromDate = ref('')
    const toDate = ref('')

    const showBillModal = ref(false)
    const submitting = ref(false)
    const patientResults = ref([])
    const paymentMethods = ref([])

    const loadPaymentMethods = async () => {
      paymentMethods.value = await fetchPaymentMethods()
    }

    const billForm = reactive({
      patient_id: null,
      patientFirst: '',
      patientLast: '',
      patientSearch: '',
      items: [{ description: '', category: 'consultation', quantity: 1, unit_price: 0, insurance_covered: true }],
      discount: 0,
      apply_insurance: true,
      payment_method: 'cash',
      due_date: '',
      notes: ''
    })

    const finiteNonNegative = (value) => {
      const number = Number(value)
      return Number.isFinite(number) && number >= 0 ? number : 0
    }
    const subtotal = computed(() =>
      billForm.items.reduce((sum, item) => sum + (finiteNonNegative(item.quantity) * finiteNonNegative(item.unit_price)), 0)
    )
    const taxAmount = computed(() => Math.max(0, (subtotal.value - finiteNonNegative(billForm.discount)) * 0.10))
    const netAmount = computed(() => Math.max(0, subtotal.value - finiteNonNegative(billForm.discount) + taxAmount.value))

    const totalPending = computed(() => Number(summary.value.pending_amount) || 0)
    const totalCollectedToday = computed(() => Number(summary.value.collected_today) || 0)
    const unpaidCount = computed(() => Number(summary.value.unpaid_count) || 0)

    let searchTimeout = null
    let patientSearchRequest = 0
    const searchPatients = () => {
      clearTimeout(searchTimeout)
      if (!billForm.patientSearch || billForm.patientSearch.length < 2) {
        patientSearchRequest += 1
        patientResults.value = []
        return
      }
      const requestId = ++patientSearchRequest
      const query = billForm.patientSearch
      searchTimeout = setTimeout(async () => {
        try {
          const { data } = await axios.get('/api/patients', { params: { search: query } })
          if (requestId === patientSearchRequest && billForm.patientSearch === query) {
            patientResults.value = data.patients || (Array.isArray(data) ? data : [])
          }
        } catch {
          if (requestId === patientSearchRequest) patientResults.value = []
        }
      }, 300)
    }

    // Insurance: look up the patient's cover when they are chosen, then ask the
    // server to work out the split as the bill changes. The server stays the
    // authority; this is only so the desk sees the patient's share up front.
    const coverage = ref(null)
    const preview = ref(null)
    let coverageRequest = 0
    let previewRequest = 0
    let previewTimer = null
    const insuranceApplies = computed(() => coverage.value?.status === 'valid' && billForm.apply_insurance)
    const coverageWarning = computed(() => {
      if (coverage.value?.status === 'expired') {
        return t('insurance.coverageExpired', { date: coverage.value.expiry_date })
      }
      if (coverage.value?.status === 'inactive') {
        return t('insurance.coverageInactive', { name: coverage.value.insurer?.name || t('insurance.fieldInsurer') })
      }
      return t('insurance.coverageUnlinked', { name: coverage.value?.insurance_provider || t('insurance.fieldInsurer') })
    })

    const loadCoverage = async (patientId) => {
      const requestId = ++coverageRequest
      coverage.value = null
      preview.value = null
      if (!patientId) return
      try {
        const { data } = await axios.get(`/api/billing/coverage/${patientId}`)
        if (requestId === coverageRequest) coverage.value = data
      } catch {
        // Without cover details the bill is simply created as self-pay by the server's own check.
        if (requestId === coverageRequest) coverage.value = null
      }
    }

    const refreshPreview = () => {
      clearTimeout(previewTimer)
      if (!billForm.patient_id || coverage.value?.status !== 'valid') {
        preview.value = null
        return
      }
      previewTimer = setTimeout(async () => {
        const requestId = ++previewRequest
        try {
          const { data } = await axios.post('/api/billing/preview', {
            patient_id: billForm.patient_id,
            apply_insurance: billForm.apply_insurance,
            discount: finiteNonNegative(billForm.discount),
            tax: taxAmount.value,
            items: billForm.items.map(i => ({
              description: i.description || 'Item',
              category: i.category,
              quantity: Number(i.quantity) || 0,
              unit_price: Number(i.unit_price) || 0,
              insurance_covered: i.insurance_covered !== false
            }))
          })
          if (requestId === previewRequest) preview.value = data
        } catch {
          if (requestId === previewRequest) preview.value = null
        }
      }, 300)
    }

    watch(
      () => [billForm.patient_id, billForm.apply_insurance, billForm.discount, coverage.value?.status,
        billForm.items.map(i => [i.quantity, i.unit_price, i.category, i.insurance_covered].join('|')).join(';')],
      refreshPreview
    )
    watch(() => billForm.patient_id, loadCoverage)
    onBeforeUnmount(() => clearTimeout(previewTimer))

    const selectPatient = (p) => {
      billForm.patient_id = p.id
      billForm.patientFirst = p.first_name
      billForm.patientLast = p.last_name
      billForm.patientSearch = `${p.first_name} ${p.last_name}`
      patientResults.value = []
    }

    const clearPatient = () => {
      billForm.patient_id = null
      billForm.patientFirst = ''
      billForm.patientLast = ''
      billForm.patientSearch = ''
      patientResults.value = []
    }

    const addItem = () => {
      billForm.items.push({ description: '', category: 'consultation', quantity: 1, unit_price: 0, insurance_covered: true })
    }

    const removeItem = (index) => {
      if (billForm.items.length > 1) {
        billForm.items.splice(index, 1)
      }
    }

    const openNewBillModal = () => {
      billForm.patient_id = null
      billForm.patientFirst = ''
      billForm.patientLast = ''
      billForm.patientSearch = ''
      billForm.items = [{ description: '', category: 'consultation', quantity: 1, unit_price: 0, insurance_covered: true }]
      billForm.apply_insurance = true
      billForm.discount = 0
      billForm.payment_method = 'cash'
      billForm.due_date = ''
      billForm.notes = ''
      patientResults.value = []
      showBillModal.value = true
    }

    const closeModal = () => {
      showBillModal.value = false
    }

    const submitBill = async () => {
      if (!billForm.patient_id) {
        toast.error('Please select a patient')
        return
      }
      const invalidItem = billForm.items.find(item => {
        const quantity = Number(item.quantity)
        const unitPrice = Number(item.unit_price)
        return !String(item.description || '').trim() || !String(item.category || '').trim() ||
          !Number.isInteger(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0
      })
      if (invalidItem) {
        toast.error('Complete every bill item with a description, category, positive quantity, and non-negative price.')
        return
      }
      const subtotalValue = subtotal.value
      const discountValue = finiteNonNegative(billForm.discount)
      if (discountValue > subtotalValue) {
        toast.error('Discount cannot exceed the subtotal.')
        return
      }
      submitting.value = true
      try {
        await axios.post('/api/billing', {
          patient_id: billForm.patient_id,
          items: billForm.items.map(i => ({
            description: i.description,
            category: i.category,
            quantity: Number(i.quantity),
            unit_price: Number(i.unit_price),
            insurance_covered: i.insurance_covered !== false
          })),
          apply_insurance: insuranceApplies.value,
          discount: discountValue,
          tax: taxAmount.value,
          payment_method: billForm.payment_method,
          due_date: billForm.due_date || null,
          notes: billForm.notes
        })
        toast.success('Bill created successfully')
        closeModal()
        loadBills()
      } catch (err) {
        toast.error(err.response?.data?.message || 'Failed to create bill')
      } finally {
        submitting.value = false
      }
    }

    let billsRequestId = 0
    // Downloads the filtered list as a CSV. It goes through axios rather than a
    // plain link so the sign-in token is attached; the server also writes an
    // audit row for every export.
    const exportBills = async () => {
      exporting.value = true
      try {
        const params = {}
        if (statusFilter.value) params.status = statusFilter.value
        if (fromDate.value) params.from_date = fromDate.value
        if (toDate.value) params.to_date = toDate.value
        const response = await axios.get('/api/billing/export.csv', { params, responseType: 'blob' })
        const url = URL.createObjectURL(response.data)
        const link = document.createElement('a')
        link.href = url
        link.download = `bills-${new Date().toISOString().slice(0, 10)}.csv`
        document.body.appendChild(link)
        link.click()
        link.remove()
        URL.revokeObjectURL(url)
      } catch (error) {
        // A blob response hides the JSON error body, so say something general
        // unless the server's limit message can be read.
        let message = 'Failed to export bills'
        try {
          const text = await error.response?.data?.text?.()
          if (text) message = JSON.parse(text).message || message
        } catch { /* keep the general message */ }
        toast.error(message)
      } finally {
        exporting.value = false
      }
    }

    const loadBills = async () => {
      const requestId = ++billsRequestId
      loading.value = true
      try {
        const params = { page: page.value, limit: limit.value }
        if (statusFilter.value) params.status = statusFilter.value
        if (fromDate.value) params.from_date = fromDate.value
        if (toDate.value) params.to_date = toDate.value
        const [billResponse, summaryResponse] = await Promise.all([
          axios.get('/api/billing', { params }),
          axios.get('/api/billing/summary')
        ])
        if (requestId !== billsRequestId) return
        bills.value = billResponse.data.bills
        total.value = billResponse.data.total
        summary.value = summaryResponse.data
      } catch {
        toast.error('Failed to load bills')
      } finally {
        if (requestId === billsRequestId) loading.value = false
      }
    }

    onMounted(() => {
      loadBills()
      loadPaymentMethods()
    })

    return {
      bills,
      total,
      page,
      limit,
      loading,
      exporting,
      exportBills,
      statusFilter,
      fromDate,
      toDate,
      totalPending,
      totalCollectedToday,
      unpaidCount,
      showBillModal,
      submitting,
      billForm,
      coverage,
      preview,
      insuranceApplies,
      coverageWarning,
      t,
      patientResults,
      paymentMethods,
      subtotal,
      taxAmount,
      netAmount,
      searchPatients,
      selectPatient,
      clearPatient,
      addItem,
      removeItem,
      openNewBillModal,
      closeModal,
      submitBill,
      loadBills,
      formatDate,
      formatCurrency,
      getStatusColor
    }
  }
}
</script>

<style scoped>
.billing-page {
  padding: 24px;
}

.page-header {
  display: flex;
  justify-content: space-between;
  margin-bottom: 20px;
  align-items: center;
  gap: 16px;
}

.search-filters {
  display: flex;
  gap: 12px;
}

.search-filters select,
.search-filters input {
  padding: 10px 12px;
  border: 1px solid var(--gray-200);
  border-radius: 8px;
  font-size: 14px;
}

.billing-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16px;
  margin-bottom: 20px;
}

.stat-card {
  background: var(--white);
  padding: 20px;
  border-radius: 12px;
  text-align: center;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.stat-pending .stat-value { color: var(--danger-fg); }
.stat-collected .stat-value { color: var(--success-fg); }
.stat-unpaid .stat-value { color: var(--warning-fg); }

.stat-value {
  font-size: 24px;
  font-weight: 700;
}

.stat-label {
  font-size: 13px;
  color: var(--text-muted);
  margin-top: 4px;
}

.text-danger { color: var(--danger-fg); }
.text-success { color: var(--success-fg); }
.text-mono { font-family: monospace; font-size: 13px; }
.text-muted { color: var(--text-subtle); text-align: center; padding: 20px; }

.card {
  background: var(--white);
  border-radius: 12px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
  overflow: hidden;
}

.card-header {
  padding: 16px 20px;
  border-bottom: 1px solid var(--gray-200);
}

.card-header h3 {
  margin: 0;
  font-size: 16px;
}

.loading-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 48px;
  color: var(--text-muted);
}

.spinner {
  width: 24px;
  height: 24px;
  border: 3px solid var(--gray-200);
  border-top-color: var(--primary);
  border-radius: 50%;
  animation: spin 0.6s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.data-table {
  width: 100%;
  border-collapse: collapse;
}

.data-table th,
.data-table td {
  padding: 12px 16px;
  text-align: left;
  border-bottom: 1px solid var(--gray-100);
  font-size: 14px;
}

.data-table th {
  background: var(--gray-50);
  font-weight: 600;
  color: var(--gray-600);
}

.badge {
  padding: 4px 10px;
  border-radius: 12px;
  font-size: 12px;
  font-weight: 600;
  text-transform: capitalize;
}

.badge-success { background: var(--success-bg); color: var(--success-fg); }
.badge-warning { background: var(--warning-bg); color: var(--warning-fg); }
.badge-danger { background: var(--danger-bg); color: var(--danger-fg); }
.badge-info { background: var(--info-bg); color: var(--info-fg); }
.badge-gray { background: var(--gray-100); color: var(--gray-600); }

.btn {
  padding: 8px 16px;
  border: none;
  border-radius: 8px;
  cursor: pointer;
  font-size: 14px;
  font-weight: 500;
  transition: all 0.15s;
}

.btn-primary {
  background: #0d9488;
  color: white;
}

.btn-primary:hover { background: #0f766e; }
.btn-primary:disabled { background: #5eead4; cursor: not-allowed; }

.btn-outline {
  background: transparent;
  border: 1px solid var(--gray-200);
  color: var(--gray-600);
}

.btn-outline:hover { background: var(--gray-50); }

.btn-sm { padding: 6px 12px; font-size: 13px; }

.empty-state {
  text-align: center;
  padding: 48px 24px;
  color: var(--text-muted);
}

.empty-icon {
  font-size: 48px;
  margin-bottom: 12px;
}

.empty-state h4 {
  margin: 0 0 8px;
  color: var(--gray-700);
}

.empty-state p {
  margin: 0;
  font-size: 14px;
}

.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.modal {
  background: var(--white);
  border-radius: 16px;
  width: 100%;
  max-width: 720px;
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.2);
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 20px 24px;
  border-bottom: 1px solid var(--gray-200);
}

.modal-header h3 { margin: 0; }

.modal-close {
  background: none;
  border: none;
  font-size: 24px;
  cursor: pointer;
  color: var(--text-muted);
  padding: 0 4px;
}

.modal-close:hover { color: var(--gray-800); }

.modal-body {
  padding: 24px;
  overflow-y: auto;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  padding: 16px 24px;
  border-top: 1px solid var(--gray-200);
}

.form-group {
  margin-bottom: 16px;
}

.form-group label {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: var(--gray-600);
  margin-bottom: 6px;
}

.form-group input,
.form-group select,
.form-group textarea {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--gray-200);
  border-radius: 8px;
  font-size: 14px;
  box-sizing: border-box;
}

.form-group textarea {
  resize: vertical;
}

.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}

.patient-search {
  position: relative;
}

.search-results {
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  background: var(--white);
  border: 1px solid var(--gray-200);
  border-radius: 8px;
  max-height: 200px;
  overflow-y: auto;
  z-index: 10;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
}

.search-result-item {
  padding: 10px 12px;
  cursor: pointer;
  font-size: 14px;
}

.search-result-item:hover {
  background: var(--gray-100);
}

.selected-patient {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--info-bg);
  border: 1px solid #bfdbfe;
  border-radius: 8px;
  padding: 8px 12px;
  margin-top: 8px;
  font-size: 14px;
}

.btn-clear {
  background: none;
  border: none;
  font-size: 18px;
  cursor: pointer;
  color: var(--text-muted);
}

.bill-items {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bill-item {
  display: flex;
  gap: 8px;
  align-items: center;
}

.bill-item input,
.bill-item select {
  padding: 8px 10px;
  border: 1px solid var(--gray-200);
  border-radius: 6px;
  font-size: 13px;
}

.input-desc { flex: 3; }
.bill-item select { flex: 1.5; }
.input-num { flex: 0.7; min-width: 60px; }
.input-price { flex: 1.2; }

.btn-remove {
  background: var(--danger-bg);
  border: none;
  color: var(--danger-fg);
  width: 32px;
  height: 32px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 18px;
  flex-shrink: 0;
}

.btn-remove:hover { background: var(--danger-bg-hover); }
.btn-remove:disabled { opacity: 0.4; cursor: not-allowed; }

.btn-add-item {
  margin-top: 8px;
}

.totals-row {
  display: grid;
  grid-template-columns: 200px 1fr;
  gap: 24px;
  align-items: start;
  margin-bottom: 16px;
}

.totals-display {
  background: var(--gray-50);
  border-radius: 8px;
  padding: 16px;
}

.total-line {
  display: flex;
  justify-content: space-between;
  padding: 4px 0;
  font-size: 14px;
}

.total-net {
  border-top: 1px solid var(--gray-200);
  margin-top: 8px;
  padding-top: 8px;
  font-weight: 700;
  font-size: 16px;
}

/* Responsive */
@media (max-width: 900px) {
  .billing-stats {
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  }
}

@media (max-width: 768px) {
  .billing-page {
    padding: 12px;
  }
  .page-header {
    flex-direction: column;
    align-items: stretch;
  }
  .page-header .btn {
    width: 100%;
  }
  .search-filters {
    flex-direction: column;
  }
  .search-filters select,
  .search-filters input {
    width: 100%;
  }
  .billing-stats {
    grid-template-columns: 1fr;
  }
  .form-row {
    grid-template-columns: 1fr;
  }
  .bill-item {
    flex-wrap: wrap;
  }
  .totals-row {
    grid-template-columns: 1fr;
  }
  .modal-footer {
    flex-direction: column;
  }
  .modal-footer .btn {
    width: 100%;
  }
}

.coverage-banner { padding: 10px 14px; border-radius: 8px; margin-bottom: 14px; font-size: 0.9rem; background: var(--surface-alt, #f1f5f9); border: 1px solid var(--border, #d9e0e8); }
.coverage-valid { background: #ecfdf3; border-color: #a6e9c3; }
.coverage-unlinked, .coverage-inactive, .coverage-expired { background: #fffaeb; border-color: #fedf89; }
.apply-insurance { margin-left: 12px; font-weight: 600; white-space: nowrap; }
.item-covered { display: inline-flex; align-items: center; gap: 4px; font-size: 0.8rem; white-space: nowrap; }
</style>
