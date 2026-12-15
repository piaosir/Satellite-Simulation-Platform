import pathFields from '../../packages/core/utils/itu/pathFields.json' with { type: 'json' }
// 引擎出参的中文名与单位（自定义列的字段池用；GEO / NGSO / 再生式三体制共用一张表）。
//
// 为什么要有这张表：引擎结果是个 160+ 项的扁平对象，键名是 ASCII 驼峰（xpdrIntermodCTResult）。
// 自定义列要让用户按名字挑字段，就不能把裸键名端上去——那既读不懂也标不出单位（单位是量纲演算
// 的输入，缺了整列口径就成「无量纲」）。lbOutputDefs 那份是【策展短名单】（可绘的、进图表的），
// 这份是【全量词表】：凡引擎出的数值键都要有名有单位。
//
// 命名与详细预算/报表同源（术语取自 utils/waterfallBuilder.js 的行标签）：同一个量在瀑布里叫什么，
// 这里就叫什么，不另起一套。单位一律写引擎出参本身的口径（不做 W↔mW 那套显示自适应）。
//
// 分组即「插入字段」下拉里的分组，次序即组内次序。
// ★ 新增引擎出参时这里要跟着加：packages/core/test/lbCustomCols.test.mjs 钉死了三体制 100% 覆盖，
//   漏了会直接测试失败（那条断言就是防止裸键名重新漏进界面）。

const G = (title, items) => items.map(([key, label, unit]) => ({ key, label, unit, group: title }))

