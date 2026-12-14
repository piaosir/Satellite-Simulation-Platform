import {onBeforeUnmount,ref} from 'vue'
import {getLang,onLangChange} from '../shared/i18n/runtime.js'
export function useLanguage(){
  const lang=ref(getLang())
  const off=onLangChange(()=>{lang.value=getLang()})
  onBeforeUnmount(off)
  return (zh,en)=>lang.value==='en'?en:zh
}

export function coverageMetricLabels(t, ratio) {
  return {
    dir: ratio ? t('极化比', 'Polarization ratio') : t('方向性系数', 'Directivity'),
    gain: t('增益', 'Gain'),
    param: t('计算电平', 'Calculated level'),
    rel: t('相对峰值电平', 'Relative level'),
    atten: t('相对峰值衰减', 'Attenuation from peak'),
    xpd: t('交叉极化鉴别度（XPD）', 'XPD'),
    ar: t('极化轴比（AR）', 'AR'),
    slope: t('方向图斜率', 'Pattern slope'),
    eirp: t('等效全向辐射功率（EIRP）', 'EIRP'),
    gt: t('接收品质因数（G/T）', 'G/T'),
    pfd: t('功率通量密度（PFD）', 'PFD')
  }
}
