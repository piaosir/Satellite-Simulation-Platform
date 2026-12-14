import {createApp,h,ref} from 'vue'
import PatternCutsWindow from '../../src/components/PatternCutsWindow.vue'
import { stage, renderer, grd } from './coverage-fixture.js'
const open=ref(true)
window.reopen=()=>{open.value=true}
createApp({render:()=>open.value?h(PatternCutsWindow,{grd,stage,view:()=>renderer,initialKey:'geo',onClose:()=>{open.value=false}}):null}).mount('#app')
