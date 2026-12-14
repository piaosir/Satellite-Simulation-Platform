// T12：使用真实的格式嗅探、导入预览、临时库、IPC 表结构和渲染端取位。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { posAt } from '../../../src/viz/constellation/satPos.js'
import { tableFrom } from '../../../src/viz/constellation/ephemTable.js'
import { scanResource } from '../../../src/viz/joint/engine.js'
import { cachedPositions, evaluator } from '../../../src/viz/joint/physics.js'

const require = createRequire(import.meta.url)
const files = fileURLToPath(new URL('../../../docs/joint/orbits/', import.meta.url))
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sat-joint-orbits-'))
process.env.SATSIM_DATA_DIR = data
process.env.SATSIM_OMM_BUNDLE_DIR = fileURLToPath(new URL('../../../resources/omm/', import.meta.url))
const core = require('../index.js')
const getCore = () => core
const omm = require('../../../electron/services/omm.js')(getCore)
const library = require('../../../electron/services/customSats.js')(getCore)
const service = require('../../../electron/services/ephemImport.js')({ customSats: library, omm, getCore })
const E = require('../utils/ephemFormats.js'), M = require('../utils/ommFormats.js')
const TC = require('../utils/textCodec.js'), EI = require('../utils/ephemInterp.js')
const sat = core.sgp4
const bytes = name => fs.readFileSync(path.join(files, name))
const text = name => TC.decodeText(bytes(name)).text
const start = Date.UTC(2026, 7, 18, 23, 55)
const iss = sat.twoline2satrec('1 25544U 98067A   26230.54791667  .00016717  00000-0  10270-3 0  9004',
  '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391 56354')
