// 再生式链路预算（v1：再生式上行）参数 schema。
// 由 NGSO 参数集裁剪而来（见 ../ngso/ngsoParams.js）：
//   · 删除「收信站群」整组（星上再生解调，无弯管收信站）；
//   · 卫星改为「卫星群」——像载波信号库一样多份配置，发信站按「卫星」列各自选用一份；
//     卫星配置为纯参数表单（手动轨道高度+倾角，v1 不含 SGP4 选星），删除
//     SFD / G/Tref / IBO / OBO / 转发器带宽 及全部下行/转发器项；
//   · 全部干扰项删除；其中「上行干扰项」(C/ACI · C/ASI · C/XPI · HPA C/IM) 移入发信站列表逐站配置。
//   · 卫星 G/T 从卫星移到发信站——G/T 随波束位置随站而异，是「卫星×发信站」配对量，由各发信站手填（见 uplink 组 G_Ts）。
// 默认值 = MEO Ku 预设（2026-07 起，替换原「GEO Ku 弯管大站」失真口径——那套全默认会跑出 C/N≈58 dB）：
//   轨道 8000 km/45°；卫星点波束 G/T 10 dB/K；再生上/下行地面端统一 2.4 m 用户站（工作点 EIRP 42 dBW
//   ≈0.2W 功放@2.4m）；下行「再生下行 EIRP」25 dBW 为**该载波**的下行 EIRP（再生直发口径，非整波束饱和值）。
//   这一列曾与 GSO / NGSO 同叫「卫星EIRP」——那两窗是整波束饱和值（缺省 46），同名不同义，v1.5.0 起按端到端的叫法分开：
//   GSO / NGSO「卫星饱和 EIRP」、再生式「再生下行 EIRP」。
//   新建配置的初始值即这套缺省；站表 / 地球站库里留空的数值格，组参前也按它补（withFieldDefaults，灰字 = 入算值）——
//   引擎的空值回退是弯管口径（卫星 G/T 2 dB/K、卫星 EIRP 46 dBW），不能拿来顶再生式的缺省。
// 每个字段 target：'sat'→satParams，'link'→linkParams，'meta'→仅 UI（载波信号/卫星 id，不进引擎）。

