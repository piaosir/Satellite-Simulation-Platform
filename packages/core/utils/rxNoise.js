// 接收站留空时的噪温（K）。实际频率决定缺省值，显式的零与自动天空噪温仍由引擎处理。
const STANDARD = Object.freeze({ antenna: 35, receiver: 75 });
const LOW = Object.freeze({ antenna: 30, receiver: 40 });

// 旧库中没有下行频率的记录可能只保留了噪温选择的依据。迁移为数值，旧字段不再随配置往返。
// 再生下行不使用上行频率，故此处只检查下行；双向链路有任何实际频率时都忽略这对迁移值。
function migrateSatelliteNoiseDefaults(form) {
  if (!form || !Object.hasOwn(form, 'frequencyBand')) return form;
  const { frequencyBand, ...sat } = form;
  if ((frequencyBand === 'C' || frequencyBand === 'ExtC') && !String(sat.rxCenterFrequency ?? '').trim()) {
    sat.rxNoiseDefaults = { ...LOW };
  }
  return sat;
}

function hasLegacyNoiseDefaults(sat) {
  return sat.rxNoiseDefaults?.antenna === LOW.antenna && sat.rxNoiseDefaults?.receiver === LOW.receiver;
}

function satelliteNoiseParams(form, downOnly = false) {
  if (String(form.rxCenterFrequency ?? '').trim() || (!downOnly && String(form.centerFrequency ?? '').trim())) return {};
  // 重新构造数值对象，避免将 Vue 的嵌套代理传给 IPC。
  return hasLegacyNoiseDefaults(migrateSatelliteNoiseDefaults(form)) ? { rxNoiseDefaults: { ...LOW } } : {};
}

// 引擎已在接收站快照中记录两个实际温度，旧标签及过渡用的缺省值都不出现在参数快照中。
function snapshotParams(params) {
  if (!Object.hasOwn(params, 'frequencyBand') && !Object.hasOwn(params, 'rxNoiseDefaults')) return params;
  const { frequencyBand, rxNoiseDefaults, ...rest } = params;
  return rest;
}

// 输入为已严格校验的 GHz。保留原先的区间边界与优先级，尤其是上下行跨区间的转发器：
// 先取落在已知范围的上行，再取下行，两者均未落入时按第一个有效频率取值。
function noiseDefaults(inputs, sat) {
  const up = inputs.groundSide === 'down' ? NaN : Number(inputs.centerFrequency);
  const down = inputs.groundSide === 'up' ? NaN : Number(inputs.rxCenterFrequency);
  const u = up > 0 && Number.isFinite(up) ? up * 1000 : NaN;
  const d = down > 0 && Number.isFinite(down) ? down * 1000 : NaN;
  if (!Number.isFinite(u) && !Number.isFinite(d)) {
    return hasLegacyNoiseDefaults(migrateSatelliteNoiseDefaults(sat)) ? LOW : STANDARD;
  }
  if (u >= 5850 && u < 7100) return LOW;
  if (u < 3000 || (u >= 7900 && u < 8400) || (u >= 12750 && u < 14800) ||
      (u >= 17300 && u < 18400) || (u >= 27000 && u < 31000) || u >= 42500) return STANDARD;
  if (d >= 3400 && d < 4200) return LOW;
  if (d < 3000 || (d >= 7200 && d < 7800) || (d >= 10700 && d < 12750) ||
      (d >= 17700 && d < 21200) || (d >= 37500 && d < 42500) || (d >= 47200 && d < 50200)) return STANDARD;
  const f = Number.isFinite(u) ? u : d;
  return f >= 3000 && f < 7100 ? LOW : STANDARD;
}

module.exports = { migrateSatelliteNoiseDefaults, satelliteNoiseParams, noiseDefaults, snapshotParams };