const expected = posAt(iss, start).position
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const relay = { id: 'A', entry: { rec: { __fix: { r: [42164.137, 0, 0] } } } }
const plan = { mode: 'geometry', hEx: 0 }
const roundtrip = []
try {
  const names = fs.readdirSync(files, { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name)
  assert.equal(names.length, 12)
  for (const name of names) {
    const [bad] = service.preview([{ name: 'bad.txt', bytes: bytes('invalid/' + name) }])
    assert.equal(bad.ok, false, name)
    assert.ok(bad.errors.length, name)
    service.cancel(bad.token)
  }
  // 无扩展名。一次导入全部合法件，保存到独立临时目录，绝不接触用户库。
  const previews = service.preview(names.map((n, i) => ({ name: 'orbit' + i, bytes: bytes(n) })))
  for (const [i, preview] of previews.entries()) {
    const name = names[i], f = preview.format
    assert.deepEqual(preview.errors, [], name)
    const saved = service.commit(preview.token, { name })
    assert.ok(saved.ok, saved.error)
    const id = saved.group.id
    let entry, epoch = start
    if (preview.kind === 'gp') {
      const row = library.groupRecords(id)[0]
      assert.equal(row.noradId, '25544')
      entry = { rec: sat.omm2satrec(row) }
      assert.ok(dist(posAt(entry, start).position, expected) < .008)
      const back = M.parseEphemeris(M.serializeEphemeris([row], f))
      assert.deepEqual(back.errors, [])
      assert.ok(back.records[0].precision)
      assert.ok(dist(posAt(sat.omm2satrec(back.records[0]), start).position, expected) < .008)
      roundtrip.push(f)
    } else {
      const tables = library.ephemTable(id).sats
      const tab = tableFrom(tables[0])
      assert.ok(tables[0].precision)
      entry = { eph: tab }
      if (f === 'sp3') {
        epoch = Date.UTC(2026, 10, 26) - 18000
        assert.deepEqual(tables.map(x => x.objectId), ['G22', 'G16'])
        assert.equal(tab.t0, epoch)
        assert.ok(posAt(tab, epoch + 2700000, 0))
        assert.equal(posAt(tableFrom(tables[1]), epoch + 2700000, 0), null)
        assert.ok(posAt(tableFrom(tables[1]), epoch + 3600000, 0))
        assert.equal(posAt(library.ephemLookup(id, 'G16'), epoch + 2700000, 0), null)
      } else {
        assert.ok(dist(posAt(entry, start, 0).position, expected) < .001, name)
        if (f === 'cs-eph') assert.equal(preview.encoding, 'gb18030')
        const src = E.parseEphemeris(text(name)).sats
        const back = E.parseEphemeris(E.serializeEphemeris(src, f))
        assert.deepEqual(back.errors, [], name)
        assert.ok(dist(posAt(EI.buildTable(back.sats[0]), start, 0).position, expected) < .001)
        roundtrip.push(f)
      }
      assert.equal(posAt(entry, tab.t0 - 1, 0), null)
      assert.equal(posAt(entry, tab.t1 + 1, 0), null)
    }
    const target = { id: name, entry }
    for (const [source, user] of [[relay, target], [target, relay]]) {
      const { evalAt, opts } = evaluator({ relay: source }, user, plan, cachedPositions())
      const scan = await scanResource(evalAt, epoch, epoch + 600000, opts)
      assert.ok(scan.geometry.length + scan.blocked.length > 0, name)
      assert.equal(scan.computedEndMs, epoch + 600000)
      if (f.startsWith('ccsds-oem')) {
        assert.deepEqual(scan.unknown.map(w => [w.startMs - epoch, w.endMs - epoch]), [[240000, 360000]])
      }
    }
  }
  assert.deepEqual(roundtrip.sort(), [...E.WRITABLE, ...M.FORMATS].sort())

  // 单位、时标、版本、缺失历元、非法时间和 XML 声明。
  const xml = text('ISS-ccsds-oem-xml.xml'), kvn = text('ISS-ccsds-oem-kvn.oem')
  const meters = xml.replace(/<([XYZ])>([^<]+)<\//g, (_, k, v) => '<' + k + ' units="m">' + (+v * 1000) + '</')
    .replace(/<([XYZ]_DOT)>([^<]+)<\//g, (_, k, v) => '<' + k + ' units="m/s">' + (+v * 1000) + '</')
  const normalized = E.parseEphemeris(meters)
  assert.deepEqual(normalized.errors, [])
  assert.ok(dist(posAt(EI.buildTable(normalized.sats[0]), start, 0).position, expected) < 1e-6)
  const stk = text('ISS-stk-e.e')
  assert.equal(E.parseEphemeris(stk.replace(/^DistanceUnit.*$/m, '')).sats[0].p[0], E.parseEphemeris(stk).sats[0].p[0])
  for (const input of [
    xml.replace('version="3.0"', 'version="9.0"'), xml.replace(/<EPOCH>.*?<\/EPOCH>/, ''),
    xml.replace('2026-08-18T23:55:00.000000</EPOCH>', '2026-02-30T23:55:00</EPOCH>'),
    xml.replace('<oem ', '<!DOCTYPE oem><oem '), xml.replace('</stateVector>', ''),
    kvn.replace('CCSDS_OEM_VERS = 3.0', 'CCSDS_OEM_VERS = 4.0'),
    kvn.replace('TIME_SYSTEM = UTC', ''), kvn.replace('REF_FRAME = TEME', 'REF_FRAME = UNSUPPORTED'),
    stk.replace('Meters', 'Miles'), stk.replace('12.0', '99.0'), stk.replace('TEMEOfDate', 'Galactic'),
    text('GPS-c.sp3').replace('#cP', '#aP'), text('GPS-d.sp3').replace('GPS', 'UNK')
  ]) assert.ok(E.parseEphemeris(input).errors.length, input.slice(0, 70))
  const mean = text('ISS-omm-kvn.kvn')
  for (const input of [
    mean.replace('UTC', 'TAI'), mean.replace('TEME', 'J2000'), mean.replace('SGP4', 'SGP4-XP'),
    mean.replace('= 2.0', '= 8.0'), mean.replace('51.6416', '51.6416 [rad]'),
    text('ISS-omm-xml.xml').replace('<ndm ', '<!DOCTYPE ndm><ndm '),
    text('ISS-tle.tle').replace('2 25544', '2 25545')
  ]) assert.ok(M.parseEphemeris(input).errors.length, input.slice(0, 70))
  const doy = M.parseEphemeris(mean.replace('2026-08-18T13:09:00.000288', '2026-230T13:09:00.000288'))
  assert.equal(doy.records[0].epoch, '2026-08-18T13:09:00.000288')
  console.log('T12 星历验证通过，12 种输入 × 正反例、源星与用户星互换，10 种输出回读')
} finally {
  fs.rmSync(data, { recursive: true, force: true })
}
