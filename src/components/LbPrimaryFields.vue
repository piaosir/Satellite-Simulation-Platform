<script setup>
defineProps({
  form: { type: Object, required: true },
  fields: { type: Array, required: true }
})
</script>

<template>
  <div v-if="fields.length" class="es-common">
    <label v-for="f in fields" :key="f.key" class="es-f es-f-big" :title="f.tip || ''">
      <span class="es-l">{{ f.label }}</span>
      <span class="es-ibox">
        <select v-if="f.type === 'select'" v-model="form[f.key]" class="es-i">
          <option v-for="o in f.options" :key="o" :value="o">{{ o }}</option>
        </select>
        <input v-else v-model="form[f.key]" class="es-i mono" :placeholder="f.def" />
        <i v-if="f.unit" class="es-u">{{ f.unit }}</i>
      </span>
    </label>
  </div>
</template>

<style scoped>
.es-f { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.es-l { font-size: var(--fs-3); color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.es-i { font: inherit; font-size: var(--fs-3); padding: 4px 7px; width: 100%; background-color: var(--field-bg); color: var(--text); border: 1px solid var(--field-border); border-radius: var(--r-ctl, 2px); }
.es-i:focus { outline: none; border-color: var(--accent-ui); }
.es-i.mono { font-family: var(--font-mono); }
.es-common { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 6px 18px; margin-bottom: 12px; padding-bottom: 11px; border-bottom: 1px dashed var(--border); }
.es-f-big { flex: 0 0 auto; gap: 4px; }
.es-f-big .es-l { font-size: var(--fs-2); font-weight: 600; color: var(--text); letter-spacing: var(--ls-tight); }
/* 输入 + 单位后缀：单位挪出标签贴在框右侧，读数区留给数字本身 */
.es-ibox { display: flex; align-items: baseline; gap: 6px; }
.es-f-big .es-i { font-size: var(--fs-6); font-weight: 600; line-height: 1.25; height: var(--h-ctl-lg); padding: 0 9px; width: 118px; text-align: right; letter-spacing: var(--ls-tight); }
.es-f-big select.es-i { text-align: left; }
.es-u { font-size: var(--fs-2); color: var(--text-muted); font-style: normal; }
</style>