import { defaultsFor, withFieldDefaults } from '../ngso/ngsoParams.js'
import { satelliteBand } from '../shared/lbSatBand.js'
import { halfStr, pf } from '../shared/num.js'   // 全角减号/数字归一到半角，避免负数（经纬度/EIRP/SFDref 等）被引擎 Number()/parseFloat() 吞掉
// 数值字段（type:'num'）先归一全角→半角再入参；文本/select 原样（勿改站名等）
const putNum = (obj, f, v) => { obj[f.key] = f.type === 'num' ? halfStr(v) : v }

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
      // 其余体制恒为 null，引擎不看（见 packages/core/utils/ntnPhy.js）。与 GSO / NGSO / E2E 三份同形；
      // 漏掉这一条时 3GPP 载波在本窗口会整条退回 DVB 换算（2026-09-07 补）。
      { key: 'phy', label: '物理层参数', def: null, target: 'link' },
      { key: 'margin', label: '目标链路余量', unit: 'dB', type: 'num', def: '3.00', target: 'link' },
      // 计算方式（求解策略）随载波入库。再生式上下行解耦、无转发器功带之分，故只有两种：
      //   power  设置工作点：上行取发信站功放功率(opPowerW)、下行取收信站 G/T → 求余量（出厂默认，沿用原口径）
      //   margin 设置余量：给定系统余量 → 上行反解所需功放功率、下行反解所需 G/T
      // 星间/激光链路不受此栏约束（其工作点由链路自身参数给定）。target:'op' 不进引擎参数，App 换算成求解器 opt.mode。
      { key: 'calcMode', label: '计算方式', type: 'select', options: ['power', 'margin'], def: 'power', target: 'op' }
    ]
  },
  {
    // 卫星群：每份配置一份表单（手动轨道），发信站「卫星」列选用。删除 SFD/GTref/IBO/OBO/转发器带宽。
    // 干扰系数（上行四项 + 下行四项）随卫星入库——与 GSO/NGSO 一致：干扰是卫星/系统级参数（同一颗星
    // 服务的各链路共用），故放在「卫星群」逐星配置，不再随地球站站型走。仍 target:'sat' → satParams，
    // 引擎口径不变；br:true 令上/下行两组各自另起一行（见 RegenSatPanel 的 rsp-break）。
    key: 'sat', title: '卫星群', icon: 'sat',
    fields: [
      { key: 'satelliteName', label: '卫星名称', type: 'text', def: 'Satellite', target: 'sat' },
      { key: 'centerFrequency', label: '上行中心频率', tip: '上行中心频率', unit: 'GHz', type: 'num', min: 0.1, max: 100, def: '14.25', target: 'link', pair: 'up' },
      { key: 'uplinkPolarization', label: '上行极化方式', tip: '上行极化方式', type: 'select', options: ['V', 'H', 'L', 'R'], def: 'V', target: 'link', pair: 'up' },
      // 下行频率/极化：再生式下行模式用（上行模式忽略）。一颗星天然有上/下行两套频率极化，故并入卫星群。
      { key: 'rxCenterFrequency', label: '下行中心频率', tip: '下行中心频率（再生式下行用）', unit: 'GHz', type: 'num', min: 0.1, max: 100, def: '12.5', target: 'link', pair: 'dn' },
      { key: 'downlinkPolarization', label: '下行极化方式', tip: '下行极化方式（再生式下行用）', type: 'select', options: ['V', 'H', 'L', 'R'], def: 'H', target: 'link', pair: 'dn' },
      { key: 'orbitAltitude', label: '轨道高度', tip: '圆轨道高度；选星（卫星/天线树选择、从星历搜索）后由所选卫星轨道自动确定。手动几何下改它即重算各行斜距', unit: 'km', type: 'num', min: 0, minEx: true, def: '8000', target: 'link', pair: 'orbit' },
      { key: 'orbitInclination', label: '轨道倾角', tip: '轨道倾角；选星后由所选卫星轨道根数自动确定', unit: '°', type: 'num', min: 0, max: 180, def: '45', target: 'sat', pair: 'orbit' },
      // 干扰系数（上行四项 + 下行四项）——随卫星逐星配置（与 GSO/NGSO 同）。target:'sat' → satParams。
      { key: 'aciUplinkFactor', label: '上行 C/ACI', tip: '上行载波功率与邻道干扰功率之比', unit: 'dB', type: 'num', def: '30', target: 'sat', br: true },
      { key: 'adjUplinkFactor', label: '上行 C/ASI', tip: '上行载波功率与邻星干扰功率之比', unit: 'dB', type: 'num', def: '25', target: 'sat' },
      { key: 'xpolUplinkFactor', label: '上行 C/XPI', tip: '上行载波功率与交叉极化干扰功率之比，雨致去极化另计', unit: 'dB', type: 'num', def: '26', target: 'sat' },
      { key: 'hpaIntermodFactor', label: 'HPA C/IM', tip: '发射高功率放大器的载波功率与互调干扰功率之比', unit: 'dB', type: 'num', def: '24', target: 'sat' },
      { key: 'aciDownlinkFactor', label: '下行 C/ACI', tip: '下行载波功率与邻道干扰功率之比', unit: 'dB', type: 'num', def: '30', target: 'sat', br: true },
      { key: 'adjDownlinkFactor', label: '下行 C/ASI', tip: '下行载波功率与邻星干扰功率之比', unit: 'dB', type: 'num', def: '25', target: 'sat' },
      { key: 'xpolDownlinkFactor', label: '下行 C/XPI', tip: '下行载波功率与交叉极化干扰功率之比，雨致去极化另计', unit: 'dB', type: 'num', def: '26', target: 'sat' },
      { key: 'xpdrIntermodFactor', label: '下行 C/IM', tip: '卫星发射载波功率与互调干扰功率之比，留空时不计互调干扰', unit: 'dB', type: 'num', def: '21', target: 'sat' }
    ]
  },
  {
    // 地球站库：每份配置 = 一种站型的收发射频参数（side:'common' 收发共用 / side:'tx' 发射链 / side:'rx' 接收链）。
    // 一份配置 = 一座站 = 一面天线：口径收发共用（rxKey 标注收侧引擎键名），效率随收发频段分设。
    // 干扰系数已上移「卫星群」逐星配置（与 GSO/NGSO 一致，见 sat 组）——不再随站型走。
    // 站表（发/收信站群）只留站址信息 + 「地球站配置」选择列。
    key: 'station', title: '地球站', icon: 'dish',
    fields: [
      { key: 'antennaDiameter', rxKey: 'rxAntennaDiameter', label: '天线口径', tip: '收发共用天线的物理口径', side: 'common', unit: 'm', type: 'num', min: 0.1, max: 50, def: '2.4', target: 'link' },
      { key: 'antennaEfficiency', label: '天线口径效率', side: 'tx', unit: '%', type: 'num', min: 0, minEx: true, max: 100, def: '65', target: 'link' },
      { key: 'paBackoff', label: '功放输出回退', side: 'tx', unit: 'dB', type: 'num', min: 0, def: '0', target: 'link' },
      { key: 'feederLoss', label: '发射馈线损耗', tip: 'MEO 预设 0.5 dB：2.4 m 用户站短馈线（大型关口站长波导为 3 dB 量级）', side: 'tx', unit: 'dB', type: 'num', min: 0, def: '0.5', target: 'link' },
      { key: 'uplinkPowerControl', label: '上行功率控制', tip: '上行功率控制 (Uplink Power Control)', side: 'tx', type: 'select', options: ['否', '是', '自定义'], def: '否', target: 'link' },
      { key: 'upcValue', label: '上行功率补偿量', tip: '上行功率控制的自定义补偿量', side: 'tx', unit: 'dB', type: 'num', def: '0', target: 'link' },
      { key: 'uplinkOtherLoss', label: '上行其他路径损耗', alias: ['其他损耗', 'Other losses'], tip: '未单列的上行指向损耗、极化失配损耗、天线罩和连接器损耗', side: 'tx', unit: 'dB', type: 'num', min: 0, def: '0.3', target: 'link' },
      // —— 工作点（再生上行的功放，随站型入库；target:'op' 不进 linkParams，由 App 换成引擎 power 模式）——
      //   载波「计算方式」=设置工作点(power) 时按此值走引擎 power 模式算上行余量；=设置余量(margin) 时它不参与，
      //   功放由目标余量反解（见 CARRIER_FIELDS 的 calcMode；v1.3.6 曾删过反解档，v1.3.8 随载波入库加回）。
      // hero:true 仅指渲染位置——与口径并列排在配置面板顶部主参数条（功放是站型的另一个定性指标），side 仍为 'tx'。
      { key: 'opPowerW', label: '功放功率预设', tip: '扣除功放输出回退前的发射功率', side: 'tx', hero: true, unit: 'W', type: 'num', min: 0, minEx: true, def: '0.2', target: 'op' },
      // —— 接收链（工作点 G/T 的构成量）：天线（口径共用公共字段）+ 噪温 + 馈线 → 引擎按 gOverTe = 天线增益 − 系统噪温dB − 馈线损耗 算 G/T（含精确雨致 G/T 劣化）——
      { key: 'rxAntennaEfficiency', label: '天线口径效率', side: 'rx', unit: '%', type: 'num', min: 0, minEx: true, max: 100, def: '65', target: 'link' },
      { key: 'rxAntennaNoiseTempMode', label: '天线噪声温度模式', tip: '自动采用 ITU-R P.618-14 §3 晴空天空噪声温度，另计 25 K 地面拾取工程估值。自定义值以晴空为基准。', side: 'rx', type: 'select', options: ['自动', '自定义'], def: '自动', target: 'link' },
      { key: 'rxAntennaNoiseTemp', label: '天线噪声温度', tip: '接收天线输出端的晴空噪声温度', side: 'rx', unit: 'K', type: 'num', min: 0, def: '35', target: 'link' },
      { key: 'rxReceiverNoiseTemp', label: '接收机等效噪声温度', side: 'rx', tip: '折算至接收机输入端的等效噪声温度', unit: 'K', type: 'num', min: 0, def: '75', target: 'link' },
      { key: 'rxFeederLoss', label: '接收馈线损耗', side: 'rx', unit: 'dB', type: 'num', min: 0, def: '0.2', target: 'link' },
      { key: 'downlinkOtherLoss', label: '下行其他路径损耗', alias: ['其他损耗', 'Other losses'], tip: '未单列的下行指向损耗、极化失配损耗、天线罩和连接器损耗', side: 'rx', unit: 'dB', type: 'num', min: 0, def: '0.3', target: 'link' }
    ]
  },
  {
    // 发信站群：「载波信号 / 卫星 / 地球站配置」三个选择列 + 站址列 + 卫星G/T（逐站手填）。
    // 发射链射频参数（天线/功放/馈线/UPC/干扰）由所选「地球站配置」提供（见 station 组）。
    key: 'uplink', title: '发信站群', icon: 'up',
    fields: [
      // 列序＝按【实体】分段，一段一个列组（见 RegenLinkBudgetApp 的 GROUPS_STATION）：
      //   载波（载波信号配置）｜卫星（卫星 + 该星对本站的 G/T）｜地球站（站型配置 + 站址 + 几何）｜链路（雨强/可用度）
      // 「地球站配置」不再与载波/卫星并列成「配置」组——它就是这座站的站型（口径/功放/馈线），与站址同属这座站。
      // frozen 标记保留但链路表已按 freezeKeys=false 取消冻结（全列随横滚）。
      { key: 'basebandId', label: '载波配置', alias: ['载波信号配置'], type: 'select', options: [], def: '', target: 'meta', frozen: true },
      { key: 'satelliteId', label: '卫星', type: 'select', options: [], def: '', target: 'meta', frozen: true },
      // 卫星 G/T（再生式逐发信站取值）：同一颗星服务不同站因波束位置不同而 G/T 各异——「卫星×发信站」
      // 配对量，故留在站表逐站手填（不入地球站库）；列位紧跟「卫星」，与它同属卫星列组。
      { key: 'G_Ts', label: '卫星接收 G/T', alias: ['卫星G/T', 'Satellite G/T'], tip: '地球站方向的卫星接收系统品质因数 G/T', unit: 'dB/K', type: 'num', def: '10', target: 'link' },
      { key: 'stationId', label: '地球站配置', type: 'select', options: [], def: '', target: 'meta', frozen: true },
      { key: 'earthStationLocation', label: '地球站位置', type: 'text', def: '北京', target: 'link', city: 'tx', frozen: true },
      { key: 'longitude', label: '经度', unit: '°E', type: 'num', min: -180, max: 360, def: '116.4074', target: 'link' },
      { key: 'latitude', label: '纬度', unit: '°N', type: 'num', min: -90, max: 90, def: '39.9042', target: 'link' },
      // 仰角：几何=自动最差 时它是【门限】（决定最差几何，斜距最大）；几何=手动 时它就是【本条链路的仰角】，
      // 与同组的「斜距」一起直接送进引擎，不解算任何轨道关系。故标签/口径随几何模式切换（见 _geoCols）。
      { key: 'minElevation', label: '最小工作仰角', alias: ['最低仰角', 'Min. Elevation', 'Tx station · Min. Elevation', '发信站·最低仰角', 'Tx station · Minimum operating elevation'], manualLabel: '仰角', tip: '发信站对卫星的最低工作仰角，决定最差几何（斜距最大）', manualTip: '发信站对卫星的仰角（手动几何：直接送进引擎，不解算轨道）', unit: '°', type: 'num', min: -90, max: 90, def: '10', target: 'link' },
      // 斜距（手动几何专用列）：几何=自动最差 时由几何求解器覆盖，故只在手动模式下显示与生效。
      { key: 'slantRange', label: '斜距', tip: '发信站到卫星的星地斜距。随仰角 / 纬度 / 海拔 / 轨道高度自动计算（WGS-84，取绕站一圈的最大值），也可直接改；上述四项变化时重新计算。', unit: 'km', type: 'num', min: 0, minEx: true, def: '', target: 'link', manualOnly: true },
      { key: 'altitude', label: '海拔高度', alias: ['海拔', 'Altitude', 'Tx station · Altitude', '发信站·海拔', 'Tx station · Height above mean sea level'], tip: '相对于平均海平面的地球站高度', unit: 'km', type: 'num', def: '', target: 'link', auto: 'elev' },
      // 工作点（功放功率）已随站型移入「地球站配置」发射参数（opPowerW，见 station 组）
      { key: 'rainRate', label: '降雨率 R₀.₀₁', alias: ['R0.01%', 'Tx station · R0.01%', '发信站·R0.01%', 'Tx station · Rain rate R₀.₀₁'], tip: 'ITU-R P.837-8 平均年内超越 0.01% 时间的 1 分钟点降雨率', unit: 'mm/h', type: 'num', min: 0, def: '', target: 'link', auto: 'rain' },
      { key: 'uplinkAvailability', label: '年可用度', tip: '超过 99.999% 为雨衰外推估算，最高 99.99999%，100% 为晴空', alias: ['可用度', 'Availability', 'Tx station · Availability', '发信站·可用度', 'Tx station · Annual availability'], unit: '%', type: 'num', min: 0, max: 100, def: '100', target: 'link' }   // 出厂 100%＝晴天（p=0：雨衰 / 云衰 / XPD 全不计入，2026-09-16 用户拍板）
    ]
  },
  {
    // 收信站群（再生式下行）：站址列 + 三个选择列 + 卫星EIRP（逐站手填）。
    // 接收链射频参数（天线/噪温/馈线/干扰）由所选「地球站配置」提供，工作点 G/T 由其按引擎口径算出
    // （不再支持「直接输入设备 G/T」——设备 G/T 系统噪温未知，无法自洽推出雨致 G/T 劣化）。
    // 列序与发信站群同构（见其注）：载波｜卫星（卫星 + 该星对本站的下行 EIRP）｜地球站（站型 + 站址 + 几何）｜链路。
    // 组归属见 RegenLinkBudgetApp 的 _STN_GROUP。
    key: 'downlink', title: '收信站群', icon: 'down',
    fields: [
      { key: 'basebandId', label: '载波配置', alias: ['载波信号配置'], type: 'select', options: [], def: '', target: 'meta' },
      { key: 'satelliteId', label: '卫星', type: 'select', options: [], def: '', target: 'meta' },
      // 卫星下行 EIRP（再生式逐收信站取值）：同一颗星服务不同站因波束位置不同而 EIRP 各异——
      // 「卫星×收信站」配对量，故留在站表逐站手填；列位紧跟「卫星」，与它同属卫星列组。
      { key: 'rxEIRP', label: '下行载波 EIRP', alias: ['再生下行 EIRP', 'Regenerative Downlink EIRP'], tip: '收信站方向的下行单载波等效全向辐射功率', unit: 'dBW', type: 'num', def: '25', target: 'link' },
      { key: 'stationId', label: '地球站配置', type: 'select', options: [], def: '', target: 'meta' },
      { key: 'rxEarthStationLocation', label: '地球站位置', type: 'text', def: '北京', target: 'link', city: 'rx' },
      { key: 'rxLongitude', label: '经度', unit: '°E', type: 'num', min: -180, max: 360, def: '116.4074', target: 'link' },
      { key: 'rxLatitude', label: '纬度', unit: '°N', type: 'num', min: -90, max: 90, def: '39.9042', target: 'link' },
      { key: 'rxMinElevation', label: '最小工作仰角', alias: ['最低仰角', 'Min. Elevation', 'Rx station · Min. Elevation', '收信站·最低仰角', 'Rx station · Minimum operating elevation'], manualLabel: '仰角', tip: '收信站对卫星的最低工作仰角，决定最差几何（斜距最大）', manualTip: '收信站对卫星的仰角（手动几何：直接送进引擎，不解算轨道）', unit: '°', type: 'num', min: -90, max: 90, def: '10', target: 'link' },
      { key: 'rxSlantRange', label: '斜距', tip: '收信站到卫星的星地斜距。随仰角 / 纬度 / 海拔 / 轨道高度自动计算（WGS-84，取绕站一圈的最大值），也可直接改；上述四项变化时重新计算。', unit: 'km', type: 'num', min: 0, minEx: true, def: '', target: 'link', manualOnly: true },
      { key: 'rxAltitude', label: '海拔高度', alias: ['海拔', 'Altitude', 'Rx station · Altitude', '收信站·海拔', 'Rx station · Height above mean sea level'], tip: '相对于平均海平面的地球站高度', unit: 'km', type: 'num', def: '', target: 'link', auto: 'elev' },
      { key: 'rxRainRate', label: '降雨率 R₀.₀₁', alias: ['R0.01%', 'Rx station · R0.01%', '收信站·R0.01%', 'Rx station · Rain rate R₀.₀₁'], tip: 'ITU-R P.837-8 平均年内超越 0.01% 时间的 1 分钟点降雨率', unit: 'mm/h', type: 'num', min: 0, def: '', target: 'link', auto: 'rain' },
      { key: 'rxDownlinkAvailability', label: '年可用度', tip: '超过 99.999% 为雨衰外推估算，最高 99.99999%，100% 为晴空', alias: ['可用度', 'Availability', 'Rx station · Availability', '收信站·可用度', 'Rx station · Annual availability'], unit: '%', type: 'num', min: 0, max: 100, def: '100', target: 'link' }   // 出厂 100%＝晴天（p=0：雨衰 / 云衰 / XPD 全不计入，2026-09-16 用户拍板）
    ]
  },
  {
    // 星间链路群（再生式微波 ISL）：几何模式决定这张表的形状（见 RegenLinkBudgetApp 的 _geoCols）——
    //   · 几何=自动最差（autoOnly 列）：发射卫星 → 接收卫星两星均选自「卫星群」，由两星轨道经
    //     ngsoGeometry.solveIslWorstCase 严格求最差星间距离与互视可见度（另在 UI 计算）。
    //   · 几何=手动（manualOnly 列）：不选卫星，星间距离由 islRangeKm 逐条给定，软件不解算任何轨道
    //     关系（也就没有互视可见度/多普勒/访问窗口）。那个数可用「星间链路距离」工具按两星轨道算。
    //   · 链路预算复用 NGSO 引擎 RF 星间预算：发射 EIRP(islEirp) 在发射卫星、接收 G/T(islGT) 在接收卫星。
    //   · 无地面/大气/雨衰；四项 target:'sat' → satParams；target:'geom' 三项只喂几何/距离，不进链路引擎。
    key: 'isl', title: '星间链路群', icon: 'isl',
    fields: [
      { key: 'basebandId', label: '载波配置', alias: ['载波信号配置'], type: 'select', options: [], def: '', target: 'meta' },
      { key: 'txSatelliteId', label: '发射卫星', type: 'select', options: [], def: '', target: 'meta', autoOnly: true },
      { key: 'rxSatelliteId', label: '接收卫星', type: 'select', options: [], def: '', target: 'meta', autoOnly: true },
      { key: 'islEirp', label: '发射 EIRP', alias: ['发射EIRP', 'Tx EIRP'], tip: '接收卫星方向的发射等效全向辐射功率', unit: 'dBW', type: 'num', def: '45', target: 'sat' },
      { key: 'islGT', label: '接收 G/T', alias: ['接收G/T', 'Rx G/T'], tip: '星间链路接收系统品质因数', unit: 'dB/K', type: 'num', def: '12', target: 'sat' },
      // 星间干扰：与星地那八项不是同一个物理域（真空段无雨致去极化、无地面 ASI 路径），且随这条
      // 链路的几何与频率复用而变，故聚合成一项挂在这条星间链路上（与 islEirp/islGT 同构），不挂卫星。
      { key: 'islCI', label: '星间 C/I', alias: ['星间C/I', 'ISL C/I'], tip: '星间载波功率与同频、邻道及交叉极化干扰总功率之比', unit: 'dB', type: 'num', def: '', target: 'sat' },
      { key: 'islFreq', label: '星间载波频率', alias: ['星间频率', 'ISL Frequency'], tip: '星间链路频率（GHz，典型 Ka/V 频段星间）', unit: 'GHz', type: 'num', min: 0.1, max: 100, def: '23', target: 'sat' },
      { key: 'islMiscLoss', label: '星间其他路径损耗', alias: ['其他损耗', 'Other losses'], tip: '指向/极化/馈线等未单列损耗之综合（dB）', unit: 'dB', type: 'num', min: 0, def: '1', target: 'sat' },
      { key: 'islAtmMargin', label: '大气净空高度', alias: ['大气余量', 'Atmospheric Margin'], tip: '星间视线相对于地表的最小净空高度，仅用于遮挡判断', unit: 'km', type: 'num', min: 0, def: '100', target: 'geom', autoOnly: true },
      // 最大工作距离：把「几何上互视」收窄成「工程上会用这条链路」。留空＝不限，最差工况就落在
      // 擦着地球临边那一瞬（几何可达极限，真系统到那之前早已切换链路）。见 ngsoGeometry.solveIslWorstCase。
      { key: 'islMaxRange', label: '最大工作距离', tip: '该星间链路实际会用到的最大星间距离（km）。留空 = 不限，最差工况取几何可达的最大互视距离（必然是擦着地球临边的那一瞬，偏保守）。给定后：最差 = 「互视且距离 ≤ 该值」的样本中距离最大者，可用度与访问窗口按同一条件重算。', unit: 'km', type: 'num', min: 0, minEx: true, def: '', target: 'geom', autoOnly: true },
      // 星间链路距离（手动几何专用列）：这条链路的星间距离，直接送进引擎算 FSL，不解算轨道。
      { key: 'islRangeKm', label: '星间链路距离', tip: '用于计算自由空间损耗的卫星间斜距', unit: 'km', type: 'num', min: 0, minEx: true, def: '', target: 'geom', manualOnly: true }
    ]
  },
  {
    // 星间激光链路群（简化版，按 MathWorks Satcom Toolbox 官方光学 ISL 示例重构）：发射卫星 → 接收卫星，两星均选自「卫星群」。
    //   接收光功率  P_rx[dBm] = P_tx + OE_tx + OE_rx + G_tx + G_rx − LP_tx − LP_rx − L_PS − L_other
    //     望远镜增益 G  = 10·lg((π·D/λ)²)；光学效率 OE = 10·lg(η)；指向损耗 LP = 4.3429·(π·D/λ)²·θ²（θ=rad）；
    //     自由空间损耗 L_PS = 20·lg(4π·d/λ)（d = 几何最差星间距离，真空段无大气/雨/云）。
    //   链路余量 LM = P_rx − P_req（P_req = 接收机灵敏度/所需接收功率，用户输入）。
    //   软件只套用上式，各输入值由用户给定；不做 C/N₀·Eb/N₀·光子/bit·指向抖动衰落等派生。
    //   几何复用 solveIslWorstCase（双 SGP4 + 地球临边遮挡）；可用度 = 几何互视占比（空间对空间无雨）。
    //   除 meta（选星）与 geom（大气余量，仅喂几何）外，所有字段扁平进 laserParams 交光学引擎。
    //   依据：https://www.mathworks.com/help/satcom/ug/optical_satellite_communication_link_budget_analysis.html
    key: 'laser', title: '星间激光链路群', icon: 'laser',
    fields: [
      { key: 'txSatelliteId', label: '发射卫星', type: 'select', options: [], def: '', target: 'meta', frozen: true, autoOnly: true },
      { key: 'rxSatelliteId', label: '接收卫星', type: 'select', options: [], def: '', target: 'meta', frozen: true, autoOnly: true },
      // —— MathWorks 功率链输入项（软件只套公式，值由用户给定）——
      { key: 'txPowerDbm', label: '发射光功率 P_tx', tip: '发射端光学系统输入光功率', unit: 'dBm', type: 'num', def: '30', target: 'laser' },
      { key: 'wavelengthNm', label: '波长 λ', tip: '工作波长 λ（nm）；决定望远镜增益与自由空间损耗', unit: 'nm', type: 'num', min: 0, minEx: true, def: '1550', target: 'laser' },
      { key: 'txApertureMm', label: '发射口径 D_tx', tip: '发射望远镜口径 D_tx（mm）；增益 G_tx = 10·lg((π·D/λ)²)', unit: 'mm', type: 'num', min: 0, minEx: true, def: '80', target: 'laser' },
      { key: 'rxApertureMm', label: '接收口径 D_rx', tip: '接收望远镜口径 D_rx（mm）；增益 G_rx = 10·lg((π·D/λ)²)', unit: 'mm', type: 'num', min: 0, minEx: true, def: '80', target: 'laser' },
      { key: 'txOpticsEff', label: '发射光学效率 η_tx', tip: '发射光学系统的功率传输效率，取值范围 (0, 1]', unit: '', type: 'num', min: 0, minEx: true, max: 1, def: '0.8', target: 'laser' },
      { key: 'rxOpticsEff', label: '接收光学效率 η_rx', tip: '接收光学系统的功率传输效率，取值范围 (0, 1]', unit: '', type: 'num', min: 0, minEx: true, max: 1, def: '0.8', target: 'laser' },
      { key: 'txPointingErrUrad', label: '发射指向误差', tip: '发射光轴与卫星视线之间的夹角', unit: 'µrad', type: 'num', min: 0, def: '1', target: 'laser' },
      { key: 'rxPointingErrUrad', label: '接收指向误差', tip: '接收光轴与卫星视线之间的夹角', unit: 'µrad', type: 'num', min: 0, def: '1', target: 'laser' },
      { key: 'rxSensitivityDbm', label: '接收机灵敏度 P_req', tip: '达到指定误比特率所需的最小接收光功率', unit: 'dBm', type: 'num', def: '-35.5', target: 'laser' },
      { key: 'otherLossDb', label: '其他损耗 L', tip: '附加/未细分损耗 L（dB，正值，可选；公式末的 −L 项）', unit: 'dB', type: 'num', min: 0, def: '0', target: 'laser' },
      // —— 几何（仅喂几何求解，不进功率链）：几何=自动最差 才有；手动几何下只留 islRangeKm ——
      { key: 'islAtmMargin', label: '大气净空高度', alias: ['大气余量', 'Atmospheric Margin'], tip: '星间视线相对于地表的最小净空高度，仅用于遮挡判断', unit: 'km', type: 'num', min: 0, def: '100', target: 'geom', autoOnly: true },
      { key: 'islMaxRange', label: '最大工作距离', tip: '该激光链路实际会用到的最大星间距离（km）。留空 = 不限，最差工况取几何可达的最大互视距离（必然是擦着地球临边的那一瞬，偏保守）。给定后：最差 = 「互视且距离 ≤ 该值」的样本中距离最大者，可用度与访问窗口按同一条件重算。', unit: 'km', type: 'num', min: 0, minEx: true, def: '', target: 'geom', autoOnly: true },
      { key: 'islRangeKm', label: '星间链路距离', tip: '用于计算自由空间损耗的卫星间斜距', unit: 'km', type: 'num', min: 0, minEx: true, def: '', target: 'geom', manualOnly: true }
    ]
  }
]

