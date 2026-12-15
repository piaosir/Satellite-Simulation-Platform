// NGSO（非地球静止轨道）链路预算 — 完整专业参数 schema。
// 由 GEO 参数集改造：删除 GEO 专属（定点轨道经度 / 邻星离轴角），改为 NGSO 的轨道高度 / 轨道倾角，
// 每个发/收信站增加「最低仰角」（最差几何依据）。（「其他损耗」曾改名「综合损耗」，v1.5.0 起四窗统一回「其他损耗」——
// 与详细预算、结果词表同名；同一损耗项三种叫法曾让人以为是三个量。）星间链路(ISL)已删除
// （NGSO 预算模块永久将 ISL 跳数置 0）。
// 默认值 = MEO Ku 预设（2026-07 起）：轨道 8000 km/45°（平台 MEO 基准工况）+ 卫星点波束 G/T 10 dB/K；
// 站型/转发器/干扰系数沿用小程序 NGSO 口径（6.2m 关口站 + 3.7m 干线站对 MEO 弯管仍属合理站型）。
// 新建配置的初始值即这套缺省；链路表 / 地球站库里留空的数值格，组参前也按它补（withFieldDefaults，灰字 = 入算值）。
// 引擎空值回退常数另有一套（弯管 GEO 口径），只在不经本窗组参的调用方留空时用到，不随此变。
// 每个字段标注 target：'sat' → satParams，'link' → inputs。auto：'rain'|'elev' 为按经纬度自动填。

import { satelliteBand } from '../shared/lbSatBand.js'
import { halfStr } from '../shared/num.js'   // 全角减号/数字归一到半角，避免负数（经纬度/门限/SFDref 等）被引擎 Number() 吞掉

