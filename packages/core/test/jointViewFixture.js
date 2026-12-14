// T08 隔离渲染入口，仅由 jointView.test.mjs --ui 打包到临时目录。
import { createApp, h, reactive, ref } from 'vue'
import '../../../src/styles/global.css'
import JointResults from '../../../src/components/JointResults.vue'
import { aggregate, compareWindows } from '../../../src/viz/joint/engine.js'

const startMs = Date.UTC(2026,7,18,12), endMs = startMs + 86400000
const win = (a,b) => ({startMs:startMs + a*1000,endMs:startMs + b*1000})
const windows = [win(1200,1220),win(1224,1248),win(43000,43020)]
const paths = [{ relayId:'R', resourceId:'R1', candidates:windows, raw:windows, unknown:[], diagnostics:[] }]
const users = [{ id:'U', name:'ISS', paths, ...aggregate(paths,startMs,endMs) }]
const snapshot = { users, startMs, endMs, resources:[{ id:'R1', relayId:'R', relayName:'A', color:'#1267ac' }], plan:{mode:'geometry'} }
const comparisons = [{userId:'U',resourceId:'R1',service:'X',...compareWindows(windows,[win(1210,1225)],startMs,endMs)}]
const view = reactive({height:320}), now = ref(startMs), stale = ref(false)
window.setStale = value => { stale.value = value }
window.q = s => document.querySelector(s)
window.button = s => Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===s)
window.query = view
window.api = { exportFile:({data}) => { window.png = data; return {ok:true} } }
const onSeek = ms => { window.seek = ms; now.value = ms }
createApp({render:() => h(JointResults,{view, snapshot, comparisons, onSeek, stale:stale.value, nowMs:now.value, tzMode:'utc'})}).mount('#app')