export const ALL_FIELDS = FIELD_GROUPS.flatMap((g) => g.fields)
const _grp = (k) => FIELD_GROUPS.find((g) => g.key === k).fields
export const CARRIER_FIELDS = _grp('carrier')
export const SAT_FIELDS = _grp('sat')
export const TX_FIELDS = _grp('uplink')
export const RX_FIELDS = _grp('downlink')
export const ISL_FIELDS = _grp('isl')
export const LASER_FIELDS = _grp('laser')
export const ES_FIELDS = _grp('station')  // 地球站库：一份配置的全部收发射频字段
export const ES_COMMON_FIELDS = ES_FIELDS.filter((f) => f.side === 'common')   // 收发共用（天线口径；rxKey=收侧引擎键）
export const ES_TX_FIELDS = ES_FIELDS.filter((f) => f.side === 'tx')   // 发射链（发信站引用，含工作点 target:'op'）
export const ES_RX_FIELDS = ES_FIELDS.filter((f) => f.side === 'rx')   // 接收链（收信站引用）

export { defaultsFor, withFieldDefaults }   // 后者：留空格按 f.def（灰字）入算，见 ngsoParams.js

// 引擎需要一套完整的 NGSO 弯管入参才能良定求解；再生口径下这些下行/转发器量数学上相消（已冒烟验证）。
// 此处提供占位默认，仅为让引擎跑通，绝不影响再生式上行结果。
// 转发器占位（sfd/带宽/回退）——干扰八项（上/下行）已上移「卫星群」逐星供给（见 SAT_FIELDS，target:'sat'），
// 不在占位内：由各 build 函数的 SAT_FIELDS 循环写入 satParams。
const XPDR_PLACEHOLDER = { sfdRef: '-84', sfdGtRef: '0', transponderBandwidth: '36', BOi: '6', BOo: '3' }
// 干扰占位（仅星间 ISL 用：星间 C/N 不依赖地面上/下行干扰环境，给全集占位让弯管引擎良定；地面上/下行由卫星群供给）
const INTF_PLACEHOLDER = {
  aciUplinkFactor: '30', adjUplinkFactor: '25', xpolUplinkFactor: '26', hpaIntermodFactor: '24',
  aciDownlinkFactor: '30', adjDownlinkFactor: '25', xpolDownlinkFactor: '26', xpdrIntermodFactor: '21'
}
const DL_LINK_DEFAULTS = {
  rxCenterFrequency: '12.5', downlinkPolarization: 'H',
  rxAntennaDiameter: '3.7', rxAntennaEfficiency: '65', rxEIRP: '46',
  rxAntennaNoiseTemp: '35', rxReceiverNoiseTemp: '75', rxDownlinkAvailability: '100',
  rxFeederLoss: '0.2', downlinkOtherLoss: '0.3'
}

