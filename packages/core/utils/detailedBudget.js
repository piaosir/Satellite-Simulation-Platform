// 无图表详细预算、报告、整表复制共用。所有计算使用结果快照，最后一步才换档。
// 旧段的 no、cols、heads 沿用，新增分组排在原编号之后；不写回调用者的段。
const { exactNumber, resultNumber, resourceMetrics, receiverMetrics, visibilityMetrics } = require('./budgetMetrics.js');
const units = require('./adaptiveUnits.js');

const finite = Number.isFinite;
const diff = (a, b) => finite(a) && finite(b) ? a - b : null;
const positive = v => v > 0 && finite(v);
const rawKeys = ['rawUp', 'rawDown', 'rawTotal'];
const displayKeys = ['up', 'down', 'total'];
const numKeys = ['num', 'numDown', 'numTotal'];
const pfdFields = [
  ['ituPfdRefBandwidth', '参考带宽', 'Reference bandwidth', 'kHz'],
  ['pfdFreeSpaceRefBwResult', '自由空间 PFD（参考带宽内）', 'Free-space PFD in reference bandwidth', 'dBW/m²'],
  ['ituPfdLimitResult', 'PFD 限值（参考带宽内）', 'PFD limit in reference bandwidth', 'dBW/m²'],
  ['ituPfdMarginResult', 'PFD 余量', 'PFD margin', 'dB'],
  ['ituPfdLimitPerM2', '载波带宽等效 PFD 限值', 'Equivalent PFD limit in carrier bandwidth', 'dBW/m²'],
  ['ituPfdBandMarginResult', '整带 PFD 余量', 'Whole-band PFD margin', 'dB'],
  ['ituPfdExceptionMarginResult', '例外条件 PFD 余量', 'PFD margin under exception', 'dB']
];
const noiseFields = [
  ['thermalNoiseDensity', '热噪声谱密度', 'Thermal noise density', 'dBm/Hz'],
  ['thermalNoisePower', '带内热噪声功率', 'In-band thermal noise power', 'dBm']
];
const efficiencyFields = [
  ['laserTxEfficiency', '发射光学效率', 'Tx optical efficiency', '%', 'txOpticsEff'],
  ['laserRxEfficiency', '接收光学效率', 'Rx optical efficiency', '%', 'rxOpticsEff']
];
const fmt = (n, places = 4) => {
  if (!finite(n)) return '';
  if (n !== 0 && Math.abs(n) < 0.001) return String(+n.toPrecision(5));
  return String(+n.toFixed(places));
};

function row(id, zh, en, unit, values, places, english) {
  const r = { id, key: zh, label: english ? en : zh, labelEn: en, unit, unitKey: unit,
    kind: 'ref', sign: '', cum: '' };
  for (let i = 0; i < 3; i++) {
    const v = values[i];
    r[rawKeys[i]] = finite(v) ? v : null;
    r[displayKeys[i]] = typeof v === 'string' ? v : fmt(v, places);
    r[numKeys[i]] = finite(v) ? Number(r[displayKeys[i]]) : null;
  }
  return r;
}

