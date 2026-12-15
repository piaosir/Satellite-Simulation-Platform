<script setup>
defineProps({ block: { type: Object, required: true }, compact: Boolean })
</script>

<template>
  <section class="dt" :class="[{ wide: block.wide, paired: block.halves }, 'cols-' + block.cols]">
    <header :class="{ align: compact && block.heads?.length }">
      <div class="caption">
        <strong><span v-if="block.no" class="no">§{{ block.no }}</span>{{ block.title }}</strong>
        <span v-if="block.meta" class="meta">{{ block.meta }}</span>
      </div>
      <template v-if="compact">
        <span v-for="(h, i) in block.heads" :key="i" class="val">{{ h }}</span>
      </template>
    </header>
    <template v-if="block.halves">
      <div v-for="(half, i) in block.halves" :key="i" class="half">
        <div v-for="(r, j) in half" :key="j" class="line" :class="{ strong: r.strong }">
          <span>{{ r.label }}</span>
          <span class="val" :title="r.cells[0].title" :class="{ bad: r.cells[0].bad }">{{ r.cells[0].text }}</span>
          <span class="unit">{{ r.unit }}</span>
        </div>
      </div>
    </template>
    <template v-else>
      <div v-if="!compact && block.heads.length" class="line heads">
        <span></span>
        <span v-for="(h, i) in block.heads" :key="i" class="val">{{ h }}</span>
      </div>
      <div v-for="(r, j) in block.rows" :key="j" class="line"
        :class="{ strong: r.strong, section: r.section }" :data-field="r.id">
        <span>{{ r.label }}</span>
        <template v-if="!r.section">
          <span v-for="(c, i) in r.cells" :key="i" class="val" :title="c.title" :class="{ bad: c.bad, emphasis: c.emphasis }">{{ c.text }}</span>
          <span v-if="!block.wide" class="unit">{{ r.unit }}</span>
        </template>
      </div>
    </template>
  </section>
</template>

<style scoped>
.dt {
  /* 标签列限宽，宽屏的余量留在单位后面。表头和数据行仍共用列轨。 */
  --label-col: minmax(0, 14em);
  display: grid; grid-template-columns: var(--label-col) minmax(5em, max-content) minmax(3.8em, 1fr);
  text-align: left;
  column-gap: .6em; align-self: start; min-width: 0; overflow-wrap: anywhere;
  border-bottom: 2px solid var(--lb-rule-strong); color: var(--text-muted);
}
.cols-2 { grid-template-columns: var(--label-col) repeat(2, 6.05em) minmax(3.8em, 1fr); }
.cols-3 { grid-template-columns: var(--label-col) repeat(3, 3.9em) minmax(3.8em, 1fr); }
.wide { grid-column: 1 / -1; grid-template-columns: minmax(0, 1fr) repeat(4, 8.5em); }
header { grid-column: 1/-1; padding: 2px 1px 3px; border-bottom: 2px solid var(--lb-rule-strong); align-items: baseline; }
.caption { display: flex; align-items: baseline; gap: 1em; min-width: 0; }
strong { color: var(--text); font-size: calc(var(--lb-fs, 11px) + 1px); }
.no { margin-right: .5em; font-weight: 400; color: var(--text-faint); }
.meta { color: var(--text-muted); }
.align, .line {
  display: grid; grid-column: 1/-1; grid-template-columns: subgrid;
  align-items: baseline; padding-inline: 1px;
}
.line { padding-block: 1px; line-height: 1.5; }
.line:hover { background: var(--surface); }
.val { color: var(--text); font-variant-numeric: tabular-nums; }
.unit { color: var(--text-faint); font-size: calc(var(--lb-fs, 11px) - 1px); }
.align .val, .heads .val { color: var(--text-muted); }
.heads { border-bottom: 1px solid var(--lb-rule); }
.heads .val { font-weight: 600; font-size: calc(var(--lb-fs, 11px) - 1px); }
.strong, .section, .emphasis { color: var(--text); font-weight: 700; }
.strong:not(.strong + .strong), .section { border-top: 1px solid var(--lb-rule-soft); }
.section span { grid-column: 1/-1; }
.bad { font-weight: 700; color: var(--danger); }
.paired { grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 1.5em; }
.half {
  --label-col: minmax(0, min(55%, 9em));
  display: grid; grid-template-columns: var(--label-col) auto; column-gap: .45em; place-content: start;
}
.half:has(.unit:not(:empty)) { grid-template-columns: var(--label-col) auto auto; }
.half .line { padding-inline: 0; }
.half .unit:empty { display: none; }
.half .strong { border: none; }
.half .strong > :first-child, .half .strong .unit { color: var(--text-muted); font-weight: 400; }
@container details (max-width: 51em) {
  .wide { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .wide :is(.line, .align) > :first-child { grid-column: 1/-1; }
}
@container details (max-width: 29em) {
  .paired { grid-template-columns: minmax(0, 1fr); }
  .cols-2 { grid-template-columns: minmax(0, 1fr) repeat(2, 4.3em) 3.4em; }
  .cols-3 { grid-template-columns: minmax(0, 1fr) repeat(3, 3.7em) 3.2em; }
  .dt { column-gap: .35em; }
  .caption { flex-wrap: wrap; gap: .1em .5em; }
}
@container details (max-width: 21em) {
  .dt:not(.paired) { grid-template-columns: repeat(3, minmax(0, 1fr)) 3em; }
  .dt.cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)) 3em; }
  .dt.cols-1 { grid-template-columns: minmax(0, 1fr) auto 3.5em; }
  .dt:is(.cols-2, .cols-3) :is(.line, .align) > :first-child { grid-column: 1/-1; }
}
</style>
