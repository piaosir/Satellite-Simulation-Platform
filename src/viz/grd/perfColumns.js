import { computed } from 'vue'

export const sourceSatellite = { key: 'satName', label: '源卫星', w: 114 }
export const antennaName = { key: 'antName', label: '天线名称', w: 110 }

// 两张性能表共用星端角度的定义，对地保留两位小数，对星保留三位。
export const satelliteAngles = (fix) => [
  { key: 'scAz', label: '星端方位角', w: 100, num: true, fix, unit: '°', tip: '从源卫星指向目标的方位角（S/C Az），以星下点方向为基准' },
  { key: 'scEl', label: '星端俯仰角', w: 100, num: true, fix, unit: '°', tip: '从源卫星指向目标的俯仰角（S/C El），以星下点方向为基准' }
]

// 计算电平的默认单位为 dB，对地性能表还可切换为功率或电压。
export const performanceMetrics = [
  { key: 'dir', label: '方向性系数', w: 148, num: true, fix: 2, unit: 'dB', tip: '方向图原始读数（Dir），不计增益偏置和路径损耗' },
  { key: 'param', label: '计算电平', w: 100, num: true, fix: 2, unit: 'dB', tip: '按所选极化、增益偏置和路径损耗计算的电平（Parameter）' },
  { key: 'minPt', label: '最低电平', w: 102, num: true, fix: 2, unit: 'dB', tip: '指向误差范围内的最低电平（Min Pointing）' },
  { key: 'maxPt', label: '最高电平', w: 102, num: true, fix: 2, unit: 'dB', tip: '指向误差范围内的最高电平（Max Pointing）' },
  { key: 'xpol', label: '交叉极化载干比', w: 134, num: true, fix: 2, unit: 'dB', tip: '共极化功率与交叉极化功率之比（Xpol C/I）' },
  { key: 'slope', label: '方向图斜率', w: 114, num: true, fix: 2, unit: 'dB/°', tip: '方向图电平随指向角变化的梯度幅值（Slope）' },
  { key: 'ar', label: '极化轴比', w: 96, num: true, fix: 2, unit: 'dB', tip: '极化椭圆长轴与短轴之比（AR）' }
]

// 两张表的 dir 列都使用所选极化的原始读数，门限和表头必须随极化模式一起切换。
export function usePerfColumns(definitions, opts, ctx) {
  const ratioMode = computed(() => {
    const pol = opts.value.sameAsAnt ? ctx.value?.pol : opts.value.pol
    return pol === 'P1/P2' || pol === 'P2/P1'
  })
  const thresholdLabel = computed(() => ratioMode.value ? '极化比门限' : '方向性门限')
  const columnDefs = computed(() => ratioMode.value
    ? definitions.map(c => c.key === 'dir' ? { ...c, label: '极化比', tip: '按所选顺序计算两个极化分量的功率比' } : c)
    : definitions)
  const cols = computed(() => visiblePerfColumns(columnDefs.value, opts.value))
  return { ratioMode, thresholdLabel, columnDefs, cols }
}

export const visiblePerfColumns = (defs, opts) => defs.filter(c => opts?.cols?.[c.key])