function detailedSegments(ctx, generated, supplied, dict) {
  const src = ctx.results || {};
  const exact = key => exactNumber(src, key);
  const num = key => resultNumber(src, key);
  const input = key => Object.hasOwn(src.exact || {}, key) || Object.hasOwn(src, key)
    ? exact(key) : ctx.effectiveInputs?.[key];
  const english = ctx.lang === 'en';
  const tr = (zh, en) => english ? en : zh;
  const type = src.linkType || (ctx.orbitType === 'E2E' ? 'chain' : ctx.orbitType === 'REGEN' ? ctx.regenMode || 'uplink' : '');
  const mode = src.solveMode || ctx.mode || '';
  const transparent = !type;
  const up = transparent || type === 'uplink', down = transparent || type === 'downlink';
  const isl = type === 'isl', laser = type === 'laser', chain = type === 'chain';
  const ntn = !!src.phyKindResult;
  const segments = generated;
  // 保留无快照的旧记录及外部定制段。已带明细的本次结果可直接按新语言/单位重建。
  const old = Array.isArray(supplied) ? supplied.filter(s => s && Array.isArray(s.rows)) : [];
  const legacy = old.filter(s => !s.detailed && !segments.some(g => g.id === s.id));
  if (!segments.length && old.length) return old.map(s => ({ ...s, rows: s.rows.map(r => ({ ...r })) }));
  if (!segments.length) return [];
  const get = id => segments.find(s => s.id === id);
  function append(group, id, zh, en, unit, value, places) {
    if (value == null || value === '' || value === '-' || (typeof value === 'number' && !finite(value))) return;
    const seg = get(group);
    if (!seg || seg.rows.some(r => r.id === id)) return;
    seg.rows.push(row(id, zh, en, unit, [value], places, english));
  }
  function rename(group, id, zh, en) {
    const r = get(group)?.rows.find(item => item.id === id);
    if (r) Object.assign(r, { label: tr(zh, en), key: zh, labelEn: en });
  }
  const perf = get('performance');
  const addPerf = (...args) => append('performance', ...args);
  const addRes = (...args) => append('resources', ...args);
  const addCarrier = (...args) => append('carrier', ...args);
  if (perf) Object.assign(perf, { solveMode: mode, linkType: type });

  // 微波和激光星间段原表只有单程时延。
  const delay = exact(chain ? 'e2eDelayResult' : 'linkDelayResult');
  const rttGroup = get('satellite') || perf;
  const rtt = rttGroup?.rows.find(r => r.id === '#链路时延(往返 RTT)');
  if (rtt) {
    rtt.id = 'estimatedRTT';
    rename(rttGroup.id, rtt.id, '估算 RTT', 'Estimated RTT');
  } else if (delay != null && delay >= 0) addPerf('estimatedRTT', '估算 RTT', 'Estimated RTT', 'ms', delay * 2);

  if (!laser && !chain) {
    if (!ntn) {
      const rs = src.rsCodeResult;
      if (rs != null) addCarrier('rsCodeResult', '帧效率', 'Frame efficiency', '', rs);
      const symbol = exact('symbolRateResult'), rate = exact('infoRateResult'), bw = exact('allocBandwidthResult');
      if (positive(symbol)) {
        if (positive(rate)) addCarrier('netBitsPerSymbol', '每符号净比特数', 'Net bits per symbol', 'bit/sym', rate / symbol);
        if (positive(bw)) addCarrier('bandwidthFactor', '带宽系数', 'Bandwidth factor', '', bw / symbol);
      }
    } else {
      addCarrier('phyKindResult', '体制', 'Air interface', '', src.phyKindResult === 'nr' ? 'NR NTN' : 'NB-IoT NTN');
      // NTN 采用 SNR，Es/(N₀+I₀) 只是同值的内核别名。
      if (perf?.rows.some(r => r.id === 'snrActualResult')) perf.rows = perf.rows.filter(r => r.id !== 'esnoActualResult');
    }
    addPerf('carrierTotalCT', transparent ? '合成等效 C/T' : '等效 C/T',
      transparent ? 'Combined equivalent C/T' : 'Equivalent C/T', 'dBW/K', num('carrierTotalCT'));
    addPerf('carrierThresholdCT', 'C/T 门限', 'C/T threshold', 'dBW/K', num('carrierThresholdCT'));
    for (const [leg, zh, en] of [['uplink', '上行', 'Uplink'], ['downlink', '下行', 'Downlink']]) {
      if (leg === 'uplink' ? !up : !down) continue;
      const thermal = exact(leg + 'ThermalCN'), ci = exact(leg + 'InterferenceCN');
      const loss = leg === 'downlink' ? exact('downlinkInterferenceLossResult') : diff(thermal, exact('uplinkCN'));
      addPerf(leg + 'IN', zh + '等效 I/N', en + ' equivalent I/N', 'dB', diff(thermal, ci));
      addPerf(leg + 'InterferenceLossResult', zh + '干扰损失', en + ' interference loss', 'dB', loss);
    }
  }

  if (mode === 'margin') {
    const target = input('targetMargin');
    if (finite(target) && exact('linkmargin') != null && Math.abs(target - exact('linkmargin')) > 1e-7) {
      addPerf('targetMargin', '给定余量', 'Specified margin', 'dB', target);
    } else rename('performance', 'linkmargin', '链路余量（给定）', 'Link margin (specified)');
  } else if (mode === 'power') {
    if (up) rename('resources', 'paRecommendation', '功放功率（给定）', 'Specified PA power');
    if (type === 'downlink') rename('resources', 'gOverTeResult', '给定晴空 G/T', 'Specified clear-sky G/T');
  } else if (mode === 'balance') {
    rename('performance', 'linkmargin', '链路余量（功带平衡）', 'Link margin at balance');
  } else if (mode === 'overbalance') {
    addRes('overDb', '平衡点超发量', 'Power above balance', 'dB', input('overDb'));
  }

  if (transparent) {
    const m = resourceMetrics(src);
    addRes('powerCarrierLimit', '功率约束同型载波上限', 'Carrier limit by power', '', m.powerCarrierLimit);
    addRes('bandwidthCarrierLimit', '带宽约束同型载波上限', 'Carrier limit by bandwidth', '', m.bandwidthCarrierLimit);
    addRes('powerBandwidthRatio', '功带比', 'Power-to-bandwidth usage ratio', 'dB', m.powerBandwidthRatio);
    addRes('balanceMargin', '功带平衡余量', 'Power-bandwidth balance margin', 'dB', m.balanceMargin);
    addRes('balancePower', '平衡点功放功率', 'PA power at balance', 'W', m.balancePower);
    addRes('uplinkPowerRatioResult', '上行雨功率需求', 'Power usage in uplink rain', '%', num('uplinkPowerRatioResult'));
    addRes('downlinkPowerRatioResult', '下行雨功率需求', 'Power usage in downlink rain', '%', num('downlinkPowerRatioResult'));
    addRes('uplinkFadeResult', '上行雨致增量', 'Uplink rain increment', 'dB', num('uplinkFadeResult'));
    const residual = diff(exact('uplinkFadeResult'), exact('UPCmarginResult'));
    if (residual != null) addRes('upcResidual', 'UPC 补偿后残余衰减', 'Residual attenuation after UPC', 'dB', Math.max(0, residual));
    addRes('nominalPowerResult', '上行基准输出功率', 'Nominal uplink power', 'dBW', num('nominalPowerResult'));
    addRes('appliedUpcResult', '上行实际补偿量', 'Applied UPC', 'dB', num('appliedUpcResult'));
    append('interference', 'wetXpolUplinkFactorResult', '上行有效 XPI（预测）', 'Predicted effective uplink XPI', 'dB', num('wetXpolUplinkFactorResult'));
    append('interference', 'wetXpolDownlinkFactorResult', '下行有效 XPI（预测）', 'Predicted effective downlink XPI', 'dB', num('wetXpolDownlinkFactorResult'));
  }

  if (up || down) {
    const v = visibilityMetrics(src);
    if (v.visibilityPct != null) {
      addPerf('visibilityPct', transparent ? '共同可见率' : '单星可见率',
        transparent ? 'Joint visibility' : 'Single-satellite visibility', '%', v.visibilityPct, 7);
      addPerf('visibleAvailability', '可见期传播可用度', 'Propagation availability while visible', '%', v.visibleAvailability, 7);
      addPerf('systemAvailabilityResult', '全年估计可用度', 'Estimated annual availability', '%', v.annualAvailability, 7);
      rename('performance', 'systemAvailabilityResult', '全年估计可用度', 'Estimated annual availability');
      addPerf('invisibleHours', '年不可见时长', 'Annual time out of view', 'h', v.invisibleHours);
      addPerf('visibleOutageMinutes', '可见期内传播中断', 'Annual propagation outage while visible', 'min', v.visibleOutageMinutes);
    }
    const dirs = transparent ? ['uplink', 'downlink'] : [type];
    const pair = (group, suffix, zh, en, unit, s8Key) => {
      const seg = get(group);
      if (!seg) return;
      const values = dirs.map(leg => {
        const stat = src[leg + 'S8'];
        return s8Key ? stat?.applied && !stat.degenerate ? stat[s8Key] : null : num(leg + suffix);
      });
      if (values.some(finite)) seg.rows.push(row(dirs[0] + suffix, zh, en, unit, values, 4, english));
    };
    pair('geometry', 'StationAltitudeResult', '地球站海拔', 'Station altitude', 'km');
    pair('propagation', 'ExceedanceResult', v.visibilityPct == null ? '年超越概率' : '可见期超越概率',
      v.visibilityPct == null ? 'Annual exceedance probability' : 'Exceedance probability while visible', '%');
    pair('propagation', 'RainRateResult', '降雨率 R₀.₀₁', 'Rain rate R₀.₀₁', 'mm/h');
    pair('propagation', 'EffectiveLengthResult', '有效降雨路径长度', 'Effective rain path length', 'km');
    pair('propagation', 'Rain001Result', '降雨衰减 A₀.₀₁', 'Rain attenuation A₀.₀₁', 'dB');
    pair('propagation', 'TiltResult', '极化倾角', 'Polarization tilt', '°');
    pair('propagation', 'MinAttenuation', '最低仰角总衰减', 'Attenuation at minimum elevation', 'dB', 'attenAtMinElev');
    pair('propagation', 'StatAttenuation', '统计总衰减', 'Statistical attenuation', 'dB', 'atten');
    pair('propagation', 'StatDifference', '最低仰角与统计衰减差', 'Minimum-elevation excess attenuation', 'dB', 'overestimateAtMinElev');
    if (up) addPerf('uplinkCarrierLevel', '到达卫星载波电平', 'Carrier level at satellite', 'dBW', num('uplinkCarrierLevel'));
    if (type === 'uplink') addPerf('uplinkCN0Result', '上行热噪声 C/N₀', 'Uplink thermal C/N₀', 'dB·Hz', num('uplinkCN0Result'));
    if (type === 'downlink') append('geometry', 'theta3', '半功率波束宽度', 'Half-power beamwidth', '°', num('theta3'));
  }

  if (down) {
    const m = receiverMetrics(src);
    const addRx = (...args) => append('noise', ...args);
    addRx('rxInputDbm', '输入载波功率', 'Input carrier power', 'dBm', m.rxInputDbm);
    for (const [id, zh, en, unit] of noiseFields) addRx(id, zh, en, unit, m[id]);
    if (transparent) {
      addRx('wetGTResult', '接收 G/T（预测）', 'Predicted receive G/T', 'dB/K', num('wetGTResult'));
      addRx('gOverTdegradationResult', 'G/T 劣化（预测）', 'Predicted G/T degradation', 'dB', num('gOverTdegradationResult'));
      addRx('wetSystemNoiseTempKResult', '预测系统噪声温度', 'Predicted system temperature', 'K', num('wetSystemNoiseTempKResult'));
      const paths = get('propagation');
      for (const [suffix, label, labelEn] of [
        ['TotalAttenuationResult', '总大气衰减（预测）', 'Predicted atmospheric loss'],
        ['TotalPathLossResult', '总路径损耗（预测）', 'Predicted path loss']
      ]) {
        const id = 'downlink' + suffix, u = num('uplink' + suffix), d = num(id);
        if (!paths || d == null || num('downlinkAppliedPathLossResult') == null) continue;
        const predicted = row(id, label, labelEn, 'dB', [u, d], 4, english);
        const prior = paths.rows.find(r => r.id === id || r.id === 'uplink' + suffix);
        if (prior) Object.assign(prior, predicted);
        else paths.rows.push(predicted);
      }
    }

    const rule = src.ituPfdRowResult || '';
    const pfd = { id: 'pfd', title: tr('下行 PFD', 'Downlink PFD'), titleZh: '下行 PFD',
      cls: 'result', cols: 1, no: segments.length + 1, rows: [], rule };
    segments.push(pfd);
    for (const [id, zh, en, unit] of pfdFields) append('pfd', id, zh, en, unit, num(id));
    if (!pfd.rows.length) segments.pop();
    else append('pfd', 'ituPfdRowResult', 'PFD 条款', 'PFD provision', '', rule);
  }

  if (isl) {
    const ci = num('islCIResult');
    if (ci == null) {
      rename('performance', 'actualIslCN0', '星间 C/N₀', 'ISL C/N₀');
      rename('performance', 'ebnoActualResult', 'Eb/N₀', 'Eb/N₀');
      rename('performance', 'esnoActualResult', 'Es/N₀', 'Es/N₀');
    } else {
      const thermal = exact('islPerHopThermalCNResult');
      addPerf('islPerHopThermalCNResult', '星间 C/N（热噪声）', 'ISL thermal C/N', 'dB', num('islPerHopThermalCNResult'));
      addPerf('islCIResult', '星间 C/I', 'ISL C/I', 'dB', ci);
      addPerf('islIN', '星间等效 I/N', 'ISL equivalent I/N', 'dB', diff(thermal, exact('islCIResult')));
      addPerf('islInterferenceLossResult', '星间干扰损失', 'ISL interference loss', 'dB', diff(thermal, exact('islPerHopCNResult')));
    }
  }
  if (laser) {
    for (const [id, zh, en, unit, field] of efficiencyFields) {
      const value = ctx.effectiveInputs?.linkParams?.[field];
      const pct = Object.hasOwn(src.exact || {}, id) ? exact(id) : positive(value) && value <= 1 ? value * 100 : null;
      if (pct > 0 && pct <= 100) addCarrier(id, zh, en, unit, pct);
    }
  }
  if ((isl || laser) && String(src.islManualGeomResult) === '1') {
    for (const s of [get('geometry'), perf]) {
      if (s) s.rows = s.rows.filter(r => !['islVisibleFracResult', 'systemAvailabilityResult', 'interruptionMinutes', 'interruptionHours'].includes(r.id));
    }
  }
  if (chain) chainDetails(segments, src, english, rename, addPerf);
  const weather = get('weather');
  if (weather) {
    weather.cols = 3;
    weather.heads.push(tr('差值', 'Change'));
    for (const r of weather.rows) {
      const delta = diff(r.rawDown, r.rawUp);
      r.rawTotal = delta;
      r.total = delta == null ? '' : delta.toFixed(2).replace(/^-0\.00$/, '0.00');
      r.numTotal = delta == null ? null : Number(r.total);
    }
  }

  for (const s of segments) {
    s.detailed = true;
    s.titleEn = dict[s.titleZh] || (s.id === 'pfd' ? 'Downlink PFD' : s.title);
    for (const r of s.rows) {
      const label = r.key.replace(/^(up|down|total)·/, '');
      r.labelEn ||= dict[label] || r.label;
      for (const key of rawKeys) if (!finite(r[key])) r[key] = null;
      // 闭式解常留约 1e−14 dB 的浮点尾差，计算和 Excel 原值不动。
      if (s.role !== 'cascade' && r.unit === 'dB' && finite(r.rawUp) && Math.abs(r.rawUp) < 1e-10 && r.rawUp !== 0) {
        r.up = '0';
        r.num = 0;
      }
    }
  }
  if (ctx.adaptUnits) adaptDetails(segments);
  // 补入已有快照独有的分组，不按数组位置覆盖当前链路的数据。
  for (const s of legacy) {
    if (!s.id || !get(s.id)) segments.push({ ...s, rows: s.rows.map(r => ({ ...r })) });
  }
  return segments;
}

