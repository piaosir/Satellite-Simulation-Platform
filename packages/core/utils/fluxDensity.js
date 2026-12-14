// 每跳固定当前载波 EIRP 和斜距。PFD 是接收孔径前的入射通量，不含接收增益、馈线或 G/T。
// ITU-R P.525：EIRP[dBW] − 10 lg(4πd²)，d 用 m。参考带宽折算只在 itu/art21 中做。
function freeSpacePfd(eirp, km) {
  if (!Number.isFinite(eirp) || !Number.isFinite(km) || km <= 0) return null;
  return eirp - 10 * Math.log10(4 * Math.PI * (km * 1000) ** 2);
}

// clearGas 是平台 p=0 的气体吸收。noRain 仍含云和闪烁，不能代替 clearGas。
// 在真空路径上显式传 0，不把缺测当成无损。
function carrierPfd(eirp, km, clearGas, applied, misc) {
  const free = freeSpacePfd(eirp, km);
  const received = loss => [free, loss, misc].every(Number.isFinite) ? free - loss - misc : null;
  return { free, clear: received(clearGas), actual: received(applied) };
}

// GEO 与 NGSO 使用相同的出参。display 同时写入未舍入的 exact 值，
// 使再生单跳、端到端递推与报表不依赖显示精度。缺少规则或查表参数时保留 null。
function writeFluxResults(results, display, up, down, assessment, bandwidthKHz) {
  results.psdBandwidthResult = bandwidthKHz;
  results.uplinkFreePFDResult = up.free;
  results.uplinkClearPFDResult = up.clear;
  results.downlinkFreePFDResult = down.free;
  results.downlinkClearPFDResult = down.clear;
  results.arrivalPFDAtSatelliteResult = display('arrivalPFDAtSatelliteResult', up.actual, 3);
  results.arrivalPFDAtGroundResult = display('arrivalPFDAtGroundResult', down.actual, 2);

  const ref = (key, value) => {
    results[key] = Number.isFinite(value) ? display(key, value, 2) : null;
  };
  ref('pfdFreeSpaceRefBwResult', assessment.pfdRef);
  ref('ituPfdLimitResult', assessment.limit);
  ref('ituPfdMarginResult', assessment.margin);
  ref('ituPfdLimitPerM2', assessment.limitCarrierBw);
  ref('ituPfdBandMarginResult', assessment.bandMargin);
  ref('ituPfdExceptionMarginResult', assessment.exceptionMargin);
  results.ituPfdRefBandwidth = assessment.refBwHz ? String(assessment.refBwHz / 1000) : null;
  results.ituPfdRowResult = assessment.rowId || '';
  results.ituPfdMissingResult = assessment.missing.join(', ');
}

module.exports = { freeSpacePfd, carrierPfd, writeFluxResults };