// 组装单条再生式上行链路的 { satParams, linkParams }：某颗卫星(satForm) + 某份载波信号(carrierForm)
// + 某发信站(txStation) + 该站所选地球站配置(esForm，发射链射频参数；缺省用库默认值)。
export function buildRegenParams(satForm, carrierForm, txStation, esForm) {
  if (!esForm) esForm = { ...defaultsFor(ES_COMMON_FIELDS), ...defaultsFor(ES_TX_FIELDS) }
  const satParams = { frequencyBand: satelliteBand(satForm) }
  const linkParams = { altitudeUnit: 'km' }
  // 卫星群字段按 target 分流
  for (const f of SAT_FIELDS) putNum(f.target === 'link' ? linkParams : satParams, f, satForm[f.key])
  // 载波
  for (const f of CARRIER_FIELDS) { if (f.target === 'op') continue; putNum(linkParams, f, carrierForm[f.key]) }   // 求解策略(target:'op')不进引擎
  // 地球站配置：公共（天线口径）+ 发射链（效率/功放/馈线/UPC）→ linkParams；上行干扰(target:'sat') → satParams；
  // 工作点(target:'op'，opPowerW) 不进引擎——App 换成 power 计算方式（给定功放功率）
  for (const f of ES_COMMON_FIELDS) putNum(linkParams, f, esForm[f.key])
  for (const f of ES_TX_FIELDS) {
    if (f.target === 'op') continue
    putNum(f.target === 'sat' ? satParams : linkParams, f, esForm[f.key])
  }
  // 发信站：站址等 uplink 链路字段 → linkParams；
  // meta(载波信号/地球站配置/卫星 id) 与 op(工作点) 不进引擎（工作点由 UI 换算成功放 W 后走 power 模式）
  for (const f of TX_FIELDS) {
    if (f.target === 'meta' || f.target === 'op') continue
    putNum(f.target === 'sat' ? satParams : linkParams, f, txStation[f.key])
  }
  // 下行/转发器占位（引擎需完整入参；再生口径相消）。干扰八项已由上方 SAT_FIELDS 循环按卫星写入 satParams。
  Object.assign(satParams, XPDR_PLACEHOLDER)
  Object.assign(linkParams, DL_LINK_DEFAULTS)
  // 下行地理镜像发信站，使弯管引擎下行几何良定（再生不参与；主计算另注入 rxSlantRange 覆盖）
  linkParams.rxEarthStationLocation = txStation.earthStationLocation
  linkParams.rxLongitude = txStation.longitude
  linkParams.rxLatitude = txStation.latitude
  linkParams.rxMinElevation = txStation.minElevation
  linkParams.rxAltitude = txStation.altitude
  linkParams.rxRainRate = txStation.rainRate
  linkParams.rxOrbitAltitude = linkParams.orbitAltitude
  // 引擎入口换算：有效 sfdRef = sfdRef + sfdGtRef（与 NGSO 一致；此处 sfdGtRef=0 原样）
  const gtRef = parseFloat(satParams.sfdGtRef)
  const sfd = parseFloat(satParams.sfdRef)
  if (gtRef && !isNaN(gtRef) && !isNaN(sfd)) satParams.sfdRef = sfd + gtRef
  // 剥离 Vue 响应式代理，避免经 Electron IPC 结构化克隆报错
  return { satParams: JSON.parse(JSON.stringify(satParams)), linkParams: JSON.parse(JSON.stringify(linkParams)) }
}

