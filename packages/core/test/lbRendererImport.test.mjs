// Node 可以直接导入 CommonJS 默认值，但开发窗口接收的是 Vite 返回的浏览器模块。
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import config from '../../../electron.vite.config.mjs'
import core from '../utils/itu/probability.js'

const server = await createServer({
  ...config.renderer,
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }
})
try {
  const entry = '/shared/lbSla.js'
  await server.transformRequest(entry)
  const sla = await server.moduleGraph.getModuleByUrl(entry)
  const dependency = [...sla.importedModules].find(m => m.file?.endsWith('/itu/probability.js'))
  assert.ok(dependency, '预算窗口未解析到共用概率模块')
  const { code } = await server.transformRequest(dependency.url)
  const { default: browser } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
  assert.equal(typeof browser?.worstMonth, 'function', '浏览器模块缺少默认导出')
  for (const a of [100, 99.999, 99.9, 97, 70, 50]) {
    assert.equal(browser.worstMonth(browser.exceedance(a)), core.worstMonth(core.exceedance(a)))
  }
  console.log('PASS  四个预算窗口共用的 SLA 概率模块可在 Vite 开发模式加载')
} finally {
  await server.close()
}
