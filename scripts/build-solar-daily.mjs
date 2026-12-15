// 构建离线日值。输入由下列 DRAO 地址另行下载，运行时不请求网络。
import { readFileSync, writeFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'

const url = 'https://www.spaceweather.gc.ca/solar_flux_data/daily_flux_values/fluxtable.txt'
const file = process.argv[2]
if (!file) throw Error('node scripts/build-solar-daily.mjs fluxtable.txt')
const raw = readFileSync(file)
const years = {}
for (const line of raw.toString('utf8').split(/\r?\n/)) {
  const m = /^(\d{4})(\d{2})(\d{2})\s+(\d{6})\s+\S+\s+\S+\s+([\d.]+)\s+/.exec(line)
  if (!m) continue
  const [, y, month, day, time, obs] = m
  const f = Number(obs)
  const utc = Date.UTC(+y, +month - 1, +day)
  if (!(f > 0) || !Number.isFinite(f) || new Date(utc).toISOString().slice(0, 10) !== [y, month, day].join('-')) continue
  const i = (utc - Date.UTC(+y, 0, 1)) / 86400000
  const data = years[y] ||= []
  // 与 solar-flux-fit/fit.mjs 一致，20 UT 观测值优先，缺测才用同日第一条。
  if (time === '200000' || !data[i]) data[i] = f
}
if (!years[2004] || !years[2025]) throw Error('DRAO 日值表不完整')
const data = {
  source: 'DRAO', url, attribution: 'Solar Radio Monitoring Program, NRC Canada and Natural Resources Canada',
  at: statSync(file).mtime.toISOString(), sha256: createHash('sha256').update(raw).digest('hex'), years
}
writeFileSync(new URL('../resources/space-weather/solar-daily.json', import.meta.url), JSON.stringify(data) + '\n')