// —— 工作点换算：工作点EIRP(dBW) ⇄ 功放大小(W)（与引擎口径一致，已对表验证）——
// 引擎：txAntennaGain = 20lg(πD/λ) + 10lg(η)，stationEIRP = 功放dBW − 功放回退 + 天线增益 − 馈线损耗。
// 频率取该发信站所选卫星的上行中心频率；station 参数传该站所选「地球站配置」表单
// （antennaDiameter/antennaEfficiency/feederLoss/paBackoff 均已移入地球站库）。
const _C_LIGHT = 0.299792458   // GHz·m（λ = c/f）
export function txAntennaGainDbi(diameterM, effPct, freqGHz) {
  const D = pf(diameterM); const eff = pf(effPct); const f = pf(freqGHz)
  if (!(D > 0) || !(eff > 0) || !(f > 0)) return NaN
  const lambda = _C_LIGHT / f
  return 20 * Math.log10(Math.PI * D / lambda) + 10 * Math.log10(eff / 100)
}
// 工作点EIRP(dBW) → 功放大小(W)。station 提供 antennaDiameter/antennaEfficiency/feederLoss/paBackoff，satForm 提供 centerFrequency。
export function eirpToPowerW(eirpDbw, station, satForm) {
  const eirp = pf(eirpDbw); if (isNaN(eirp)) return NaN
  const g = txAntennaGainDbi(station.antennaDiameter, station.antennaEfficiency, satForm.centerFrequency)
  const feeder = pf(station.feederLoss) || 0
  const backoff = pf(station.paBackoff) || 0
  if (isNaN(g)) return NaN
  const paDbw = (eirp - g + feeder) + backoff       // 功放建议功率(dBW)
  return Math.pow(10, paDbw / 10)
}
// 功放大小(W) → 工作点EIRP(dBW)
export function powerWToEirp(powerW, station, satForm) {
  const w = pf(powerW); if (!(w > 0)) return NaN
  const g = txAntennaGainDbi(station.antennaDiameter, station.antennaEfficiency, satForm.centerFrequency)
  const feeder = pf(station.feederLoss) || 0
  const backoff = pf(station.paBackoff) || 0
  if (isNaN(g)) return NaN
  const selectedPower = 10 * Math.log10(w) - backoff
  return selectedPower + g - feeder
}

