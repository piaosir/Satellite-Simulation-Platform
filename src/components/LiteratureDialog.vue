<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import AppDialog from './AppDialog.vue'
import Icon from './Icon.vue'
import SourceLink from './SourceLink.vue'
import { getLang, onLangChange } from '../shared/i18n/runtime.js'
import { STD_GROUPS, literatureEntries, searchLiterature } from '../shared/stdLedger.js'

const emit = defineEmits(['close'])
const lang = ref(getLang())
onUnmounted(onLangChange(value => { lang.value = value }))
const en = computed(() => lang.value === 'en')
const query = ref('')
const group = ref('')
const list = ref(null)
const entries = literatureEntries()
const groups = Object.keys(STD_GROUPS).filter(g => entries.some(e => e.group === g))
const matches = computed(() => searchLiterature(entries, query.value))
const rows = computed(() => matches.value.filter(e => !group.value || group.value === e.group))
const categories = computed(() => [
  { key: '', name: en.value ? 'All' : '全部', count: matches.value.length },
  ...groups.map(key => ({ key, name: STD_GROUPS[key][lang.value], count: matches.value.filter(e => e.group === key).length }))
])
watch([query, group], () => { list.value.scrollTop = 0 })
const format = link => /\.pdf(?:$|[#?])|\/pdf\//i.test(link.url) ? 'PDF' : en.value ? 'Web' : '网页'
</script>

<template>
  <AppDialog :width="820" flush initial-focus=".literature-search" @close="emit('close')">
    <template #title><span data-i18n-skip>{{ en ? 'Methods & references' : '计算方法与文献' }}</span></template>
    <div class="literature" data-i18n-skip>
      <div class="toolbar">
        <label class="search-field">
          <Icon name="search" :size="14" />
          <input v-model="query" class="literature-search" type="search"
            :aria-label="en ? 'Search references' : '搜索文献'"
            :placeholder="en ? 'Search by standard, title or method' : '搜索标准编号、文献名称或计算方法'" />
        </label>
        <span role="status">{{ en ? rows.length + (rows.length === 1 ? ' result' : ' results') : '共 ' + rows.length + ' 项' }}</span>
      </div>
      <div class="columns">
        <nav :aria-label="en ? 'Topics' : '分类'">
          <button v-for="c in categories" :key="c.key" :aria-pressed="c.key === group" @click="group = c.key">
            {{ c.name }}<span>{{ c.count }}</span>
          </button>
        </nav>
        <div ref="list" class="records">
          <article v-for="r in rows" :key="r.id">
            <div class="citation">
              <b>{{ r.id }}</b>
              <div class="links">
                <SourceLink v-for="l in r.links" :key="l.url" :link="l" :lang="lang" :aria-label="l.name + ' · ' + format(l)">
                  {{ r.links.length > 1 ? l.name + ' · ' : '' }}{{ format(l) }}
                </SourceLink>
              </div>
            </div>
            <div :title="r.title.en">{{ r.title[lang] }}</div>
            <div class="method">{{ r.use[lang] }}</div>
          </article>
          <div v-if="!rows.length" class="empty">{{ en ? 'No matching references.' : '无匹配文献。' }}</div>
        </div>
      </div>
    </div>
  </AppDialog>
</template>

<style scoped>
.literature { height: min(532px, 100vh - 92px); display: flex; flex-direction: column; }
.toolbar { display: flex; gap: 16px; align-items: center; padding: 10px 16px; border-bottom: 1px solid var(--border);
  color: var(--text-muted); font-size: var(--fs-3); }
.search-field { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 0 8px;
  background: var(--field-bg); border: 1px solid var(--field-border); border-radius: var(--r-ctl); }
.search-field:focus-within { border-color: var(--accent-ui); }
.literature-search { flex: 1; min-width: 0; height: 28px; font: inherit; color: var(--text); background: none; border: 0; outline: none; }
.columns { display: grid; grid-template-columns: min(27%, 190px) 1fr; flex: 1; min-height: 0; }
nav, .records { min-width: 0; overflow: auto; }
nav { border-right: 1px solid var(--border); padding: 6px 0; }
nav button { display: flex; align-items: center; gap: 6px; width: 100%; padding: 7px 12px; text-align: left;
  background: none; border: none; border-left: 3px solid transparent; color: var(--text); font-size: var(--fs-3); cursor: pointer; }
nav button:hover { background: var(--wash-hover); }
nav button:focus-visible { outline-offset: -3px; }
nav [aria-pressed="true"] { border-color: var(--accent-ui); background: var(--accent-ui-weak); color: var(--accent-ui); font-weight: 600; }
nav span { margin-left: auto; font-size: var(--fs-2); font-variant-numeric: tabular-nums; }
.records { background: var(--bg); }
article { margin: 0 16px; padding: 12px 0; line-height: 1.5; font-size: var(--fs-3); overflow-wrap: anywhere; }
article + article { border-top: 1px solid var(--border); }
.citation, .links { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 14px; }
.citation { margin-bottom: 3px; font-size: var(--fs-4); }
.links { margin-left: auto; font-size: var(--fs-3); }
.method { color: var(--text-muted); margin-top: 3px; }
.empty { color: var(--text-muted); padding: 24px; text-align: center; }
</style>