// 混合链逐跳按原生量比较。有效门限已含解调实现损失，跳余量直接读内核。
function chainDetails(segments, src, english, rename, addPerf) {
  const summary = segments.find(s => s.id === 'segments');
  if (!summary) return;
  summary.cols = 3;
  summary.heads = english ? ['Received', 'Effective threshold', 'Margin (dB)'] : ['实收', '有效门限', '跳余量 (dB)'];
  const sgById = new Map(src.segments.map(s => ['#seg' + s.no, s]));
  for (const r of summary.rows) {
    const sg = sgById.get(r.id);
    if (!sg) continue;
    const unit = sg.laser ? 'dBm' : 'dB';
    const keys = [sg.laser ? 'prxResult' : 'cnResult', sg.laser ? 'preqEffResult' : 'thresholdEffResult', 'marginResult'];
    Object.assign(r, { segNo: sg.no, laser: !!sg.laser, implLoss: resultNumber(sg, 'demodLossResult'),
      unit, unitKey: unit, colUnits: [unit, unit, 'dB'], labelEn: 'Hop ' + sg.no + ' ' + sg.fromName + ' → ' + sg.toName });
    keys.forEach((key, i) => {
      const n = resultNumber(sg, key);
      r[rawKeys[i]] = exactNumber(sg, key);
      r[displayKeys[i]] = n == null ? '' : n.toFixed(2);
      r[numKeys[i]] = n == null ? null : Number(r[displayKeys[i]]);
    });
  }
  rename('performance', '#最弱跳', '最小余量跳', 'Minimum-margin hop');
  rename('performance', 'e2eBerResult', '端到端设计 BER', 'End-to-end design BER');
  const weak = sgById.get('#seg' + src.weakestSegment);
  if (weak) {
    const unit = weak.laser ? 'dBm' : 'dB';
    addPerf('weakestReceived', weak.laser ? '最小余量跳接收光功率' : '最小余量跳 C/(N+I)',
      weak.laser ? 'Optical power at minimum margin' : 'C/(N+I) at minimum margin',
      unit, resultNumber(weak, weak.laser ? 'prxResult' : 'cnResult'));
    addPerf('weakestThreshold', '最小余量跳有效门限', 'Effective threshold at minimum margin',
      unit, resultNumber(weak, weak.laser ? 'preqEffResult' : 'thresholdEffResult'));
    addPerf('weakestDemodLoss', '最小余量跳实现损失', 'Implementation loss at minimum margin',
      'dB', resultNumber(weak, 'demodLossResult'));
  }

  // 逐段 PFD 已经由递推引擎调整到该段的工作点，不再套用探针原来的 EIRP。
  const geometry = segments.find(s => s.id === 'geometry');
  if (!geometry) return;
  const hops = new Map((src.hops || []).map((h, i) => [(h.index ?? i) + 1, h]));
  geometry.rows = geometry.rows.flatMap((r, i, rows) => {
    const h = hops.get(r.groupNo);
    if (!h || rows[i + 1]?.groupNo === r.groupNo) return [r];
    const more = [];
    const include = (fields, data) => {
      for (const [id, zh, en, unit] of fields) {
        const n = resultNumber(data, id);
        if (n == null) continue;
        const extra = row('hop' + r.groupNo + '.' + id, zh, en, unit, [n], 4, english);
        more.push({ ...extra, groupNo: r.groupNo });
      }
    };
    if (h.type === 'down') {
      include(pfdFields, h);
      include(noiseFields, receiverMetrics({ ...h.exact, downlinkThermalCN: h.exact?.thermalCNResult }));
    } else if (h.type === 'laser') {
      include(efficiencyFields, h);
      include([
        ['laserPointErrTxResult', '发射指向误差', 'Tx pointing error', 'µrad'],
        ['laserPointErrRxResult', '接收指向误差', 'Rx pointing error', 'µrad']
      ], h);
    }
    return [r, ...more];
  });
}