// ==================== 再生式下行（广播）====================
// 收信站群按弯管口径给引擎喂一套完整入参才能良定求解——再生下行只读引擎的下行损耗/几何中间量，
// 上行侧数学上不参与（引擎跑一次即可）。此处给上行占位默认，仅让引擎跑通，绝不影响再生下行结果。
// 上行站占位（不含 centerFrequency/uplinkPolarization——那两项由卫星群供给 linkParams）
const UP_LINK_DEFAULTS = {
  antennaDiameter: '6.2', antennaEfficiency: '65', G_Ts: '2',
  uplinkAvailability: '100', uplinkPowerControl: '否', upcValue: '0',
  paBackoff: '0', feederLoss: '3.5', uplinkOtherLoss: '0.3'
}

// 组装单条再生式下行链路的 { satParams, linkParams }：某颗卫星(satForm) + 某份载波信号(carrierForm)
// + 某收信站(rxStation) + 该站所选地球站配置(esForm，接收链射频参数；缺省用库默认值)。
// 收信站 G/T 由配置的天线/噪温/馈线走引擎原生 gOverTe（含精确雨致 G/T 劣化）；卫星下行 EIRP(rxEIRP,target:'link') 直发（再生无转发器回退）。
export function buildRegenDownlinkParams(satForm, carrierForm, rxStation, esForm) {
  if (!esForm) esForm = { ...defaultsFor(ES_COMMON_FIELDS), ...defaultsFor(ES_RX_FIELDS) }
  const satParams = { frequencyBand: satelliteBand(satForm) }
  const linkParams = { altitudeUnit: 'km' }
  // 卫星群字段按 target 分流（含上/下行频率极化、轨道）
  for (const f of SAT_FIELDS) putNum(f.target === 'link' ? linkParams : satParams, f, satForm[f.key])
  // 载波
  for (const f of CARRIER_FIELDS) { if (f.target === 'op') continue; putNum(linkParams, f, carrierForm[f.key]) }   // 求解策略(target:'op')不进引擎
  // 地球站配置：公共（天线口径 → 收侧引擎键 rxKey）+ 接收链（效率/噪温/馈线）→ linkParams；下行干扰(target:'sat') → satParams
  for (const f of ES_COMMON_FIELDS) if (f.rxKey) putNum(linkParams, { ...f, key: f.rxKey }, esForm[f.key])
  for (const f of ES_RX_FIELDS) {
    if (f.target === 'op') continue
    putNum(f.target === 'sat' ? satParams : linkParams, f, esForm[f.key])
  }
  // 收信站：站址等下行链路字段 → linkParams；meta 不进引擎
  for (const f of RX_FIELDS) {
    if (f.target === 'meta' || f.target === 'op') continue
    putNum(f.target === 'sat' ? satParams : linkParams, f, rxStation[f.key])
  }
  // 上行占位（引擎需完整入参；再生下行只读下行结果，上行相消）。干扰八项已由上方 SAT_FIELDS 循环按卫星写入 satParams。
  Object.assign(satParams, XPDR_PLACEHOLDER)
  Object.assign(linkParams, UP_LINK_DEFAULTS)
  // 上行地理镜像收信站，使弯管引擎上行几何良定（再生不参与；主计算另注入 slantRange 覆盖）
  linkParams.earthStationLocation = rxStation.rxEarthStationLocation
  linkParams.longitude = rxStation.rxLongitude
  linkParams.latitude = rxStation.rxLatitude
  linkParams.minElevation = rxStation.rxMinElevation
  linkParams.altitude = rxStation.rxAltitude
  linkParams.rainRate = rxStation.rxRainRate
  linkParams.rxOrbitAltitude = linkParams.orbitAltitude
  // 引擎入口换算：有效 sfdRef = sfdRef + sfdGtRef（与 NGSO 一致；此处 sfdGtRef=0 原样）
  const gtRef = parseFloat(satParams.sfdGtRef)
  const sfd = parseFloat(satParams.sfdRef)
  if (gtRef && !isNaN(gtRef) && !isNaN(sfd)) satParams.sfdRef = sfd + gtRef
  return { satParams: JSON.parse(JSON.stringify(satParams)), linkParams: JSON.parse(JSON.stringify(linkParams)) }
}

