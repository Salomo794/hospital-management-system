<template>
  <div class="insurance-fields">
    <div class="form-row">
      <div class="form-group">
        <label :for="`${idPrefix}-insurer`">Insurer</label>
        <select :id="`${idPrefix}-insurer`" v-model="model.insurer_id" data-test="insurer-select">
          <option value="">No insurance / self-pay</option>
          <option v-for="insurer in choices" :key="insurer.id" :value="insurer.id">
            {{ insurer.name }}<template v-if="!Number(insurer.is_active)"> (inactive)</template>
          </option>
        </select>
        <small v-if="loadError" class="text-muted">{{ loadError }}</small>
        <small v-else-if="!insurers.length && loaded" class="text-muted">
          No insurers are active yet. An administrator can switch them on under Insurers.
        </small>
      </div>
      <div class="form-group">
        <label :for="`${idPrefix}-number`">Member number</label>
        <input :id="`${idPrefix}-number`" v-model.trim="model.insurance_number" placeholder="e.g. 123456789" />
      </div>
    </div>
    <div v-if="model.insurer_id" class="form-row">
      <div class="form-group">
        <label :for="`${idPrefix}-holder`">Policy holder</label>
        <input :id="`${idPrefix}-holder`" v-model.trim="model.insurance_policy_holder" placeholder="Name on the policy, if not the patient" />
      </div>
      <div class="form-group">
        <label :for="`${idPrefix}-expiry`">Cover expires</label>
        <input :id="`${idPrefix}-expiry`" type="date" v-model="model.insurance_expiry_date" />
        <small v-if="expired" class="text-danger" data-test="expired-warning">This cover has already expired.</small>
      </div>
    </div>
    <div v-else class="form-group">
      <label :for="`${idPrefix}-provider`">Other provider (not linked to an insurer)</label>
      <input :id="`${idPrefix}-provider`" v-model.trim="model.insurance_provider" placeholder="Free text. Bills will not be split until an insurer is chosen." />
    </div>
  </div>
</template>

<script>
import { computed, onMounted, ref } from 'vue'
import axios from 'axios'

export default {
  name: 'InsuranceFields',
  props: {
    form: { type: Object, required: true },
    idPrefix: { type: String, default: 'ins' }
  },
  setup(props) {
    // The parent owns the form object and passes it in on purpose: these fields
    // are edited in place, so `model` is the same reactive object, not a copy.
    const model = computed(() => props.form)
    const insurers = ref([])
    const loaded = ref(false)
    const loadError = ref('')

    onMounted(async () => {
      try {
        const { data } = await axios.get('/api/insurers')
        insurers.value = data.insurers || []
      } catch (error) {
        loadError.value = error.response?.data?.message || 'Could not load the insurer list.'
      } finally {
        loaded.value = true
      }
    })

    // Only active insurers can be newly chosen, but a patient already on an
    // inactive insurer keeps showing it so the form does not silently change it.
    const choices = computed(() => insurers.value.filter(
      insurer => Number(insurer.is_active) || Number(insurer.id) === Number(props.form.insurer_id)
    ))
    const expired = computed(() => {
      const date = props.form.insurance_expiry_date
      return !!date && date < new Date().toISOString().slice(0, 10)
    })
    return { model, insurers, choices, loaded, loadError, expired }
  }
}
</script>

<style scoped>
.text-danger { color: var(--danger, #b42318); }
</style>