const RESULT_LABEL_LIST = [
  ...G('载波与调制', [
    ['infoRateResult', '信息比特率', 'kbit/s'],
    ['carrierRateResult', '编码后比特率', 'kbit/s'],
    ['symbolRateResult', '符号速率', 'ksps'],
    ['ChipRateResult', '码片速率', 'kcps'],
    ['allocBandwidthResult', '分配带宽', 'kHz'],
    ['PowerBWResult', '功率等效带宽', 'kHz'],
    ['noiseBW', '噪声带宽', 'kHz'],
    ['RXnoiseBW', '等效噪声带宽 10·lgB', 'dB·Hz'],
    ['spectralEfficiencyResult', '频谱效率', 'bit/s/Hz'],
    ['modulationFactorResult', '每符号比特数', ''],
    ['fecResult', 'FEC 码率', ''],
    ['rsCodeResult', 'RS 码率', ''],
    ['berResult', '误比特率', ''],
    ['ebnoResult', '门限 Eb/N₀', 'dB'],
    ['esnoResult', '门限 Es/N₀', 'dB'],
    ['ebnoActualResult', 'Eb/(N₀+I₀)（实际）', 'dB'],
    ['esnoActualResult', 'Es/(N₀+I₀)（实际）', 'dB'],
    // 3GPP NTN（snr 口径）：与上面两行同一个物理量，按体制换名字（每 RE SNR ≡ Es/N₀ ≡ 占用带宽内 C/N）
    ['snrThresholdResult', '门限 SNR（表值）', 'dB'],
    ['snrThresholdEffResult', '门限 SNR', 'dB'],
    ['snrActualResult', 'SNR（实际）', 'dB'],
    ['noiseBwResult', '占用带宽', 'kHz'],
    ['phyBandResult', 'NTN 频段', ''],
    ['phyBlerResult', '目标 BLER', '%'],
    ['phyCodeRateResult', '有效码率', ''],
    ['phyRepResult', '重复次数', ''],
    ['phyTbsResult', 'TBS', 'bit'],
    ['phyDescResult', '物理层配置', ''],
    // 物理层逐项（详细计算结果按体制换标签用；这里给的是通用名，链路表列头不随行变）
    ['phyDirTextResult', '传输方向', ''],
    ['phyScsResult', '子载波间隔', 'kHz'],
    ['phyUnitsResult', 'PRB 数 / 子载波数', ''],
    ['phySpanResult', '子帧数 / RU 数', ''],
    ['phyMcsResult', 'MCS / I_TBS', ''],
    ['marginResult', '系统余量（输入）', 'dB']
  ]),
  ...G('链路质量', [
    ['linkmargin', '链路余量', 'dB'],
    ['carrierTotalCN', '合计 C/(N+I)', 'dB'],
    ['thresholdCN', '门限 C/N', 'dB'],
    ['uplinkCN', '上行 C/(N+I)', 'dB'],
    ['downlinkCN', '下行 C/(N+I)', 'dB'],
    ['uplinkThermalCN', '上行 C/N（热噪声）', 'dB'],
    ['downlinkThermalCN', '下行 C/N（热噪声）', 'dB'],
    ['uplinkInterferenceCN', '上行 C/I', 'dB'],
    ['downlinkInterferenceCN', '下行 C/I', 'dB'],
    ['uplinkWithIslCN', '上行 C/N（含 ISL）', 'dB'],
    ['carrierTotalCN0', '合计 C/(N₀+I₀)', 'dB·Hz'],
    ['carrierTotalCT', '合计 C/T', 'dBW/K'],
    ['carrierThresholdCN0', '门限 C/N₀', 'dB·Hz'],
    ['carrierThresholdCT', '门限 C/T', 'dBW/K'],
    ['actualUplinkCT', '载波上行 C/T', 'dBW/K'],
    ['actualUplinkCN0', '载波上行 C/(N₀+I₀)', 'dB·Hz'],
    ['actualDownlinkCT', '载波下行 C/T', 'dBW/K'],
    ['actualDownlinkCN0', '载波下行 C/(N₀+I₀)', 'dB·Hz']
  ]),
  ...G('C/T · C/N₀ 分项', [
    ['uplinkCTResult', '上行热噪声 C/T', 'dBW/K'],
    ['uplinkCN0Result', '上行热噪声 C/N₀', 'dB·Hz'],
    ['downlinkCTResult', '下行热噪声 C/T', 'dBW/K'],
    ['downlinkCN0Result', '下行热噪声 C/N₀', 'dB·Hz'],
    ['downlinkTotalCTResult', '下行总 C/T（含干扰）', 'dBW/K'],
    ['totalCTResult', '总 C/T（含干扰）', 'dBW/K'],
    ['totalCN0Result', '总 C/(N₀+I₀)（含干扰）', 'dB·Hz'],
    ['totalCTRainResult', '总 C/T（含干扰·降雨）', 'dBW/K'],
    ['totalCN0RainResult', '总 C/(N₀+I₀)（含干扰·降雨）', 'dB·Hz']
  ]),
  ...G('干扰分项', [
    ['aciUplinkCIResult', '上行邻道干扰 C/I', 'dB'],
    ['adjUplinkCIResult', '上行邻星干扰 C/I', 'dB'],
    ['hpaIntermodCIResult', '上行互调干扰 C/I', 'dB'],
    ['aciDownlinkCIResult', '下行邻道干扰 C/I', 'dB'],
    ['adjDownlinkCIResult', '下行邻星干扰 C/I', 'dB'],
    ['xpdrIntermodCIResult', '下行互调干扰 C/I', 'dB'],
    ['downlinkInterferenceLossResult', '下行干扰损失 ACI/ASI/XPI/IM', 'dB'],
    ['aciUplinkCTResult', '上行邻道干扰 C/T', 'dBW/K'],
    ['aciUplinkCN0Result', '上行邻道干扰 C/I₀', 'dB·Hz'],
    ['adjUplinkCTResult', '上行邻星干扰 C/T', 'dBW/K'],
    ['adjUplinkCN0Result', '上行邻星干扰 C/I₀', 'dB·Hz'],
    ['xpolUplinkCTResult', '上行交叉极化 C/T', 'dBW/K'],
    ['xpolUplinkCN0Result', '上行交叉极化 C/I₀', 'dB·Hz'],
    ['hpaIntermodCTResult', '功放互调 C/T', 'dBW/K'],
    ['hpaIntermodCN0Result', '功放互调 C/I₀', 'dB·Hz'],
    ['aciDownlinkCTResult', '下行邻道干扰 C/T', 'dBW/K'],
    ['aciDownlinkCN0Result', '下行邻道干扰 C/I₀', 'dB·Hz'],
    ['adjDownlinkCTResult', '下行邻星干扰 C/T', 'dBW/K'],
    ['adjDownlinkCN0Result', '下行邻星干扰 C/I₀', 'dB·Hz'],
    ['xpolDownlinkCTResult', '下行交叉极化 C/T', 'dBW/K'],
    ['xpolDownlinkCN0Result', '下行交叉极化 C/I₀', 'dB·Hz'],
    ['xpdrIntermodCTResult', '转发器互调 C/T', 'dBW/K'],
    ['xpdrIntermodCN0Result', '转发器互调 C/I₀', 'dB·Hz'],
    ['wetXpolUplinkFactorResult', '有雨上行有效 XPI', 'dB'],
    ['wetXpolDownlinkFactorResult', '有雨下行有效 XPI', 'dB'],
    ['uplinkRainXPDResult', '上行雨致 XPD', 'dB'],
    ['downlinkRainXPDResult', '下行雨致 XPD', 'dB'],
    ['uplinkPredictedRainXPDResult', '上行雨致 XPD 预测值', 'dB'],
    ['downlinkPredictedRainXPDResult', '下行雨致 XPD 预测值', 'dB'],
    ['uplinkEstimatedRainXPDResult', '上行雨致 XPD 估算值', 'dB'],
    ['downlinkEstimatedRainXPDResult', '下行雨致 XPD 估算值', 'dB'],
    ['appliedUplinkRainXpd', '工况上行雨致 XPD', 'dB'],
    ['appliedDownlinkRainXpd', '工况下行雨致 XPD', 'dB'],
    ['effectiveXpolUplinkFactorResult', '上行有效 XPI（含雨致交叉极化鉴别度 XPD）', 'dB'],
    ['effectiveXpolDownlinkFactorResult', '下行有效 XPI（含雨致交叉极化鉴别度 XPD）', 'dB']
    // 离轴鉴别度 deltagain 随邻星离轴口径整组移除（2026-08-07，见 linkCalculator.js 同日注释）
  ]),
  ...G('功率与电平', [
    ['paRecommendation', '功放建议功率', 'W'],
    ['paRecommendationdBResult', '功放建议功率电平', 'dBW'],
    ['nominalPowerResult', '上行基准输出功率', 'dBW'],
    ['appliedUpcResult', '上行实际补偿量', 'dB'],
    ['selectedPowerResult', '功放工作输出功率电平', 'dBW'],
    ['selectedPowerWResult', '功放工作输出功率', 'W'],
    ['UPCmarginResult', 'UPC 上行功控余量', 'dB'],
    ['stationEIRPResult', '发信地球站 EIRP', 'dBW'],
    ['stationPSDResult', '上行 EIRP 谱密度', 'dBW/Hz'],
    // 旁瓣增益/EIRP/PSD 与 ITU-R S.524 的 PSD 门限随邻星离轴口径整组移除（2026-08-07）：
    // 它们全由 deltaTheta 派生，而平台无该输入框；离轴 EIRP 密度与协调门限看干扰分析模块。
    ['psdBandwidthResult', '载波占用带宽', 'kHz'],
    ['uplinkFreePFDResult', '到达卫星功率通量密度（自由空间）', 'dBW/m²'],
    ['uplinkClearPFDResult', '到达卫星功率通量密度（晴天）', 'dBW/m²'],
    ['arrivalPFDAtSatelliteResult', '到达卫星功率通量密度', 'dBW/m²'],
    ['downlinkFreePFDResult', '到达地面功率通量密度（自由空间）', 'dBW/m²'],
    ['downlinkClearPFDResult', '到达地面功率通量密度（晴天）', 'dBW/m²'],
    ['arrivalPFDAtGroundResult', '到达地面功率通量密度', 'dBW/m²'],
    ['PFDcResult', '按转发器回退折算的上行 PFD', 'dBW/m²'],
    // RR Art.21 Table 21-4（RR 2024，packages/core/utils/itu/art21.js）：自由空间口径、参考带宽内；RR 无限值时为空。
    // 原「ITU PFD 限值（4 kHz）」（ituPfdLimit4kHz）已删：它把 1 MHz 的限值折成 4 kHz，不是 RR 里的量。
    ['pfdFreeSpaceRefBwResult', '自由空间到达 PFD（参考带宽内）', 'dBW/m²'],
    ['ituPfdLimitResult', 'ITU PFD 限值（参考带宽内）', 'dBW/m²'],
    ['ituPfdBandMarginResult', '整带 PFD 余量（200 MHz）', 'dB'],
    ['ituPfdExceptionMarginResult', '整带 PFD 余量（<5% 时间）', 'dB'],
    ['ituPfdMarginResult', 'ITU PFD 余量', 'dB'],
    ['ituPfdLimitPerM2', 'ITU PFD 限值（占用带宽）', 'dBW/m²'],
    ['ituPfdRefBandwidth', 'ITU PFD 参考带宽', 'kHz'],
    ['satellitePSDResult', '下行 EIRP 谱密度', 'dBW/Hz'],
    ['transponderOutputEIRP', '卫星转发器输出 EIRP', 'dBW'],
    ['eirpPerCarrier', '每载波 EIRP（上行雨）', 'dBW'],
    ['RXeirpPerCarrierResult', '每载波 EIRP（下行雨）', 'dBW']
  ]),
  ...G('转发器资源', [
    ['powerUsageRatio', '功率占用率', '%'],
    ['bandwidthUsageRatio', '带宽占用率', '%'],
    ['maxCarrierCount', '最大载波数', ''],
    ['uplinkPowerRatioResult', '上行雨功率占用率', '%'],
    ['downlinkPowerRatioResult', '下行雨功率占用率', '%'],
    ['transponderCapacity', '转发器工作区回退（上行雨）', 'dB'],
    ['RXtransponderCapacityResult', '转发器工作区回退（下行雨）', 'dB'],
    ['actualTransponderCapacityResult', '转发器工作区回退', 'dB'],
    ['transponderBackoffResult', '转发器工作区回退（总）', 'dB'],
    ['downlinkComponentResult', '下行雨卫星总 C/T', 'dBW/K'],
    ['EIRPsResult', '卫星饱和 EIRP', 'dBW'],
    ['SFDsResult', '卫星 SFD', 'dBW/m²'],
    ['satelliteGTResult', '卫星接收 G/T', 'dB/K'],
    ['antennaGainResult', '上行 1 m² 有效孔径增益', 'dBi'],
    ['BOiResult', 'IBO 输入功率回退', 'dB'],
    ['BOoResult', 'OBO 输出功率回退', 'dB'],
    ['transponderBandwidthResult', '转发器带宽', 'MHz'],
    ['orbitPositionResult', '卫星轨道位置', '°E'],
    ['orbitAltitudeResult', '轨道高度', 'km']
  ]),
  ...G('传播', [
    ...pathFields.flatMap(([suffix, name, , unit]) => [
      ['uplink' + suffix + 'Result', '上行' + name, unit],
      ['downlink' + suffix + 'Result', '下行' + name, unit]
    ]),
    ['uplinkClearGasResult', '上行晴空气体吸收', 'dB'],
    ['downlinkClearGasResult', '下行晴空气体吸收', 'dB'],
    ['uplinkAppliedPathLossResult', '工作点上行总路径损耗', 'dB'],
    ['uplinkAppliedAttenuationResult', '工作点上行总大气衰减', 'dB'],
    ['downlinkAppliedPathLossResult', '工作点下行总路径损耗', 'dB'],
    ['equipmentGTResult', '设备晴空 G/T', 'dB/K'],
    ['rxInputPowerResult', '地面接收机输入载波功率', 'dBW'],
    ['appliedNoiseTempKResult', '工作点系统噪声温度', 'K'],
    ['appliedGTResult', '工作点接收系统 G/T', 'dB/K'],
    ['appliedGtLossResult', '工作点接收系统 G/T 劣化量', 'dB'],
    ['downlinkAppliedAttenuationResult', '工作点下行总大气衰减', 'dB'],
    ['wetSystemNoiseTempKResult', '降雨条件接收系统噪声温度', 'K'],
    ['wetGTResult', '降雨条件接收系统 G/T', 'dB/K'],
    ['operatingBackoffResult', '载波输出功率回退', 'dB'],
    ['uplinkCarrierLevel', '到达卫星载波电平', 'dBW'],
    ['downlinkCarrierLevel', '到达地面载波电平', 'dBW'],
    ['uplinkFSLResult', '上行自由空间损耗', 'dB'],
    ['downlinkFSLResult', '下行自由空间损耗', 'dB'],
    ['uplinkRainAttenuation', '上行降雨衰减', 'dB'],
    ['downlinkRainAttenuationResult', '下行降雨衰减', 'dB'],
    ['uplinkRainHeightResult', '上行年平均雨高', 'km'],
    ['downlinkRainHeightResult', '下行年平均雨高', 'km'],
    ['uplinkCloudAttenuation', '上行云雾衰减', 'dB'],
    ['downlinkCloudAttenuation', '下行云雾衰减', 'dB'],
    ['uplinkAtmosphericAttenuationResult', '上行大气气体吸收衰减', 'dB'],
    ['downlinkAtmosphericAttenuationResult', '下行大气气体吸收衰减', 'dB'],
    ['uplinkScintillationResult', '上行对流层闪烁衰落深度', 'dB'],
    ['downlinkScintillationResult', '下行对流层闪烁衰落深度', 'dB'],
    ['uplinkTotalAttenuationResult', '上行总大气衰减', 'dB'],
    ['downlinkTotalAttenuationResult', '下行总大气衰减', 'dB'],
    ['uplinkMiscLossResult', '上行其他路径损耗', 'dB'],
    ['downlinkMiscLossResult', '下行其他路径损耗', 'dB']
  ]),
  ...G('噪声与天线', [
    ['systemNoiseTempKResult', '收信站系统噪声温度', 'K'],
    ['systemNoiseTempDbResult', '收信站系统噪声温度电平', 'dBK'],
    ['antennaNoiseTempResult', '收信站天线噪声温度', 'K'],
    ['receiverNoiseTempResult', '接收机等效输入噪声温度', 'K'],
    ['rainNoiseTempResult', '降雨噪声温度增量', 'K'],
    ['cloudNoiseTempResult', '云雾噪声温度增量', 'K'],
    ['gOverTeResult', '晴空接收系统 G/T', 'dB/K'],
    ['gOverTdegradationResult', '接收系统 G/T 劣化量', 'dB'],
    ['txAntennaGainResult', '发信站天线增益', 'dBi'],
    ['rxAntennaGainResult', '收信站天线增益', 'dBi'],
    ['beamWidthResult', '发信站波束宽度', '°'],
    ['theta3', '收信站波束宽度', '°'],
    ['feederLossResult', '发射馈线损耗', 'dB'],
    ['rxFeederLossResult', '接收馈线损耗', 'dB'],
    ['earthAntennaDiameterResult', '发信站天线口径', 'm'],
    ['rxAntennaDiameterResult', '收信站天线口径', 'm'],
    ['earthAntennaEfficiencyResult', '发信站天线口径效率', '%'],
    ['rxAntennaEfficiencyResult', '收信站天线口径效率', '%'],
    ['wavelengthResult', '上行波长', 'm'],
    ['rxWavelengthResult', '下行波长', 'm']
  ]),
  ...G('几何', [
    ['elevationResult', '发信站仰角', '°'],
    ['rxElevationResult', '收信站仰角', '°'],
    ['azimuthResult', '发信站方位角', '°'],
    ['rxAzimuthResult', '收信站方位角', '°'],
    ['slantRangeResult', '上行斜距', 'km'],
    ['rxSlantRangeResult', '下行斜距', 'km'],
    ['linkDelayResult', '单程传播时延', 'ms'],
    ['linkDelayUpResult', '上行时延', 'ms'],
    ['linkDelayDownResult', '下行时延', 'ms'],
    ['islDistanceResult', '星间总距离', 'km'],
    ['earthLongitudeResult', '发信站经度', '°E'],
    ['earthLatitudeResult', '发信站纬度', '°'],
    ['rxLongitudeResult', '收信站经度', '°E'],
    ['rxLatitudeResult', '收信站纬度', '°'],
    // 站高高出地形的部分（P.2041-1 机载修正的判据；地面站为 0）
    ['uplinkAglResult', '发信站离地高度', 'km'],
    ['downlinkAglResult', '收信站离地高度', 'km'],
    ['uplinkFrequencyResult', '上行中心频率', 'GHz'],
    ['downlinkFrequencyResult', '下行中心频率', 'GHz'],
    ['uplinkPolarizationAngleResult', '上行极化偏转角', '°'],
    ['downlinkPolarizationAngleResult', '下行极化偏转角', '°']
  ]),
  ...G('可用度', [
    ['visibilityFactor', '可见时间占比', ''],
    ['systemAvailabilityResult', '系统可用度', '%'],
    ['uplinkAvailabilityResult', '上行可用度', '%'],
    ['downlinkAvailabilityResult', '下行可用度', '%'],
    ['interruptionMinutes', '年中断时长', 'min'],
    ['interruptionHours', '年中断时长（小时）', 'h']
  ]),
  ...G('星间链路', [
    ['islHopsResult', 'ISL 跳数', ''],
    ['islPerHopCTResult', 'ISL 单跳 C/T', 'dBW/K'],
    ['islPerHopCNResult', 'ISL 单跳 C/N', 'dB'],
    ['islPerHopThermalCNResult', 'ISL 单跳 C/N（热噪声）', 'dB'],
    ['islCIResult', 'ISL 星间 C/I', 'dB'],
    ['islTotalCTResult', 'ISL 多跳等效 C/T', 'dBW/K'],
    ['islTotalCNResult', 'ISL 多跳等效 C/N', 'dB'],
    ['islCascadeCNResult', 'ISL 级联 C/N', 'dB'],
    ['islImpactResult', 'ISL 对上行的代价', 'dB'],
    ['islPSDResult', '星间 EIRP 谱密度', 'dBW/Hz'],
    ['islFreePFDResult', '星间自由空间到达 PFD', 'dBW/m²'],
    ['islArrivalPFDResult', '星间到达功率通量密度', 'dBW/m²'],
    ['islOptFreePFDResult', '理想轴向光功率通量密度', 'dBW/m²'],
    ['laserFreePFDResult', '自由空间光功率通量密度', 'dBW/m²'],
    ['laserArrivalPFDResult', '入射光功率通量密度', 'dBW/m²'],
    ['actualIslCN0', '星间 C/(N₀+I₀)', 'dB·Hz'],
    ['actualIslCT', '星间等效 C/T', 'dBW/K'],
    ['islRfEirpResult', '发射卫星 EIRP', 'dBW'],
    ['islRfFreqResult', 'ISL 频率', 'GHz'],
    ['islRfDistResult', 'ISL 星间距离', 'km'],
    ['islRfFslResult', 'ISL 自由空间损耗', 'dB'],
    ['islRfGtResult', '接收卫星 G/T', 'dB/K'],
    ['islRfMiscLossResult', 'ISL 其他路径损耗', 'dB']
  ])
]