export const FIELD_GROUPS = [
  {
    key: 'carrier', title: '载波与调制', icon: 'wave',
    fields: [
      { key: 'infoRate', label: '信息比特率', unit: 'kbps', type: 'num', min: 0, minEx: true, def: '2048', target: 'link' },
      { key: 'modulation', label: '调制方式', type: 'select', options: ['BPSK', 'QPSK', '8PSK', '16APSK', '32APSK'], def: 'QPSK', target: 'link' },
      { key: 'fec', label: 'FEC 码率', type: 'text', def: '3/4', target: 'link' },
      { key: 'ebno', label: '解调门限', unit: 'dB', type: 'num', def: '5.50', target: 'link' },
      { key: 'ber', label: '误比特率 10⁻ⁿ', unit: 'n', type: 'num', min: 1, max: 20, def: '7', target: 'link' },
      { key: 'm', label: '扩频因子', type: 'num', min: 1, def: '1.00', target: 'link' },
      { key: 'bandwidthFactor', label: '带宽系数 (1+α)', type: 'num', min: 1, max: 2, def: '1.20', target: 'link' },
      { key: 'rsCode', label: '帧效率', type: 'text', def: '188/204', target: 'link' },
      { key: 'noiseRatioMode', label: '门限类型', def: 'ebno', target: 'link' },
      // 3GPP NTN 的物理层描述子（对象，不是表单格）：门限模式 = snr 时由它定占用带宽 / 信息速率 / TBS。
      // 其余体制恒为 null，引擎不看（见 packages/core/utils/ntnPhy.js）。
      // 无 type，故 buildParams 的 put() 原样递过去；出 IPC 前那一步 JSON 深拷贝会把响应式代理剥干净。
      { key: 'phy', label: '物理层参数', def: null, target: 'link' },
      { key: 'margin', label: '目标链路余量', unit: 'dB', type: 'num', def: '3.00', target: 'link' },
      // 计算方式（求解策略）随载波入库：链路表逐行按所选载波取用，故一个批次内不同载波可各按各的方式求解。
      // target:'op' 不进引擎参数——App 换算成求解器 opt（mode / overDb），功放功率仍按行取发端站型的 paPowerW。
      { key: 'calcMode', label: '计算方式', type: 'select', options: ['margin', 'power', 'balance', 'overbalance'], def: 'margin', target: 'op' },
      { key: 'overDb', label: '超发量', tip: '相对功带平衡点的超发量——仅「功带平衡下超发」方式生效', unit: 'dB', type: 'num', def: '0', target: 'op' }
    ]
  },
  {
    // 地球站库：每份配置 = 一种站型的收发射频参数（side:'common' 收发共用 / side:'tx' 发射链 / side:'rx' 接收链）。
    // 一份配置 = 一座站 = 一面天线：口径收发共用（side:'common'，rxKey 标注收侧引擎键名——组装时发信站的
    // 口径写 antennaDiameter、收信站的口径写 rxAntennaDiameter），天线效率随收发频段不同而分设。
    // 上/下行频率与极化在「卫星与转发器」（空间段定的载频，全链路共用）、干扰系数亦在卫星（见 sat 组）——地球站库只管站上硬件。
    // 站表（发/收信站群）只留站址信息 + 「地球站配置」选择列；字段 key 与引擎入参一致（与旧站表列同名），
    // buildParams 按行所选配置并入 linkParams，引擎口径不变。
    key: 'station', title: '地球站', icon: 'dish',
    fields: [
      { key: 'antennaDiameter', rxKey: 'rxAntennaDiameter', label: '天线口径', tip: '收发共用天线的物理口径', side: 'common', unit: 'm', type: 'num', min: 0.1, max: 50, def: '6.2', target: 'link' },
      { key: 'antennaEfficiency', label: '天线口径效率', side: 'tx', unit: '%', type: 'num', min: 0, minEx: true, softMax: 100, def: '65', target: 'link' },
      // 功放功率是发射链硬件属性，随站型入库（对齐 GEO/再生式工作点的归属）：
      // 「设置功放功率」计算方式逐行取所选站型的此值反推余量。target:'op' 不进引擎参数，App 换算成 opt.powerW。
      // hero:true 仅指渲染位置——与口径并列排在配置面板顶部主参数条（功放是站型的另一个定性指标），side 仍为 'tx'。
      { key: 'paPowerW', label: '功放功率预设', tip: '扣除功放输出回退前的发射功率', side: 'tx', hero: true, unit: 'W', type: 'num', min: 0, minEx: true, def: '40', target: 'op' },
      { key: 'paBackoff', label: '功放输出回退', side: 'tx', unit: 'dB', type: 'num', min: 0, def: '0', target: 'link' },
      { key: 'feederLoss', label: '发射馈线损耗', side: 'tx', unit: 'dB', type: 'num', min: 0, def: '3.5', target: 'link' },
      { key: 'uplinkPowerControl', label: '上行功率控制', tip: '上行功率控制 (Uplink Power Control)', side: 'tx', type: 'select', options: ['否', '是', '自定义'], def: '否', target: 'link' },
      { key: 'upcValue', label: '上行功率补偿量', tip: '上行功率控制的自定义补偿量', side: 'tx', unit: 'dB', type: 'num', def: '0', target: 'link' },
      { key: 'uplinkOtherLoss', label: '上行其他路径损耗', alias: ['其他损耗', 'Other losses'], tip: '未单列的上行指向损耗、极化失配损耗、天线罩和连接器损耗', side: 'tx', unit: 'dB', type: 'num', min: 0, def: '0.3', target: 'link' },
      { key: 'rxAntennaEfficiency', label: '天线口径效率', side: 'rx', unit: '%', type: 'num', min: 0, minEx: true, softMax: 100, def: '65', target: 'link' },
      { key: 'rxAntennaNoiseTempMode', label: '天线噪声温度模式', tip: '自动采用 ITU-R P.618-14 §3 晴空天空噪声温度，另计 25 K 地面拾取工程估值。自定义值以晴空为基准。', side: 'rx', type: 'select', options: ['自动', '自定义'], def: '自动', target: 'link' },
      { key: 'rxAntennaNoiseTemp', label: '天线噪声温度', tip: '接收天线输出端的晴空噪声温度', side: 'rx', unit: 'K', type: 'num', min: 0, def: '35', target: 'link' },
      { key: 'rxReceiverNoiseTemp', label: '接收机等效噪声温度', side: 'rx', tip: '折算至接收机输入端的等效噪声温度', unit: 'K', type: 'num', min: 0, def: '75', target: 'link' },
      { key: 'rxFeederLoss', label: '接收馈线损耗', side: 'rx', unit: 'dB', type: 'num', min: 0, def: '0.2', target: 'link' },
      { key: 'downlinkOtherLoss', label: '下行其他路径损耗', alias: ['其他损耗', 'Other losses'], tip: '未单列的下行指向损耗、极化失配损耗、天线罩和连接器损耗', side: 'rx', unit: 'dB', type: 'num', min: 0, def: '0.3', target: 'link' }
    ]
  },
  {
    key: 'sat', title: '卫星与转发器', icon: 'sat',
    fields: [
      { key: 'satelliteName', label: '卫星名称', type: 'text', def: 'Satellite', target: 'sat' },
      // 上/下行频率与极化：一颗星天然有上/下行两套载频，是空间段属性（同一颗星服务的各链路共用），故在卫星侧设定。
      // target:'link' → 组装进 linkParams（引擎口径不变，见 buildParams 的 SAT_FIELDS 分流）；亦供几何求解算多普勒。
      { key: 'centerFrequency', label: '上行中心频率', tip: '上行中心频率（发信站→卫星）', unit: 'GHz', type: 'num', min: 0.1, softMax: 100, def: '14.25', target: 'link' },
      { key: 'uplinkPolarization', label: '上行极化方式', tip: '上行极化方式', type: 'select', options: ['V', 'H', 'L', 'R'], def: 'V', target: 'link' },
      { key: 'rxCenterFrequency', label: '下行中心频率', tip: '下行中心频率（卫星→收信站）', unit: 'GHz', type: 'num', min: 0.1, softMax: 100, def: '12.5', target: 'link' },
      { key: 'downlinkPolarization', label: '下行极化方式', tip: '下行极化方式', type: 'select', options: ['V', 'H', 'L', 'R'], def: 'H', target: 'link' },
      // NGSO 轨道：轨道高度（圆轨道高度）+ 轨道倾角。手动模式可编辑；选星后由所选卫星轨道自动确定（只读显示「自动」）。
      { key: 'orbitAltitude', label: '轨道高度', tip: '圆轨道高度；选星（卫星/天线树选择、从星历搜索）后由所选卫星轨道自动确定，只读。手动几何下改它即重算各行斜距', unit: 'km', type: 'num', min: 0, minEx: true, def: '8000', target: 'link', pair: 'orbit' },
      { key: 'orbitInclination', label: '轨道倾角', tip: '轨道倾角；选星后由所选卫星轨道根数自动确定，只读', unit: '°', type: 'num', min: 0, max: 180, def: '45', target: 'sat', pair: 'orbit' },
      { key: 'sfdRef', label: '参考 SFD', tip: '参考 G/T 对应的饱和功率通量密度', unit: 'dBW/m²', type: 'num', def: '-84', target: 'sat' },
      { key: 'sfdGtRef', label: '参考 G/T', tip: '饱和功率通量密度对应的卫星接收系统参考 G/T', unit: 'dB/K', type: 'num', def: '0', target: 'sat' },
      { key: 'transponderBandwidth', label: '转发器带宽', tip: '转发器带宽 (Transponder Bandwidth)', unit: 'MHz', type: 'num', min: 0, minEx: true, def: '36', target: 'sat' },
      { key: 'BOi', label: '输入功率回退 IBO', tip: '转发器输入功率相对于饱和输入功率的回退量', unit: 'dB', type: 'num', min: 0, def: '6', target: 'sat' },
      { key: 'BOo', label: '输出功率回退 OBO', tip: '转发器输出功率相对于饱和输出功率的回退量', unit: 'dB', type: 'num', min: 0, def: '3', target: 'sat' },
      { key: 'xpdrIntermodFactor', label: '转发器 C/IM', tip: '转发器输出载波功率与互调干扰功率之比', unit: 'dB', type: 'num', def: '21', target: 'sat' },
      // 干扰系数（上行四项 + 下行三项）由「地球站」库迁回卫星，作卫星/系统级参数（场景内全链路共用）；仍 target:'sat' → satParams，引擎口径不变。
      // br:true 令上/下行两组各自另起一行——按上下行区分，但不做成带边框的分区（见 NgsoSatellitePanel 的 sp-break）。
      { key: 'aciUplinkFactor', label: '上行 C/ACI', tip: '上行载波功率与邻道干扰功率之比', unit: 'dB', type: 'num', def: '30', target: 'sat', br: true },
      { key: 'adjUplinkFactor', label: '上行 C/ASI', tip: '上行载波功率与邻星干扰功率之比', unit: 'dB', type: 'num', def: '25', target: 'sat' },
      { key: 'xpolUplinkFactor', label: '上行 C/XPI', tip: '上行载波功率与交叉极化干扰功率之比，雨致去极化另计', unit: 'dB', type: 'num', def: '26', target: 'sat' },
      { key: 'hpaIntermodFactor', label: 'HPA C/IM', tip: '发射高功率放大器的载波功率与互调干扰功率之比', unit: 'dB', type: 'num', def: '24', target: 'sat' },
      { key: 'aciDownlinkFactor', label: '下行 C/ACI', tip: '下行载波功率与邻道干扰功率之比', unit: 'dB', type: 'num', def: '30', target: 'sat', br: true },
      { key: 'adjDownlinkFactor', label: '下行 C/ASI', tip: '下行载波功率与邻星干扰功率之比', unit: 'dB', type: 'num', def: '25', target: 'sat' },
      { key: 'xpolDownlinkFactor', label: '下行 C/XPI', tip: '下行载波功率与交叉极化干扰功率之比，雨致去极化另计', unit: 'dB', type: 'num', def: '26', target: 'sat' }
    ]
  },
  {
    key: 'uplink', title: '上行 · 发信站', icon: 'up',
    fields: [
      // 载波由发信站调制器产生（卫星只是弯管转发），故载波信号配置与发信站绑定而非收信站；放在表格最前一列
      // （StationGrid 把 fields[0] 当冻结的“关键列”处理）。target:'meta' 为 UI 专用字段，不进引擎参数
      // （见 buildParams 的过滤）。options 为空，实际选项由 LinkBudgetApp 按当前载波信号库动态生成并
      // 通过 StationGrid 的 select-options 注入。
      { key: 'basebandId', label: '载波配置', alias: ['载波信号配置'], type: 'select', options: [], def: '', target: 'meta' },
      // 地球站配置（射频站型）：发射链参数由所选配置提供（见 station 组）；options 由 App 按地球站库动态注入
      { key: 'stationId', label: '地球站配置', type: 'select', options: [], def: '', target: 'meta' },
      // 卫星（链路级卫星参数归属专用列）：本行链路所用的卫星库条目 id。配置级归属下此列不显示，各行一律取场景单选
      // 的那颗星（satId）；链路级下链路表按行从卫星库选择，并与「卫星G/T」「卫星EIRP」并入「卫星」列组
      //（列序＝信号流向：卫星 → 对本行发信站的 G/T → 对本行收信站的 EIRP，见 LinkBudgetApp 的 gridFields）。
      // options 由 App 按卫星库动态注入；target:'meta' 不进引擎参数——两种归属只决定每行的 satForm 从哪里取。
      { key: 'satelliteId', label: '卫星', type: 'select', options: [], def: '', target: 'meta' },
      { key: 'earthStationLocation', label: '地球站位置', type: 'text', def: '北京', target: 'link', city: 'tx', lonKey: 'longitude', latKey: 'latitude' },
      { key: 'longitude', label: '经度', unit: '°E', type: 'num', min: -180, max: 360, def: '116.4074', target: 'link' },
      { key: 'latitude', label: '纬度', unit: '°N', type: 'num', min: -90, max: 90, def: '39.9042', target: 'link' },
      // 仰角：几何=自动最差 时它是【门限】（决定最差几何，斜距最大）；几何=手动 时它就是【本条链路的仰角】，
      // 与同组的「斜距」一起直接送进引擎，不解算任何轨道关系。故标签/口径随几何模式切换（见 gridFields）。
      { key: 'minElevation', label: '最小工作仰角', alias: ['最低仰角', 'Min. Elevation', 'Tx station · Min. Elevation'], manualLabel: '仰角', tip: '发信站对卫星的最低工作仰角，决定最差几何（斜距最大）', manualTip: '发信站对卫星的仰角（手动几何：直接送进引擎，不解算轨道）', unit: '°', type: 'num', min: -90, max: 90, def: '10', target: 'link' },
      // 斜距（手动几何专用列）：几何=自动最差 时由几何求解器覆盖，故只在手动模式下显示与生效。
      { key: 'slantRange', label: '斜距', tip: '发信站到卫星的星地斜距。随仰角 / 纬度 / 海拔 / 轨道高度自动计算（WGS-84，取绕站一圈的最大值），也可直接改；上述四项变化时重新计算。', unit: 'km', type: 'num', min: 0, minEx: true, def: '', target: 'link', manualOnly: true },
      { key: 'altitude', label: '海拔高度', alias: ['海拔', 'Altitude', 'Tx station · Altitude'], tip: '相对于平均海平面的地球站高度', unit: 'km', type: 'num', def: '', target: 'link', auto: 'elev' },
      { key: 'G_Ts', label: '卫星接收 G/T', alias: ['卫星G/T', 'Satellite G/T'], tip: '地球站方向的卫星接收系统品质因数 G/T', unit: 'dB/K', type: 'num', def: '10', target: 'link' },
      { key: 'rainRate', label: '降雨率 R₀.₀₁', alias: ['R0.01%', 'Tx station · R0.01%'], tip: 'ITU-R P.837-8 平均年内超越 0.01% 时间的 1 分钟点降雨率', unit: 'mm/h', type: 'num', min: 0, def: '', target: 'link', auto: 'rain' },
      { key: 'uplinkAvailability', label: '年可用度', tip: '超过 99.999% 为雨衰外推估算，最高 99.99999%，100% 为晴空', alias: ['可用度', 'Availability', 'Tx station · Availability'], unit: '%', type: 'num', min: 0, max: 100, availabilityAltitude: 'altitude', def: '100', target: 'link' }   // 出厂 100%＝晴天（p=0：雨衰 / 云衰 / XPD 全不计入，2026-09-16 用户拍板）
    ]
  },
  {
    key: 'downlink', title: '下行 · 收信站', icon: 'down',
    fields: [
      // 地球站配置（射频站型）：接收链参数由所选配置提供（见 station 组）。
      // 键名 rxStationId（不与发端 stationId 同键）：链路表一行 = 发端+收端合并后两侧引用共存。
      { key: 'rxStationId', label: '地球站配置', type: 'select', options: [], def: '', target: 'meta' },
      { key: 'rxEarthStationLocation', label: '地球站位置', type: 'text', def: '北京', target: 'link', city: 'rx', lonKey: 'rxLongitude', latKey: 'rxLatitude' },
      { key: 'rxLongitude', label: '经度', unit: '°E', type: 'num', min: -180, max: 360, def: '116.4074', target: 'link' },
      { key: 'rxLatitude', label: '纬度', unit: '°N', type: 'num', min: -90, max: 90, def: '39.9042', target: 'link' },
      { key: 'rxMinElevation', label: '最小工作仰角', alias: ['最低仰角', 'Min. Elevation', 'Rx station · Min. Elevation'], manualLabel: '仰角', tip: '收信站对卫星的最低工作仰角，决定最差几何（斜距最大）', manualTip: '收信站对卫星的仰角（手动几何：直接送进引擎，不解算轨道）', unit: '°', type: 'num', min: -90, max: 90, def: '10', target: 'link' },
      { key: 'rxSlantRange', label: '斜距', tip: '收信站到卫星的星地斜距。随仰角 / 纬度 / 海拔 / 轨道高度自动计算（WGS-84，取绕站一圈的最大值），也可直接改；上述四项变化时重新计算。', unit: 'km', type: 'num', min: 0, minEx: true, def: '', target: 'link', manualOnly: true },
      { key: 'rxAltitude', label: '海拔高度', alias: ['海拔', 'Altitude', 'Rx station · Altitude'], tip: '相对于平均海平面的地球站高度', unit: 'km', type: 'num', def: '', target: 'link', auto: 'elev' },
      { key: 'rxEIRP', label: '卫星饱和 EIRP', tip: '收信站方向的转发器饱和等效全向辐射功率', unit: 'dBW', type: 'num', def: '46', target: 'link' },
      { key: 'rxRainRate', label: '降雨率 R₀.₀₁', alias: ['R0.01%', 'Rx station · R0.01%'], tip: 'ITU-R P.837-8 平均年内超越 0.01% 时间的 1 分钟点降雨率', unit: 'mm/h', type: 'num', min: 0, def: '', target: 'link', auto: 'rain' },
      { key: 'rxDownlinkAvailability', label: '年可用度', tip: '超过 99.999% 为雨衰外推估算，最高 99.99999%，100% 为晴空', alias: ['可用度', 'Availability', 'Rx station · Availability'], unit: '%', type: 'num', min: 0, max: 100, availabilityAltitude: 'rxAltitude', def: '100', target: 'link' }   // 出厂 100%＝晴天（p=0：雨衰 / 云衰 / XPD 全不计入，2026-09-16 用户拍板）
    ]
  }
]