// —— 收信站工作点换算：G/T ⇄ 噪温模式（与引擎 gOverTe 同口径，下行频率取该站所选卫星的下行频率；
//    station 参数传该站所选「地球站配置」表单——接收链天线/噪温/馈线字段均已移入地球站库）——
// 下行接收天线增益（dBi）
export function rxAntennaGainDbi(diameterM, effPct, freqGHz) {
  const D = pf(diameterM); const eff = pf(effPct); const f = pf(freqGHz)
  if (!(D > 0) || !(eff > 0) || !(f > 0)) return NaN
  const lambda = _C_LIGHT / f
  return 20 * Math.log10(Math.PI * D / lambda) + 10 * Math.log10(eff / 100)
}
// 接收系统等效噪声温度 → dBK（与引擎 systemNoiseTempK 同口径：含馈线损耗噪声贡献）
export function rxSystemNoiseTempDb(antTempK, rxTempK, feederLossDb) {
  const at = pf(antTempK); const rt = pf(rxTempK); const fl = pf(feederLossDb) || 0
  if (isNaN(at) || isNaN(rt)) return NaN
  const fLin = Math.pow(10, fl / 10)
  const Tsys = at / fLin + 290 * (1 - 1 / fLin) + rt
  return Tsys > 0 ? 10 * Math.log10(Tsys) : NaN
}
// 噪温模式 → 设备 G/T（dB/K）：G/T = 天线增益 − 系统噪温dB − 馈线损耗（严格对齐引擎 gOverTe）。
// 收信站群「收信站 G/T」只读列的实时预览取值即由此算得。
// 口径取公共字段 antennaDiameter（收发共用一面天线）；旧调用兜底读 rxAntennaDiameter。
export function rxGtFromNoise(station, satForm) {
  const dia = (station.antennaDiameter !== undefined && station.antennaDiameter !== '') ? station.antennaDiameter : station.rxAntennaDiameter
  const g = rxAntennaGainDbi(dia, station.rxAntennaEfficiency, satForm && satForm.rxCenterFrequency)
  const tdb = rxSystemNoiseTempDb(station.rxAntennaNoiseTemp, station.rxReceiverNoiseTemp, station.rxFeederLoss)
  const fl = pf(station.rxFeederLoss) || 0
  if (isNaN(g) || isNaN(tdb)) return NaN
  return g - tdb - fl
}

