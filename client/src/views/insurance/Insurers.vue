<template>
  <div class="insurers-page">
    <div class="page-header">
      <div class="header-left">
        <span class="badge badge-info" v-if="!loading">{{ t('insurance.insurerCount', { count: insurers.length }) }}</span>
      </div>
      <div class="header-actions">
        <button class="btn btn-primary" @click="openCreate" data-test="add-insurer">+ {{ t('insurance.addInsurer') }}</button>
      </div>
    </div>

    <div class="notice" v-if="hasInactiveExamples" data-test="example-notice">
      {{ t('insurance.exampleWarning') }}
    </div>

    <div v-if="loading" class="loading-state"><div class="spinner"></div><p>{{ t('insurance.loadingInsurers') }}</p></div>
    <div v-else-if="error" class="empty-state"><p>{{ error }}</p></div>
    <div v-else class="card">
      <table class="data-table">
        <thead>
          <tr><th>{{ t('insurance.name') }}</th><th>{{ t('insurance.code') }}</th><th>{{ t('insurance.type') }}</th><th>{{ t('insurance.coverage') }}</th><th>{{ t('insurance.fixedCopay') }}</th><th>{{ t('insurance.patients') }}</th><th>{{ t('insurance.status') }}</th><th></th></tr>
        </thead>
        <tbody>
          <tr v-for="insurer in insurers" :key="insurer.id" :data-test="`insurer-${insurer.code || insurer.id}`">
            <td>{{ insurer.name }}<div class="text-muted small" v-if="insurer.notes">{{ isExampleInsurer(insurer) ? t('insurance.exampleNote') : insurer.notes }}</div></td>
            <td>{{ insurer.code || '-' }}</td>
            <td>{{ typeLabel(insurer.type) }}</td>
            <td>{{ Number(insurer.coverage_percent) }}%</td>
            <td>{{ formatCurrency(insurer.copay_fixed) }}</td>
            <td>{{ insurer.patient_count }}</td>
            <td><span class="badge" :class="Number(insurer.is_active) ? 'badge-success' : 'badge-secondary'">{{ Number(insurer.is_active) ? t('insurance.active') : t('insurance.inactive') }}</span></td>
            <td class="actions">
              <button class="btn btn-sm btn-outline" @click="openEdit(insurer)">{{ t('insurance.edit') }}</button>
              <button class="btn btn-sm btn-outline" @click="toggleActive(insurer)">{{ Number(insurer.is_active) ? t('insurance.deactivate') : t('insurance.activate') }}</button>
              <button class="btn btn-sm btn-outline text-danger" @click="remove(insurer)">{{ t('insurance.delete') }}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="modal-overlay" v-if="showModal" @click.self="closeModal">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="insurer-modal-title">
        <div class="modal-header">
          <h3 id="insurer-modal-title">{{ editing ? t('insurance.editTitle') : t('insurance.addInsurer') }}</h3>
          <button class="btn-close" @click="closeModal" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body">
          <div class="form-row">
            <div class="form-group"><label for="ins-name">{{ t('insurance.nameRequired') }}</label><input id="ins-name" v-model.trim="form.name" /></div>
            <div class="form-group"><label for="ins-code">{{ t('insurance.code') }}</label><input id="ins-code" v-model.trim="form.code" :placeholder="t('insurance.codeExample')" /></div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label for="ins-type">Type</label>
              <select id="ins-type" v-model="form.type">
                <option v-for="value in insurerTypes" :key="value" :value="value">{{ typeLabel(value) }}</option>
              </select>
            </div>
            <div class="form-group"><label for="ins-percent">{{ t('insurance.coverage') }} (%)</label><input id="ins-percent" type="number" min="0" max="100" step="0.01" v-model.number="form.coverage_percent" /></div>
            <div class="form-group"><label for="ins-copay">{{ t('insurance.fixedCopay') }}</label><input id="ins-copay" type="number" min="0" step="0.01" v-model.number="form.copay_fixed" /></div>
          </div>
          <div class="form-row">
            <div class="form-group"><label for="ins-contact">{{ t('insurance.contactPerson') }}</label><input id="ins-contact" v-model.trim="form.contact_name" /></div>
            <div class="form-group"><label for="ins-email">{{ t('insurance.email') }}</label><input id="ins-email" type="email" v-model.trim="form.email" /></div>
            <div class="form-group"><label for="ins-phone">{{ t('insurance.phone') }}</label><input id="ins-phone" v-model.trim="form.phone" /></div>
          </div>
          <div class="form-group"><label for="ins-notes">{{ t('insurance.notes') }}</label><textarea id="ins-notes" rows="3" v-model="form.notes"></textarea></div>
          <label class="check"><input type="checkbox" v-model="form.is_active" /> {{ t('insurance.activeCanChoose') }}</label>
        </div>
        <div class="modal-footer">
          <button class="btn btn-outline" @click="closeModal">{{ t('insurance.cancel') }}</button>
          <button class="btn btn-primary" :disabled="saving" @click="save" data-test="save-insurer">{{ saving ? t('insurance.saving') : t('insurance.save') }}</button>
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
import { useI18n } from '../../i18n'