// 扁平字段表
export const ALL_FIELDS = FIELD_GROUPS.flatMap((g) => g.fields)

// 按模块取字段：5 模块 = 载波信号(carrier) / 地球站库(station) / 发信站群(uplink) / 卫星(sat) / 收信站群(downlink)
const _grp = (k) => FIELD_GROUPS.find((g) => g.key === k).fields
export const CARRIER_FIELDS = _grp('carrier')
export const SAT_FIELDS = _grp('sat')
export const TX_FIELDS = _grp('uplink')   // 每个发信站一行（站址 + 配置选择列）
export const RX_FIELDS = _grp('downlink') // 每个收信站一行（站址 + 配置选择列）
export const ES_FIELDS = _grp('station')  // 地球站库：一份配置的全部收发射频字段
export const ES_COMMON_FIELDS = ES_FIELDS.filter((f) => f.side === 'common')   // 收发共用（天线口径；rxKey=收侧引擎键）
export const ES_TX_FIELDS = ES_FIELDS.filter((f) => f.side === 'tx')   // 发射链（发信站引用）
export const ES_RX_FIELDS = ES_FIELDS.filter((f) => f.side === 'rx')   // 接收链（收信站引用）

// 给定字段集生成默认对象
export function defaultsFor(fields) {
  const o = {}
  for (const f of fields) o[f.key] = f.def
  return o
}