// ==================== 再生式星间链路（微波 ISL）====================
// 组装单条星间链路的 { satParams, linkParams }：发射卫星(txSatForm) + 某份载波信号(carrierForm) + 星间链路配置(islLink)。
// islHopDistance（星间距离）由主计算注入 satParams（此处不含）：几何=自动最差 取几何解出的最差距离，
// 几何=手动 取本条链路的 islRangeKm。
// 上/下行为引擎跑通所需占位，ISL 只读 islPerHopCN，数学上不参与。
// txSatForm 可为空（手动几何不选卫星）：卫星身份与占位频率退回缺省，不影响 ISL 结果。
export function buildRegenIslParams(txSatForm, carrierForm, islLink) {
  const satParams = {}
  const linkParams = {}
  txSatForm = txSatForm || {}
  // 卫星身份取发射卫星（频段等；ISL RF 预算不依赖，仅标注）
  satParams.satelliteName = txSatForm.satelliteName
  satParams.frequencyBand = satelliteBand(txSatForm)
  // 载波（门限/带宽）
  for (const f of CARRIER_FIELDS) { if (f.target === 'op') continue; putNum(linkParams, f, carrierForm[f.key]) }   // 求解策略(target:'op')不进引擎
  // ISL 各项（target:'sat'，含星间干扰 islCI——留空即引擎不计入）；islAtmMargin(target:'geom') 只喂几何，不进引擎
  for (const f of ISL_FIELDS) if (f.target === 'sat') putNum(satParams, f, islLink[f.key])
  satParams.islMode = 'rf'; satParams.islHops = 1
  // 上下行占位（引擎需完整入参才能良定；ISL 只读 islPerHopCN）。ISL 不依赖地面干扰环境，用干扰占位全集。
  Object.assign(satParams, XPDR_PLACEHOLDER, INTF_PLACEHOLDER)
  Object.assign(linkParams, UP_LINK_DEFAULTS, DL_LINK_DEFAULTS)
  // 占位频率/极化/几何（引擎上下行需斜距；ISL 不读，取固定占位）
  linkParams.centerFrequency = txSatForm.centerFrequency || '14.25'
  linkParams.rxCenterFrequency = txSatForm.rxCenterFrequency || '12.5'
  linkParams.uplinkPolarization = 'V'; linkParams.downlinkPolarization = 'H'
  linkParams.orbitAltitude = txSatForm.orbitAltitude || '1145'
  linkParams.rxOrbitAltitude = linkParams.orbitAltitude
  linkParams.earthStationLocation = '发'; linkParams.longitude = '116.4074'; linkParams.latitude = '39.9042'
  linkParams.rxEarthStationLocation = '收'; linkParams.rxLongitude = '116.4074'; linkParams.rxLatitude = '39.9042'
  linkParams.distanceMode = 'slantRange'; linkParams.slantRange = 2000; linkParams.minElevation = 10
  linkParams.rxDistanceMode = 'slantRange'; linkParams.rxSlantRange = 2000; linkParams.rxMinElevation = 10
  // 有效 sfdRef 换算（与其余口径一致）
  const gtRef = parseFloat(satParams.sfdGtRef); const sfd = parseFloat(satParams.sfdRef)
  if (gtRef && !isNaN(gtRef) && !isNaN(sfd)) satParams.sfdRef = sfd + gtRef
  return { satParams: JSON.parse(JSON.stringify(satParams)), linkParams: JSON.parse(JSON.stringify(linkParams)) }
}

// ==================== 再生式星间激光链路（MathWorks 简化光学功率链）====================
// 组装单条激光星间链路的扁平入参 laserParams（交自研光学引擎 computeRegenLaserIslMode）。
// 与微波 ISL 不同：不复用 NGSO RF 引擎，无 satParams/linkParams 之分——所有光学/调制/指向字段扁平入参。
// 星间激光无速率/带宽概念，灵敏度直接由接收机灵敏度 P_req(dBm) 给定（不挂 RF 载波信号库）。
// islHopDistance（几何最差距离）由主计算按几何求解后注入。
export function buildRegenLaserParams(txSatForm, laserLink) {
  const lp = {}
  // 激光字段：除 meta（选星）与 geom（大气余量，仅喂几何）外全部扁平入参（P_tx/口径/光学效率/指向误差/灵敏度 P_req 等）
  for (const f of LASER_FIELDS) {
    if (f.target === 'meta' || f.target === 'geom') continue
    putNum(lp, f, laserLink[f.key])
  }
  // 发射卫星标注（仅展示）
  if (txSatForm) lp.satelliteName = txSatForm.satelliteName
  return JSON.parse(JSON.stringify(lp))
}