// 自适应换档与瀑布使用同一档位选择。参考表从原数换算，级联保持原显示精度。
function adaptDetails(segments) {
  for (const s of segments) {
    for (const r of s.rows) {
      const cascade = s.role === 'cascade';
      const values = rawKeys.map((k, i) => (cascade ? null : r[k]) ?? r[numKeys[i]]);
      const convert = units.pickColumn(values.filter(finite), r.unit, true);
      if (cascade) {
        const prior = r.unit;
        units.adaptSegments([{ cols: s.cols, rows: [r] }], true);
        if (!convert || prior === r.unit || r.unit !== convert.unit) continue;
      } else if (convert) {
        r.label = r.label.replace('(' + r.unit + ')', '(' + convert.unit + ')');
        r.unit = r.unitKey = convert.unit;
      } else continue;
      for (let i = 0; i < 3; i++) {
        if (!finite(values[i])) continue;
        if (finite(r[rawKeys[i]])) r[rawKeys[i]] = convert.conv(r[rawKeys[i]]);
        if (cascade) continue;
        r[displayKeys[i]] = fmt(convert.conv(values[i]));
        r[numKeys[i]] = Number(r[displayKeys[i]]);
      }
    }
    if (s.id === 'noise' && s.rows.some(r => r.id === 'rxInputDbm')) {
      s.rows = s.rows.filter(r => r.id !== 'rxInputPowerResult' || r.unit !== 'dBm');
    }
  }
}

module.exports = { detailedSegments };
