<template>
  <div class="claims-page">
    <div class="tabs" role="tablist">
      <button role="tab" :aria-selected="tab === 'claims'" :class="{ active: tab === 'claims' }" @click="tab = 'claims'" data-test="tab-claims">{{ t('insurance.tabClaims') }}</button>
      <button role="tab" :aria-selected="tab === 'owed'" :class="{ active: tab === 'owed' }" @click="openOwed" data-test="tab-owed">{{ t('insurance.tabOwed') }}</button>
    </div>

    <template v-if="tab === 'claims'">
      <div class="status-chips">
        <button class="chip" :class="{ active: filters.status === '' }" @click="setStatus('')">{{ t('insurance.all') }}</button>
        <button v-for="status in statuses" :key="status" class="chip" :class="{ active: filters.status === status }" @click="setStatus(status)" :data-test="`chip-${status}`">
          {{ label(status) }} <span class="count">{{ summary[status]?.count ?? 0 }}</span>
        </button>
      </div>
      <div class="toolbar">
        <select v-model="filters.insurer_id" @change="reload" aria-label="Insurer">
          <option value="">{{ t('insurance.allInsurers') }}</option>
          <option v-for="insurer in insurers" :key="insurer.id" :value="insurer.id">{{ insurer.name }}</option>
        </select>
        <input v-model.trim="filters.search" @input="debouncedReload" :placeholder="t('insurance.search')" :aria-label="t('insurance.search')" />
        <button class="btn btn-outline" :disabled="!filters.insurer_id || exporting" @click="exportDrafts('csv')" data-test="export-csv">
          {{ exporting ? t('insurance.preparing') : t('insurance.exportCsv') }}
        </button>
        <button class="btn btn-outline" :disabled="!filters.insurer_id || exporting" @click="exportDrafts('pdf')" data-test="export-pdf">
          {{ exporting ? t('insurance.preparing') : t('insurance.exportPdf') }}
        </button>
      </div>

      <div v-if="loading" class="loading-state"><div class="spinner"></div><p>{{ t('insurance.loadingClaims') }}</p></div>
      <div v-else-if="error" class="empty-state"><p>{{ error }}</p></div>
      <div v-else-if="claims.length === 0" class="empty-state"><p>{{ t('insurance.noClaims') }}</p></div>
      <div v-else class="card">
        <table class="data-table">
          <thead><tr><th>{{ t('insurance.claim') }}</th><th>{{ t('insurance.patient') }}</th><th>{{ t('insurance.insurer') }}</th><th>{{ t('insurance.bill') }}</th><th>{{ t('insurance.claimed') }}</th><th>{{ t('insurance.stillOwed') }}</th><th>{{ t('insurance.status') }}</th><th></th></tr></thead>
          <tbody>
            <tr v-for="claim in claims" :key="claim.id">
              <td>{{ claim.claim_number }}</td>
              <td>{{ claim.patient_first_name }} {{ claim.patient_last_name }}<div class="text-muted small">{{ claim.mrn }}</div></td>
              <td>{{ claim.insurer_name }}</td>
              <td><router-link :to="`/billing/${claim.bill_id}`">{{ claim.bill_number }}</router-link></td>
              <td>{{ formatCurrency(claim.amount_claimed) }}</td>
              <td>{{ formatCurrency(claim.amount_owed) }}</td>
              <td><span class="badge" :class="badge(claim.status)">{{ label(claim.status) }}</span></td>
              <td><button class="btn btn-sm btn-outline" @click="openClaim(claim.id)">{{ t('insurance.open') }}</button></td>
            </tr>
          </tbody>
        </table>
        <div class="pagination" v-if="pagination.pages > 1">
          <button class="btn btn-sm" :disabled="page <= 1" @click="page--; load()">{{ t('insurance.previous') }}</button>
          <span>{{ t('insurance.pageOf', { page, pages: pagination.pages }) }}</span>
          <button class="btn btn-sm" :disabled="page >= pagination.pages" @click="page++; load()">{{ t('insurance.next') }}</button>
        </div>
      </div>
    </template>

    <template v-else>
      <div v-if="reportLoading" class="loading-state"><div class="spinner"></div><p>{{ t('insurance.loadingReport') }}</p></div>
      <div v-else-if="reportError" class="empty-state"><p>{{ reportError }}</p></div>
      <div v-else-if="report" class="card" data-test="owed-report">
        <table class="data-table">
          <thead>
            <tr><th>{{ t('insurance.insurer') }}</th><th>{{ t('insurance.openClaims') }}</th><th>{{ t('insurance.age0') }}</th><th>{{ t('insurance.age31') }}</th><th>{{ t('insurance.age61') }}</th><th>{{ t('insurance.age90') }}</th><th>{{ t('insurance.totalOwed') }}</th><th>{{ t('insurance.rejected') }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="row in report.insurers" :key="row.insurer_id">
              <td>{{ row.insurer_name }}</td>
              <td>{{ row.open_claims }}</td>
              <td>{{ formatCurrency(row.ageing['0-30']) }}</td>
              <td>{{ formatCurrency(row.ageing['31-60']) }}</td>
              <td>{{ formatCurrency(row.ageing['61-90']) }}</td>
              <td :class="{ 'text-danger': row.ageing['90+'] > 0 }">{{ formatCurrency(row.ageing['90+']) }}</td>
              <td><strong>{{ formatCurrency(row.owed) }}</strong></td>
              <td>{{ row.rejected_claims }} ({{ formatCurrency(row.rejected_amount) }})</td>
            </tr>
            <tr v-if="report.insurers.length === 0"><td colspan="8" class="text-muted">{{ t('insurance.noDebts') }}</td></tr>
          </tbody>
          <tfoot v-if="report.insurers.length">
            <tr>
              <th>Total</th><th></th>
              <th>{{ formatCurrency(report.totals.ageing['0-30']) }}</th>
              <th>{{ formatCurrency(report.totals.ageing['31-60']) }}</th>
              <th>{{ formatCurrency(report.totals.ageing['61-90']) }}</th>
              <th>{{ formatCurrency(report.totals.ageing['90+']) }}</th>
              <th>{{ formatCurrency(report.totals.owed) }}</th>
              <th>{{ formatCurrency(report.totals.rejected_amount) }}</th>
            </tr>
          </tfoot>
        </table>
        <p class="text-muted small pad">{{ t('insurance.ageFrom') }} {{ t('insurance.asOf', { date: report.as_of }) }}</p>
      </div>
    </template>

    <div class="modal-overlay" v-if="active" @click.self="active = null">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="claim-title">
        <div class="modal-header">
          <h3 id="claim-title">{{ t('insurance.claimTitle', { number: active.claim_number }) }}</h3>
          <button class="btn-close" @click="active = null" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body">
          <p>
            {{ active.patient_first_name }} {{ active.patient_last_name }} &middot; {{ active.insurer_name }}
            &middot; <span class="badge" :class="badge(active.status)">{{ label(active.status) }}</span>
          </p>
          <p>{{ t('insurance.claimed') }} {{ formatCurrency(active.amount_claimed) }}
            <template v-if="active.amount_approved !== null"> &middot; {{ t('insurance.approved') }} {{ formatCurrency(active.amount_approved) }}</template>
            &middot; {{ t('insurance.paid') }} {{ formatCurrency(active.amount_paid) }}</p>
          <p v-if="active.rejection_reason" class="text-danger">{{ t('insurance.rejectedPrefix') }} {{ active.rejection_reason }}</p>
          <p v-if="active.shortfall_resolution" class="text-muted" data-test="shortfall-resolution">
            {{ t('insurance.shortfall') }}: {{ active.shortfall_resolution === 'patient' ? t('insurance.resolutionPatient') : t('insurance.resolutionWriteOff') }}
            &middot; {{ active.shortfall_resolution_note }}
          </p>

          <div class="form-group">
            <label for="claim-ref">{{ t('insurance.reference') }}</label>
            <input id="claim-ref" v-model.trim="edit.external_reference" />
          </div>
          <div class="form-group">
            <label for="claim-notes">{{ t('insurance.notes') }}</label>
            <textarea id="claim-notes" rows="2" v-model="edit.notes"></textarea>
          </div>
          <button class="btn btn-sm btn-outline" :disabled="busy" @click="saveDetails">{{ t('insurance.saveNotes') }}</button>

          <div v-if="nextStatuses.length" class="actions-box">
            <h4>{{ t('insurance.moveClaim') }}</h4>
            <div class="form-row" v-if="move.status === 'partially_approved'">
              <div class="form-group"><label for="claim-approved">{{ t('insurance.approvedAmount') }}</label><input id="claim-approved" type="number" min="0.01" step="0.01" v-model.number="move.amount_approved" /></div>
            </div>
            <div class="form-group" v-if="move.status === 'rejected'">
              <label for="claim-reason">{{ t('insurance.rejectionReason') }}</label>
              <input id="claim-reason" v-model.trim="move.rejection_reason" />
            </div>
            <div class="form-group" v-if="move.status"><label for="claim-note">{{ t('insurance.note') }}</label><input id="claim-note" v-model.trim="move.note" /></div>
            <div class="status-buttons">
              <button v-for="status in nextStatuses" :key="status" class="btn btn-sm" :class="move.status === status ? 'btn-primary' : 'btn-outline'"
                @click="move.status = status" :data-test="`move-${status}`">{{ moveLabel(status) }}</button>
            </div>
            <button v-if="move.status" class="btn btn-primary" :disabled="busy" @click="submitMove" data-test="confirm-move">{{ t('insurance.confirm', { action: moveLabel(move.status) }) }}</button>
          </div>

          <div v-if="canRecordPayment" class="actions-box" data-test="record-insurer-payment">
            <h4>{{ t('insurance.recordPayment') }} · {{ formatCurrency(active.amount_owed) }} {{ t('insurance.stillOwed') }}</h4>
            <div class="form-group">
              <label for="insurer-payment-amount">{{ t('insurance.paymentAmount') }}</label>
              <input id="insurer-payment-amount" type="number" min="0.01" :max="active.amount_owed" step="0.01" v-model.number="payment.amount" />
            </div>
            <div class="form-group">
              <label for="insurer-payment-note">{{ t('insurance.paymentNote') }}</label>
              <input id="insurer-payment-note" v-model.trim="payment.note" />
            </div>
            <button class="btn btn-primary" :disabled="busy" @click="recordPayment" data-test="record-payment">{{ t('insurance.submitPayment') }}</button>
          </div>

          <div v-if="canResolveShortfall" class="actions-box" data-test="resolve-claim-shortfall">
            <h4>{{ t('insurance.resolveShortfall') }} · {{ formatCurrency(shortfallAmount) }}</h4>
            <div class="form-group">
              <label for="shortfall-resolution">{{ t('insurance.status') }}</label>
              <select id="shortfall-resolution" v-model="shortfallForm.resolution">
                <option value="patient">{{ t('insurance.assignToPatient') }}</option>
                <option value="write_off">{{ t('insurance.writeOff') }}</option>
              </select>
            </div>
            <div class="form-group">
              <label for="shortfall-reason">{{ t('insurance.reason') }}</label>
              <input id="shortfall-reason" v-model.trim="shortfallForm.reason" />
            </div>
            <button class="btn btn-primary" :disabled="busy" @click="resolveShortfall" data-test="confirm-shortfall">{{ t('insurance.resolve') }}</button>
          </div>

          <h4>{{ t('insurance.history') }}</h4>
          <ul class="events">
            <li v-for="event in active.events" :key="event.id">
              {{ formatDateTime(event.created_at) }} &middot; {{ event.from_status ? label(event.from_status) + ' → ' : '' }}<strong>{{ label(event.to_status) }}</strong>
              <span v-if="event.amount !== null"> ({{ formatCurrency(event.amount) }})</span>
              <span v-if="event.note" class="text-muted"> &middot; {{ event.note }}</span>
            </li>
          </ul>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import axios from 'axios'
import { useToast } from '../../store/toast'
import { formatCurrency, formatDateTime } from '../../utils/helpers'
import { CLAIM_STATUS_BADGES, CLAIM_NEXT_STATUSES } from '../../utils/insurance'
import { useI18n } from '../../i18n'

export default {
  name: 'Claims',
  setup() {
    const toast = useToast()
    const { t } = useI18n()
    const route = useRoute()
    const statuses = Object.keys(CLAIM_STATUS_BADGES)
    const tab = ref('claims')
    const claims = ref([])
    const summary = ref({})
    const insurers = ref([])
    const pagination = ref({ pages: 1 })
    const page = ref(1)
    const loading = ref(false)
    const error = ref('')
    const exporting = ref(false)
    const filters = reactive({ status: '', insurer_id: '', search: '' })
    const report = ref(null)
    const reportLoading = ref(false)
    const reportError = ref('')
    const active = ref(null)
    const busy = ref(false)
    const edit = reactive({ external_reference: '', notes: '' })
    const move = reactive({ status: '', amount_approved: null, rejection_reason: '', note: '' })
    const payment = reactive({ amount: null, note: '' })
    const shortfallForm = reactive({ resolution: 'patient', reason: '' })

    const label = status => t(`insurance.status.${status}`)
    const badge = status => CLAIM_STATUS_BADGES[status] || 'badge-secondary'
    const moveLabel = label
    const nextStatuses = computed(() => (active.value ? CLAIM_NEXT_STATUSES[active.value.status] || [] : []).filter(status => status !== 'paid'))
    const canRecordPayment = computed(() => active.value
      && ['approved', 'partially_approved', 'paid'].includes(active.value.status)
      && Number(active.value.amount_owed) > 0)
    const shortfallAmount = computed(() => active.value
      ? Math.max(0, Number(active.value.amount_claimed) - Number(active.value.amount_paid))
      : 0)
    const canResolveShortfall = computed(() => active.value
      && ['rejected', 'paid'].includes(active.value.status)
      && !active.value.shortfall_resolution
      && Number(active.value.amount_paid) >= Number(active.value.amount_approved || 0)
      && shortfallAmount.value > 0)

    const load = async () => {
      loading.value = true
      error.value = ''
      try {
        const params = { page: page.value, limit: 20 }
        if (filters.status) params.status = filters.status
        if (filters.insurer_id) params.insurer_id = filters.insurer_id
        if (filters.search) params.search = filters.search
        const [list, sum] = await Promise.all([axios.get('/api/claims', { params }), axios.get('/api/claims/summary')])
        claims.value = list.data.claims || []
        pagination.value = list.data.pagination || { pages: 1 }
        summary.value = sum.data.by_status || {}
      } catch (e) {
        error.value = e.response?.data?.message || t('insurance.claimLoadFailed')
      } finally {
        loading.value = false
      }
    }
    const reload = () => { page.value = 1; load() }
    let timer = null
    const debouncedReload = () => { clearTimeout(timer); timer = setTimeout(reload, 300) }
    const setStatus = (status) => { filters.status = status; reload() }

    const openOwed = async () => {
      tab.value = 'owed'
      reportLoading.value = true
      reportError.value = ''
      try {
        const { data } = await axios.get('/api/claims/report')
        report.value = data
      } catch (e) {
        reportError.value = e.response?.data?.message || t('insurance.reportLoadFailed')
      } finally {
        reportLoading.value = false
      }
    }

    const openClaim = async (id) => {
      try {
        const { data } = await axios.get(`/api/claims/${id}`)
        active.value = data
        edit.external_reference = data.external_reference || ''
        edit.notes = data.notes || ''
        Object.assign(move, { status: '', amount_approved: null, rejection_reason: '', note: '' })
        Object.assign(payment, { amount: null, note: '' })
        Object.assign(shortfallForm, { resolution: 'patient', reason: '' })
      } catch (e) {
        toast.error(e.response?.data?.message || t('insurance.claimOpenFailed'))
      }
    }

    const saveDetails = async () => {
      busy.value = true
      try {
        await axios.put(`/api/claims/${active.value.id}`, { notes: edit.notes, external_reference: edit.external_reference })
        toast.success(t('insurance.claimUpdated'))
        await openClaim(active.value.id)
      } catch (e) {
        toast.error(e.response?.data?.message || t('insurance.claimUpdateFailed'))
      } finally {
        busy.value = false
      }
    }

    const submitMove = async () => {
      const body = { status: move.status }
      if (move.note) body.note = move.note
      if (move.status === 'partially_approved') {
        if (!(Number(move.amount_approved) > 0)) { toast.warning(t('insurance.enterApprovedAmount')); return }
        body.amount_approved = Number(move.amount_approved)
      }
      if (move.status === 'rejected') {
        if (!move.rejection_reason) { toast.warning(t('insurance.enterRejectionReason')); return }
        body.rejection_reason = move.rejection_reason
      }
      busy.value = true
      try {
        await axios.post(`/api/claims/${active.value.id}/transition`, body)
        toast.success(t('insurance.claimUpdated'))
        await openClaim(active.value.id)
        await load()
      } catch (e) {
        toast.error(e.response?.data?.message || t('insurance.claimUpdateFailed'))
      } finally {
        busy.value = false
      }
    }

    const recordPayment = async () => {
      const amount = Number(payment.amount)
      if (!(amount > 0) || amount > Number(active.value.amount_owed)) {
        toast.warning(t('insurance.enterPaymentAmount'))
        return
      }
      busy.value = true
      try {
        await axios.post(`/api/claims/${active.value.id}/payments`, { amount, note: payment.note || undefined })
        toast.success(t('insurance.claimUpdated'))
        await openClaim(active.value.id)
        await load()
      } catch (e) {
        toast.error(e.response?.data?.message || t('insurance.claimUpdateFailed'))
      } finally {
        busy.value = false
      }
    }

    const resolveShortfall = async () => {
      if (!shortfallForm.reason) {
        toast.warning(t('insurance.enterResolutionReason'))
        return
      }
      busy.value = true
      try {
        await axios.post(`/api/claims/${active.value.id}/resolve-shortfall`, { ...shortfallForm })
        toast.success(t('insurance.claimUpdated'))
        await openClaim(active.value.id)
        await load()
      } catch (e) {
        toast.error(e.response?.data?.message || t('insurance.claimUpdateFailed'))
      } finally {
        busy.value = false
      }
    }

    const exportDrafts = async (format) => {
      exporting.value = true
      try {
        const response = await axios.get('/api/claims/export', {
          params: { insurer_id: filters.insurer_id, status: 'draft', format }, responseType: 'blob'
        })
        const url = URL.createObjectURL(response.data)
        const link = document.createElement('a')
        link.href = url
        link.download = `claims-${new Date().toISOString().slice(0, 10)}.${format}`
        document.body.appendChild(link)
        link.click()
        link.remove()
        URL.revokeObjectURL(url)
      } catch (e) {
        toast.error(t('insurance.exportFailed'))
      } finally {
        exporting.value = false
      }
    }

    onMounted(async () => {
      try {
        const { data } = await axios.get('/api/insurers')
        insurers.value = data.insurers || []
      } catch {
        toast.error(t('insurance.loadInsurersFailed'))
      }
      await load()
      if (route.query.claim) await openClaim(route.query.claim)
    })

    return {
      statuses, tab, claims, summary, insurers, pagination, page, loading, error, exporting, filters, report,
      reportLoading, reportError, active, busy, edit, move, payment, shortfallForm, nextStatuses,
      canRecordPayment, canResolveShortfall, shortfallAmount, label, badge, moveLabel, t,
      load, reload, debouncedReload, setStatus, openOwed, openClaim, saveDetails, submitMove,
      recordPayment, resolveShortfall, exportDrafts, formatCurrency, formatDateTime
    }
  }
}
</script>

<style scoped>
.tabs { display: flex; gap: 4px; margin-bottom: 16px; border-bottom: 1px solid var(--border, #d9e0e8); }
.tabs button { background: none; border: 0; padding: 10px 16px; cursor: pointer; font-weight: 600; color: inherit; border-bottom: 2px solid transparent; }
.tabs button.active { border-bottom-color: var(--primary, #2563eb); }
.status-chips { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.chip { border: 1px solid var(--border, #d9e0e8); background: none; border-radius: 999px; padding: 4px 12px; cursor: pointer; color: inherit; }
.chip.active { background: var(--primary, #2563eb); color: #fff; }
.chip .count { opacity: 0.7; margin-left: 4px; }
.toolbar { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.toolbar input { flex: 1; min-width: 200px; }
.small { font-size: 0.78rem; }
.pad { padding: 8px 16px; }
.actions-box { margin: 16px 0; padding: 12px; border: 1px solid var(--border, #d9e0e8); border-radius: 8px; }
.status-buttons { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.events { padding-left: 18px; font-size: 0.88rem; }
.text-danger { color: var(--danger, #b42318); }
</style>