const RESULT_LABELS = {}
for (const it of RESULT_LABEL_LIST) RESULT_LABELS[it.key] = it

/**
 * 引擎结果对象 → 有名有单位的字段池条目（只出该结果里真有的键，故天然分体制）。
 * keys＝要收的键集合（调用方已按数值/黑名单过滤）；未收录的键由调用方兜底成裸键名。
 */
export function labeledResultPool(keys) {
  const out = []
  for (const it of RESULT_LABEL_LIST) if (keys.has(it.key)) out.push({ key: it.key, label: it.label, unit: it.unit, group: it.group })
  return out
}

export { RESULT_LABELS, RESULT_LABEL_LIST }

// ============================================================================
// 旧公式中的同名字段及发收两侧损耗始终迁移到稳定键名。
const REF_RE = /\[([^[\]]*)\]/g
const splitRef = (inner) => { const m = /^(.*)\(([^()]*)\)$/.exec(inner); return m ? { label: m[1], unit: '(' + m[2] + ')' } : { label: inner, unit: '' } }
export function migrateLegacyFieldRefs(defs, orbit) {
  if (!Array.isArray(defs)) return defs
  const gsoLike = orbit === 'GEO' || orbit === 'NGSO'
  const fix = (expr) => expr.replace(REF_RE, (whole, inner) => {
    const { label } = splitRef(inner)
    if (label === '卫星EIRP' || (orbit === 'REGEN' && label === '再生下行 EIRP')) return 'rxEIRP'
    if (label === '卫星饱和 EIRP' && gsoLike) return 'EIRPsResult'
    if (/^(?:综合损耗|其他损耗)（发）$/.test(label)) return 'uplinkOtherLoss'
    if (/^(?:综合损耗|其他损耗)（收）$/.test(label)) return 'downlinkOtherLoss'
    return whole
  })
  let changed = false
  const out = defs.map((d) => {
    if (!d || typeof d.expr !== 'string') return d
    const e = fix(d.expr)
    if (e === d.expr) return d
    changed = true
    return { ...d, expr: e }
  })
  return changed ? out : defs
}