const blankForm = () => ({
  name: '', code: '', type: 'private', coverage_percent: 80, copay_fixed: 0,
  contact_name: '', email: '', phone: '', notes: '', is_active: true
})

export default {
  name: 'Insurers',
  setup() {
    const toast = useToast()
    const { t } = useI18n()
    const { confirm } = useConfirm()
    const insurers = ref([])
    const loading = ref(false)
    const error = ref('')
    const showModal = ref(false)
    const saving = ref(false)
    const editing = ref(null)
    const form = ref(blankForm())
    const insurerTypes = ['national', 'community', 'private']
    const typeLabel = type => t({
      national: 'insurance.nationalScheme',
      community: 'insurance.communityScheme',
      private: 'insurance.privateInsurer'
    }[type] || 'insurance.privateInsurer')
    const isExampleInsurer = insurer => /EXAMPLE VALUES ONLY/.test(insurer.notes || '')

    const hasInactiveExamples = computed(() => insurers.value.some(i => !Number(i.is_active) && /EXAMPLE VALUES ONLY/.test(i.notes || '')))

    const load = async () => {
      loading.value = true
      error.value = ''
      try {
        const { data } = await axios.get('/api/insurers')
        insurers.value = data.insurers || []
      } catch (e) {
        error.value = e.response?.data?.message || t('insurance.loadInsurersFailed')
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
      if (!form.value.name) { toast.warning(t('insurance.enterName')); return }
      const percent = Number(form.value.coverage_percent)
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) { toast.warning(t('insurance.coverageRange')); return }
      saving.value = true
      try {
        if (editing.value) await axios.put(`/api/insurers/${editing.value.id}`, payload())
        else await axios.post('/api/insurers', payload())
        toast.success(t('insurance.saved'))
        showModal.value = false
        await load()
      } catch (e) {
        toast.error(e.response?.data?.message || e.response?.data?.errors?.[0]?.msg || t('insurance.saveFailed'))
      } finally {
        saving.value = false
      }
    }

    const toggleActive = async (insurer) => {
      try {
        await axios.put(`/api/insurers/${insurer.id}`, { is_active: Number(insurer.is_active) ? 0 : 1 })
        await load()
      } catch (e) {
        toast.error(e.response?.data?.message || t('insurance.updateFailed'))
      }
    }

    const remove = async (insurer) => {
      const ok = await confirm({
        title: t('insurance.deleteTitle'),
        message: t('insurance.deleteConfirm', { name: insurer.name }),
        confirmText: t('insurance.delete'), confirmClass: 'btn-danger'
      })
      if (!ok) return
      try {
        await axios.delete(`/api/insurers/${insurer.id}`)
        toast.success(t('insurance.deleted'))
        await load()
      } catch (e) {
        toast.error(e.response?.data?.message || t('insurance.deleteFailed'))
      }
    }

    onMounted(load)
    return {
      insurers, loading, error, showModal, saving, editing, form, insurerTypes, hasInactiveExamples,
      isExampleInsurer, typeLabel, t, openCreate, openEdit, closeModal, save, toggleActive, remove, formatCurrency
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
