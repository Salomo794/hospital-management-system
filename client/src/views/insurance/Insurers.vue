<template>
  <div class="insurers-page">
    <div class="page-header">
      <div class="header-left">
        <span class="badge badge-info" v-if="!loading">{{ insurers.length }} insurers</span>
      </div>
      <div class="header-actions">
        <button class="btn btn-primary" @click="openCreate" data-test="add-insurer">+ Add insurer</button>
      </div>
    </div>

    <div class="notice" v-if="hasInactiveExamples" data-test="example-notice">
      Insurers marked <strong>inactive</strong> are examples only. Their coverage percentages are placeholders.
      Confirm the real coverage with each insurer, edit it here, then switch it on before billing patients against it.
    </div>

    <div v-if="loading" class="loading-state"><div class="spinner"></div><p>Loading insurers...</p></div>
    <div v-else-if="error" class="empty-state"><p>{{ error }}</p></div>
    <div v-else class="card">
      <table class="data-table">
        <thead>
          <tr><th>Name</th><th>Code</th><th>Type</th><th>Covers</th><th>Fixed co-pay</th><th>Patients</th><th>Status</th><th></th></tr>
        </thead>
        <tbody>
          <tr v-for="insurer in insurers" :key="insurer.id" :data-test="`insurer-${insurer.code || insurer.id}`">
            <td>{{ insurer.name }}<div class="text-muted small" v-if="insurer.notes">{{ insurer.notes }}</div></td>
            <td>{{ insurer.code || '-' }}</td>
            <td>{{ typeLabels[insurer.type] || insurer.type }}</td>
            <td>{{ Number(insurer.coverage_percent) }}%</td>
            <td>{{ formatCurrency(insurer.copay_fixed) }}</td>
            <td>{{ insurer.patient_count }}</td>
            <td><span class="badge" :class="Number(insurer.is_active) ? 'badge-success' : 'badge-secondary'">{{ Number(insurer.is_active) ? 'Active' : 'Inactive' }}</span></td>
            <td class="actions">
              <button class="btn btn-sm btn-outline" @click="openEdit(insurer)">Edit</button>
              <button class="btn btn-sm btn-outline" @click="toggleActive(insurer)">{{ Number(insurer.is_active) ? 'Deactivate' : 'Activate' }}</button>
              <button class="btn btn-sm btn-outline text-danger" @click="remove(insurer)">Delete</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="modal-overlay" v-if="showModal" @click.self="closeModal">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="insurer-modal-title">
        <div class="modal-header">
          <h3 id="insurer-modal-title">{{ editing ? 'Edit insurer' : 'Add insurer' }}</h3>
          <button class="btn-close" @click="closeModal" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body">
          <div class="form-row">
            <div class="form-group"><label for="ins-name">Name *</label><input id="ins-name" v-model.trim="form.name" /></div>
            <div class="form-group"><label for="ins-code">Code</label><input id="ins-code" v-model.trim="form.code" placeholder="e.g. RAMA" /></div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label for="ins-type">Type</label>
              <select id="ins-type" v-model="form.type">
                <option v-for="(label, value) in typeLabels" :key="value" :value="value">{{ label }}</option>
              </select>
            </div>
            <div class="form-group"><label for="ins-percent">Covers (%)</label><input id="ins-percent" type="number" min="0" max="100" step="0.01" v-model.number="form.coverage_percent" /></div>
            <div class="form-group"><label for="ins-copay">Fixed co-pay per bill</label><input id="ins-copay" type="number" min="0" step="0.01" v-model.number="form.copay_fixed" /></div>
          </div>
          <div class="form-row">
            <div class="form-group"><label for="ins-contact">Contact person</label><input id="ins-contact" v-model.trim="form.contact_name" /></div>
            <div class="form-group"><label for="ins-email">Email</label><input id="ins-email" type="email" v-model.trim="form.email" /></div>
            <div class="form-group"><label for="ins-phone">Phone</label><input id="ins-phone" v-model.trim="form.phone" /></div>
          </div>
          <div class="form-group"><label for="ins-notes">Notes</label><textarea id="ins-notes" rows="3" v-model="form.notes"></textarea></div>
          <label class="check"><input type="checkbox" v-model="form.is_active" /> Active (can be chosen for patients and billed)</label>
        </div>
        <div class="modal-footer">
          <button class="btn btn-outline" @click="closeModal">Cancel</button>
          <button class="btn btn-primary" :disabled="saving" @click="save" data-test="save-insurer">{{ saving ? 'Saving...' : 'Save' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { computed, onMounted, ref } from 'vue'
import axios from 'axios'
import { useToast } from '../../store/toast'
import { useConfirm } from '../../store/confirm'
import { formatCurrency } from '../../utils/helpers'

const blankForm = () => ({
  name: '', code: '', type: 'private', coverage_percent: 80, copay_fixed: 0,
  contact_name: '', email: '', phone: '', notes: '', is_active: true
})

export default {
  name: 'Insurers',
  setup() {
    const toast = useToast()
    const { confirm } = useConfirm()
    const insurers = ref([])
    const loading = ref(false)
    const error = ref('')
    const showModal = ref(false)
    const saving = ref(false)
    const editing = ref(null)
    const form = ref(blankForm())
    const typeLabels = { national: 'National scheme', community: 'Community scheme', private: 'Private insurer' }

    const hasInactiveExamples = computed(() => insurers.value.some(i => !Number(i.is_active) && /EXAMPLE VALUES ONLY/.test(i.notes || '')))

    const load = async () => {
      loading.value = true
      error.value = ''
      try {
        const { data } = await axios.get('/api/insurers')
        insurers.value = data.insurers || []
      } catch (e) {
        error.value = e.response?.data?.message || 'Failed to load insurers.'
      } finally {
        loading.value = false
      }
    }

    const openCreate = () => { editing.value = null; form.value = blankForm(); showModal.value = true }
    const openEdit = (insurer) => {
      editing.value = insurer
      form.value = {
        name: insurer.name || '', code: insurer.code || '', type: insurer.type || 'private',
        coverage_percent: Number(insurer.coverage_percent), copay_fixed: Number(insurer.copay_fixed),
        contact_name: insurer.contact_name || '', email: insurer.email || '', phone: insurer.phone || '',
        notes: insurer.notes || '', is_active: !!Number(insurer.is_active)
      }
      showModal.value = true
    }
    const closeModal = () => { showModal.value = false }

    const payload = () => ({
      ...form.value,
      code: form.value.code || null,
      coverage_percent: Number(form.value.coverage_percent) || 0,
      copay_fixed: Number(form.value.copay_fixed) || 0,
      is_active: form.value.is_active ? 1 : 0
    })

    const save = async () => {
      if (!form.value.name) { toast.warning('Enter the insurer name.'); return }
      const percent = Number(form.value.coverage_percent)
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) { toast.warning('Coverage must be between 0 and 100.'); return }
      saving.value = true
      try {
        if (editing.value) await axios.put(`/api/insurers/${editing.value.id}`, payload())
        else await axios.post('/api/insurers', payload())
        toast.success('Insurer saved.')
        showModal.value = false
        await load()
      } catch (e) {
        toast.error(e.response?.data?.message || e.response?.data?.errors?.[0]?.msg || 'Failed to save insurer.')
      } finally {
        saving.value = false
      }
    }

    const toggleActive = async (insurer) => {
      try {
        await axios.put(`/api/insurers/${insurer.id}`, { is_active: Number(insurer.is_active) ? 0 : 1 })
        await load()
      } catch (e) {
        toast.error(e.response?.data?.message || 'Failed to update insurer.')
      }
    }

    const remove = async (insurer) => {
      const ok = await confirm({
        title: 'Delete insurer',
        message: `Delete ${insurer.name}? This is only possible when no patient, bill or claim uses it. Otherwise deactivate it instead.`,
        confirmText: 'Delete', confirmClass: 'btn-danger'
      })
      if (!ok) return
      try {
        await axios.delete(`/api/insurers/${insurer.id}`)
        toast.success('Insurer deleted.')
        await load()
      } catch (e) {
        toast.error(e.response?.data?.message || 'Failed to delete insurer.')
      }
    }

    onMounted(load)
    return {
      insurers, loading, error, showModal, saving, editing, form, typeLabels, hasInactiveExamples,
      openCreate, openEdit, closeModal, save, toggleActive, remove, formatCurrency
    }
  }
}
</script>

<style scoped>
.page-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; gap: 12px; flex-wrap: wrap; }
.notice { background: #fffaeb; border: 1px solid #fedf89; border-radius: 8px; padding: 12px 14px; margin-bottom: 16px; font-size: 0.9rem; }
.small { font-size: 0.78rem; max-width: 380px; }
.actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.check { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
.text-danger { color: var(--danger, #b42318); }
</style>