// 一行链路 / 一份地球站配置的「入算值」：留空的数值格补字段缺省 f.def。链路表（StationGrid）与地球站库编辑器
// 的灰字占位显示的正是 f.def，补完即「灰字 = 留空真正入算的值」（口径同雨衰页 rainParams.effectiveRow）。
// 为什么要在组参 / 解几何之前补，而不是交给引擎回退：
//   · 几何求解器没有回退——最低仰角 parseFloat('')||0 成了 0°、经纬度留空成了 NaN（自动最差报「两站不互视」）；
//   · 引擎的空值回退是弯管 GEO 口径（卫星 G/T 2 dB/K、卫星下行 EIRP 46 dBW），与本窗字段缺省（MEO 点波束 10 dB/K、
//     再生直发 25 dBW）不是一回事——表里写着 10，算的是 2。
// 只补数值格（type:'num'）且缺省非空的字段：斜距、星间 C/I 这类缺省为空的格，留空本身有含义（未填即报错 / 不计入），不补；
// 选择 / 文本 / 内部引用（target:'meta'）一律不动。没有可补的格就原样返回同一对象（入参逐位不变）。
// 站址留空的 R0.01% / 海拔另按默认站址的 ITU 取值补（shared/lbDefaultSite.js 的 withDefaultSite），须先于本函数：
// 它看的是经纬度是否留空，本函数会把经纬度补成默认站址（f.def 即 DEFAULT_SITE）。
export function withFieldDefaults(obj, fields) {
  if (!obj) return obj
  let out = null
  for (const f of fields) {
    if (f.type !== 'num' || f.target === 'meta' || f.def == null || f.def === '') continue
    const v = obj[f.key]
    if (v != null && String(v).trim() !== '') continue
    if (!out) out = { ...obj }
    out[f.key] = f.def
  }
  return out || obj
}

