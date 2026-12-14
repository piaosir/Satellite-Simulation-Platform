import { pf } from '../shared/num.js'

// 每个节点独立防抖。请求发出后仍以同一对象为凭，切换站址时立即作废旧回包。
export function createSiteLookup(chains, geoFill, wait = 300) {
  const sites = new Map()
  function forget(id) {
    clearTimeout(sites.get(id)?.timer)
    sites.delete(id)
  }
  function scanSite(nd, mode, keepAltitude = false) {
    const id = nd._id
    const lat = pf(nd.latitude), lon = pf(nd.longitude)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) { forget(id); return }
    const prev = sites.get(id)
    if (mode === 'live' && prev?.lat === lat && prev.lon === lon) return
    forget(id)
    const site = { lat, lon }
    sites.set(id, site)
    if (mode === 'prime') return
    // 坐标变化时就记下读数，等待期间手填的值优先。飞行航点只取降雨率。
    const { rainRate, altitude } = nd
    async function fill() {
      let g
      try { g = await geoFill(lat, lon) } catch { return }
      if (!g || g.locked || sites.get(id) !== site) return
      if (g.rainRate != null && nd.rainRate === rainRate) nd.rainRate = String(g.rainRate)
      if (!keepAltitude && g.altitude != null && nd.altitude === altitude) nd.altitude = String(g.altitude)
    }
    site.start = () => {
      clearTimeout(site.timer)
      site.start = null
      site.pending = fill().finally(() => { site.pending = null })
    }
    site.timer = setTimeout(site.start, wait)
  }
  // 选址后立刻点计算时，提前发出尚在防抖的查询，并等待已经发出的查询。
  async function flushSites() {
    const pending = []
    for (const site of sites.values()) {
      site.start?.()
      if (site.pending) pending.push(site.pending)
    }
    await Promise.all(pending)
  }
  // 读取存档只登记坐标（prime），新场景全部取值（all），编辑时只查变更项（live）。
  function scanSites(mode, fixedHeights) {
    const seen = new Set()
    for (const row of chains) {
      for (const nd of row.nodes) {
        if (nd.kind !== 'es') continue
        seen.add(nd._id)
        scanSite(nd, mode, fixedHeights?.has(nd._id))
      }
    }
    for (const id of sites.keys()) if (!seen.has(id)) forget(id)
  }
  function dispose() {
    for (const id of sites.keys()) forget(id)
  }
  return { scanSite, scanSites, flushSites, dispose }
}
