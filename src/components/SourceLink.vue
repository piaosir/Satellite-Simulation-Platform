<script setup>
import { ref } from 'vue'
import Icon from './Icon.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps({ link: { type: Object, required: true }, lang: String })
const failed = ref(false)
async function open(event) {
  // 普通网页保留浏览器原生链接。桌面窗口只通过主进程打开台账中的链接。
  if (!window.api) return
  event.preventDefault()
  try { failed.value = !await window.api.app.openReference(props.link.url) }
  catch { failed.value = true }
}
</script>

<template>
  <a v-bind="$attrs" :href="link.url" :title="link.name + ' · ' + link.url" target="_blank" rel="noopener noreferrer"
    draggable="false" @click="open" @auxclick.middle="open">
    <slot>{{ link.name }}</slot><Icon name="external-link" :size="12" />
  </a>
  <span v-if="failed" role="alert">{{ lang === 'en' ? 'Could not open the link.' : '无法打开链接。' }}</span>
</template>

<style scoped>
a { color: var(--accent-ui); text-decoration: none; overflow-wrap: anywhere; }
a:hover, a:focus-visible { text-decoration: underline; text-underline-offset: 3px; }
.app-icon { margin-left: 4px; }
span { color: var(--danger); }
</style>