// 组装单条链路的 { satParams, linkParams }：卫星+载波共享，叠加某发信站(tx)与某收信站(rx)，
// 以及两行各自选用的地球站配置表单（txEs 供发射链字段、rxEs 供接收链字段；缺省用库默认值）。
// 引擎入口换算 有效sfdRef = sfdRef + sfdGtRef（与小程序 _engineSatParams 一致）。
export function buildParams(satForm, carrierForm, txStation, rxStation, txEs, rxEs) {
  if (!txEs) txEs = { ...defaultsFor(ES_COMMON_FIELDS), ...defaultsFor(ES_TX_FIELDS) }
  if (!rxEs) rxEs = { ...defaultsFor(ES_COMMON_FIELDS), ...defaultsFor(ES_RX_FIELDS) }
  const satParams = { frequencyBand: satelliteBand(satForm) }
  const linkParams = { altitudeUnit: 'km' }
  // 数值字段（type:'num'）先归一全角→半角再入参（防中文输入法全角减号令引擎 Number() 解析失败）；文本/select 原样
  const put = (obj, f, v) => { obj[f.key] = f.type === 'num' ? halfStr(v) : v }
  // 卫星模块字段按 target 分流：'sat' → satParams；'link'（上/下行频率与极化、轨道高度，全站共享）→ linkParams
  for (const f of SAT_FIELDS) put(f.target === 'link' ? linkParams : satParams, f, satForm[f.key])
  // 载波字段：求解策略(target:'op'，计算方式/超发量)不进引擎参数，由 App 换算成求解器 opt
  for (const f of CARRIER_FIELDS) { if (f.target === 'op') continue; put(linkParams, f, carrierForm[f.key]) }
  // 收发共用字段（天线口径）：发射链取发信站所选配置、接收链取收信站所选配置（各站各自的那面天线）
  for (const f of ES_COMMON_FIELDS) { put(linkParams, f, txEs[f.key]); if (f.rxKey) put(linkParams, { ...f, key: f.rxKey }, rxEs[f.key]) }
  // 发/收链字段按 target 分流：工作点(target:'op'，如功放功率)不进引擎参数（App 换算成求解器 opt），其余 → linkParams
  // ——频率/极化不在此列：那是卫星侧字段（见上方 SAT_FIELDS 分流），一条链路上下行各一份，全站共用
  for (const f of ES_TX_FIELDS) { if (f.target === 'op') continue; put(f.target === 'sat' ? satParams : linkParams, f, txEs[f.key]) }
  for (const f of ES_RX_FIELDS) { if (f.target === 'op') continue; put(f.target === 'sat' ? satParams : linkParams, f, rxEs[f.key]) }
  for (const f of TX_FIELDS) if (f.target !== 'meta') put(linkParams, f, txStation[f.key])
  for (const f of RX_FIELDS) if (f.target !== 'meta') put(linkParams, f, rxStation[f.key])
  const gtRef = parseFloat(satParams.sfdGtRef)
  const sfd = parseFloat(satParams.sfdRef)
  if (gtRef && !isNaN(gtRef) && !isNaN(sfd)) satParams.sfdRef = sfd + gtRef
  // 单颗弯管卫星只有一个轨道高度：镜像给收信站侧（引擎 up/down 分设 orbitAltitude / rxOrbitAltitude）。
  // 只读列 EIRP/G-T 走闭式几何（altitude 模式）时，收信站才有高度可解斜距；否则引擎 RX 侧无高度可用而抛错。
  // 主计算随后用注入的 rxSlantRange（slantRange 模式）覆盖，此镜像值被忽略，互不影响。
  if (linkParams.orbitAltitude != null && linkParams.rxOrbitAltitude == null) linkParams.rxOrbitAltitude = linkParams.orbitAltitude
  // 返回纯对象（剥离任何 Vue 响应式代理，否则经 Electron IPC 结构化克隆会报 “could not be cloned”）
  return { satParams: JSON.parse(JSON.stringify(satParams)), linkParams: JSON.parse(JSON.stringify(linkParams)) }
}

// 默认表单（key → 默认值）
export function defaultForm() {
  const f = {}
  for (const fld of ALL_FIELDS) f[fld.key] = fld.def
  return f
}

// 表单 → { satParams, linkParams }。引擎入口换算：有效 sfdRef = sfdRef + sfdGtRef
// （与小程序 _engineSatParams 一致；sfdGtRef 为 0/空时原样）。
export function splitForm(form) {
  const satParams = { frequencyBand: satelliteBand(form) }
  const linkParams = { altitudeUnit: 'km' }
  for (const fld of ALL_FIELDS) {
    const v = fld.type === 'num' ? halfStr(form[fld.key]) : form[fld.key]   // 数值字段归一全角→半角
    if (fld.target === 'sat') satParams[fld.key] = v
    else linkParams[fld.key] = v
  }
  const gtRef = parseFloat(satParams.sfdGtRef)
  const sfd = parseFloat(satParams.sfdRef)
  if (gtRef && !isNaN(gtRef) && !isNaN(sfd)) satParams.sfdRef = sfd + gtRef
  return { satParams, linkParams }
}
