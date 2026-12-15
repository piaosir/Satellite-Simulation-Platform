<script setup>
import CityPicker from './CityPicker.vue'
import MarkLegend from './MarkLegend.vue'
import { byLang } from '../shared/i18n/lang.js'
import { loadStationSources, stationSiteGroups } from '../shared/stationImport.js'

const props = defineProps({ multiple: Boolean })
const emit = defineEmits(['pick', 'close'])
function pick(items) {
  if (items.length) emit('pick', props.multiple ? items : items[0])
}
// 每次打开时重新挂载，读取主窗口最新的标记、航迹和多边形。
const extra = [{ label: '地图', labelEn: 'Map', groups: stationSiteGroups(loadStationSources()) }]
</script>

<template>
  <CityPicker site-mode :single="!multiple" :table-cities="multiple ? [] : null"
              :title="byLang('选择站址', multiple ? 'Select sites' : 'Select site')" :extra="extra"
              @add="pick" @close="emit('close')">
    <template #symbol="{ item }"><MarkLegend v-if="item.legend" :size="16" v-bind="item.legend" /></template>
  </CityPicker>
</template>
