# 对地覆盖分析升级与精度验证

2026-12-14 · Windows · Node 22.16.0 · Electron · AMD Ryzen 9 8945HX

本报告串联五项功能、交叉测试和已知边界。技术附件为[等值线方案与任务快照](coverage-templates.md)、[批量导出与格式验算](coverage-batch.md)、[地面剖面与特征定位](coverage-cuts.md)及[区域性能原始记录](coverage-region-results.json)。三个子任务并行开发并互审，主任务负责共享接口、区域与站点统计、主页面集成和回归。

## 一、资料、对应关系与入口

| 官方公开能力 | 平台入口与实现 | 差异 |
|---|---|---|
| [3.8 发布说明](https://www.ticra.com/satsoft-3-8/)及[选择性应用截图](https://www.ticra.com/wp-content/uploads/2026/12/Apply_to_antennas_annot_2_enhanced-6.png)展示卫星分组的天线树、逐项勾选、复制与保存 | 对地或对星 → 天线设置 → 电平 → 等值线方案。支持跨星筛选、逐项选择、按档位或数值匹配、预览、用户模板、四种内置样式和一次撤销 | 全局标注单独应用。未虚设 EOC、反转及独立复合波束开关。沿用平台 JSON |
| [3.8 批量导出截图](https://www.ticra.com/wp-content/uploads/2026/12/Batch_export_annot.png)及[3.7 的 GXT](https://www.ticra.com/satsoft-3-7-is-released/)展示卫星节点集中导出 | 对地卫星右键 → 导出文件 → 批量导出 KML / GXT。默认每天线一份，可选已绘制、指定天线、全束或已选束、拆束、目录及 ZIP | GXT 图数超限分卷，字段限制及显式容差见附件。仅做本平台和独立几何回读 |
| [3.6 区域及性能表分析](https://www.ticra.com/satsoft-3-6-is-released/)展示面积比例、保证值和分布曲线 | 对地天线右键 → 区域性能分析。多束默认联合覆盖，可选逐波束分析。各 Polygon 分别统计或求并集 | [官方示例](https://www.ticra.com/wp-content/uploads/2023/10/Pol_perf_analysis_results.png)只展示单个复合波束。独立点波束的联合选束、WGS84 等面积积分及无数据规则由本平台定义 |
| 同版的性能表分布分析 | 对地性能指标表 → 性能结果 → 统计分析。复用结果行、当前筛选和框选站点，可选波束及最佳服务 | 站点等权，可见的有效数值列决定可选指标。原始表格仍支持逐行时刻和高度 |
| [3.5 任意剖面](https://www.ticra.com/satsoft-3-5-is-released/)展示地图划线、密度、分量和复合曲线、波动与交叉电平 | 对地天线右键 → 方向图剖面。地图取点或拖动、手输节点、折线、经线、纬线、穿峰方位、双游标、事件定位与本地方案 | 本次为地表距离 km。最佳服务是逐点选束，不进行相干合成，也未加入天线角域切面 |

[产品介绍](https://www.ticra.com/software/satsoft/)给出方向图导入、制图、方向性、EIRP 和 G/T 工作流。已查看两张官方截图及四版说明。公开材料没有披露求积网格、边界裁剪、插值与分位算法，未取得 SATSOFT 同输入数值基准，不声称两套软件数值一致或方案文件互通。

本地核查了 GRD 导入与覆盖可视化设计、GRD 和 ACP4 格式说明，以及天线缓存、设置、对地与对星覆盖、性能表、波束地图、文件管理、投影、极化、测量、地理图元、脚本、导出与 Electron 服务。当前预置覆盖索引为空，未找到可用的 SATSOFT 用户手册和真实 GRD 工程基准。本报告的数值样本均为构造场或可复算的几何例子。

## 二、关键界面

截图来自本地 Electron 验收宿主。区域和剖面的模拟卫星采用真实方向图计算和项目二维地图投影。布局、控件、曲线及地图叠层使用实际开发组件。

| 对地方案 | 对星方案 |
|---|---|
| ![对地方案](coverage-screens/contour-ground.png) | ![对星方案](coverage-screens/contour-shell-en.png) |
| ![KML](coverage-batch-kml.png) | ![GXT](coverage-batch-gxt.png) |
| ![区域分析和地图](coverage-screens/region-zh.png) | ![英文区域分析](coverage-screens/region-en.png) |
| ![站点等权统计](coverage-screens/stations-zh.png) | ![剖面与游标](coverage-screens/cuts-zh.png) |

另见[英文深色剖面](coverage-screens/cuts-en.png)。

## 三、共用采样与物理量

1. 卫星、天线、原始波束号形成来源标识。任务在同一轮同步读取时钟、位置、姿态、挂点和目标，按需读取方向图。分析在冻结的 UTC 时刻进行，播放时间轴时按「刷新时刻」重取。站点表沿用各行自带的时刻、海拔和表配置。跨功能对照需用相同时间、零海拔、同一指向、同一极化和计算设置。
2. 复用平台 WGS84 地理坐标至 ECEF、椭球法向和天线基底。可见条件为卫星至地面点的反向向量与当地向上法向点积 ≥ 0。投至天线参数网格后直接调用 coverage.js 的场值函数。解析模型按模型求值，网格按原有功率或复场插值路径取样，非正功率按原有回退规则处理。越界、缺数据、不可见及实际低于门限分开处理。
3. 地图取线与批量导出使用 Whittaker 加密后的网格及相应峰值函数。站点、区域、剖面使用原方向图连续取值。显示密度不改变点采样。线条、网格最大点、插值峰值和真实连续最大值可能有差异，不能用屏幕像素反推场值。
4. 方向性 D 使用所选 P1、P2 或 RSS。两分量的比值显示 dB，禁止作为绝对功率量换算。参数场值沿用性能表，含增益偏置和原路损。相对峰值模式按纯方向图 refinedPeakDb 扣峰，输入参考模式保留绝对参数读数，等值线阈值为档值加参考值。地图相对峰值档使用含偏置或路损的场峰。三者基准应按条件分别对照。
5. 效率 η 以百分数输入，G = D + 10 log₁₀(η/100) dBi。已校准的增益方向图应取 100%。EIRP = G + P馈入，单位 dBW。G/T = G − 10 log₁₀(T系统 / 1 K)，单位 dB/K。PFD = EIRP − 10 log₁₀[4π(1000 R)²]，R 为斜距 km，结果 dBW/m²。效率、馈入功率和温度按所需项目显式输入，本次所有选中波束共用一组值。原始方向图的绝对标定仍由数据提供方确认。未加入频谱密度、馈线附加损耗或大气损耗。
6. 原参数场的绝对距离项按千米计算，不能直接作以米为基准的 PFD。相对距离项为 −20 log₁₀(R/H)，H 为该时刻实际星高。斜率沿用性能表方位、俯仰各 +0.1° 前向差分的梯度模。XPD 沿用自动共极化与平台极化基转换，AR 由双复场计算。缺相位的 ACP4、Eutelsat 和标量高斯留空。真双分量场的正交分量为零时沿用内核有限截断值。
7. 区域联合覆盖在同一网格上逐点比较所选极化的绝对方向性，极化比配置按 RSS 选束。等值取列表靠前的束。相对峰值、衰减、参数场、PFD、XPD、轴比和斜率均读取该服务束的值，缺失则留空。各束共用效率和馈入功率时，按方向性选束与按 EIRP 选束等效。参数场中极化、路损或相对基准不兼容时只允许逐束分析。方向图剖面和站点表沿用各自原有选束规则。

## 四、区域积分、分布与导出

**几何。** WGS84 椭球长半轴 a，第一偏心率 e，令 s=sinφ，q(s)=(1−e²)[s/(1−e²s²)+atanh(es)/e]。等积纬度满足 sinβ=q(s)/q(1)，等积球半径 a√[q(1)/2]。随后作斜轴 Lambert 方位等积投影。多区域在平均方向与球面 192 个候选中心间最大化最小顶点点积，降低对跖奇异风险。

**边界。** 用 GeographicLib WGS84 最短测地线连接顶点，初始弦间距不大于 5 km。各环投影面积与椭球测地多边形面积比对，误差超过 max(10⁻⁹ km², 10⁻⁶ × 面积) 时在受控规模内四分步长重试或拒绝。通过 polygon-clipping 求并集和孔洞。按行带内顶点及边与列界交点分段，对配对边围成的线性梯形积分，按单元交集面积及一阶矩确定采样位置。重心落在交集外时回退到内部点。每个连通分区有独立网格，狭长区域短边至少四格。对当前最优和最差候选做 3×3 局部搜索，步长逐半到 1/256 格。细化点不重复计入分布。

**误差来源。** 单元边界按几何面积裁剪，地平线、有效场边界及门限穿越单元仍以该单元的代表点判别。极小岛、窄零陷和更优孤立极值可能未命中。增加 N 有助于收敛，误差不保证单调。长边格数与波束数无关，快速 128，标准 320，精细 512，自定义 4 到 1536。每网格最多 240 万点，所有结果序列合计最多 2000 万个采样值。

**服务分区。** 分区面积为该束取得服务权的单元面积，包含低于门限的单元。分区覆盖面积只计服务束指标满足门限的单元，各束相加等于联合覆盖面积。方向性、增益、EIRP 和 G/T 的 ≥ 门限下，次强值也达到门限的单元计入重叠面积，三束以上重叠仍只计一次。地图用独立颜色显示分区、重叠、有效未覆盖及无效样本。极值点归属在局部搜索结束后重新取样。

**分布。** 总面积 A、可见面积 V、有效面积 W 分列。不可见为 A−V，可见无数据为 V−W。门限量为 Σ Aᵢ I(Gᵢ 满足条件)，可选 ≥、≤、闭区间或闭区间的补集。覆盖比例的分母可选 A、V 或 W。无效样本不参与分子。统计均值、总体标准差和分位仅取有效样本。权重采用补偿求和，均值和方差用加权 Welford 递推。功率类另列 10 log₁₀[Σ Aᵢ 10^(Gᵢ/10) / W]，计算先减最大值再还原。

**反查。** CDF 计 ≤，CCDF 计 ≥，等值样本两侧都计入。Pp 取累计权重首次达到 p% 的值。中位数恰好平分时取中间两值平均。95% 保证值是至少 95% 所选分母能达到的最大下限，轴比、衰减及斜率改为最小上限。有效面积不足时留空。站点的权重恒为 1，各束内部和最佳服务均按输入行号去重。相同坐标的不同输入站号保留。表中的记录数统计原有站束行。

**输出。** Excel 含 Config、Results、Percentiles、Distribution、Histogram，联合模式另含 Service，支持重叠统计时另含 Overlap。配置含 UTC、格数、顶点、基底、极化、偏置、参考值和计算选项。覆盖率、CDF、CCDF、直方图比例和曲线导出共用所选分母，分布表保留两侧门限量和基数。曲线导出约 20 万节点以上按步长取点并保留尾点，统计仍用全量。结果 CSV、曲线 CSV 和单个区域序列的原始采样 CSV 分开导出。联合采样 CSV 含服务束和可用的次强值。统计图 PNG 为四倍画布。

## 五、精度交叉验证

### 椭球面积

以 GeographicLib 的多边形测地面积为参照，对比全部裁剪单元面积之和。边的测地构造和参照面积均使用 GeographicLib，求积路径独立。另用解析比例验证权重和门限。下表 N=80，单位为 km²。

| 试例 | 椭球参照 | 单元积分 | 相对误差 |
|---|---:|---:|---:|
| 赤道 1°×1° | 12308.778361 | 12308.777475 | 7.20×10⁻⁸ |
| 70°N 同跨度 | 4157.942715 | 4157.942430 | 6.87×10⁻⁸ |
| 85°N 微小矩形 | 0.00002174364784 | 0.00002174364784 | 2.48×10⁻¹¹ |
| 70°S 起、宽 0.002° 长 6° | 58.346438 | 58.346436 | 3.84×10⁻⁸ |
| 179°E 至 179°W，40°N 起 | 18825.200194 | 18825.198815 | 7.33×10⁻⁸ |
| 包含北极的三角形 | 1634782.820861 | 1634782.696446 | 7.61×10⁻⁸ |
| 凹多边形 | 31606184.605617 | 31606182.066679 | 8.03×10⁻⁸ |

还验证了重复区域并集、内部孔洞、独立同形区域、相距近 180° 的两个区域、半区门限及地平线。经纬各 ±2° 的区域中，按东西两半取 1 与 2，门限 ≥2 比例为 0.5，总体标准差为 0.5。仅东半区可见且仅东北象限有效时，V/A=0.5，W/A=0.25，误差容限 10⁻¹⁰。恒定 14 的场在门限 14 与 15 时覆盖率分别为 100% 与 0%。真实 GEO 高斯在经度 78° 至 84° 的区域出现部分几何可见、全区无有效方向图的组合。

### 解析场收敛

在等积平面构造 G=40−3(x²+y²)/10000，x、y 为 km。37 dB 等值线半径为 100 km，圆完全在区域内。以圆面积除以上述 ±2° 区域的椭球面积得到 15.948248668%。耗时为一次 Node 运行中建网、计算与核对，非运行时间上界。

| N | 采样数 | ≥37 覆盖率 % | 95% 保证值 dB | 最小 dB | 最大 dB | ms |
|---:|---:|---:|---:|---:|---:|---:|
| 32 | 1024 | 16.020504 | 18.830298 | 10.470152 | 40 | 4.10 |
| 64 | 4096 | 15.825132 | 18.883821 | 10.470427 | 40 | 6.36 |
| 128 | 16384 | 15.971661 | 18.825218 | 10.470566 | 40 | 14.57 |
| 256 | 65280 | 15.936226 | 18.782640 | 10.470663 | 40 | 49.69 |

N=256 的覆盖率误差为 −0.012023 个百分点。另以 10% 保证值对应的内接圆反算门限。95% 等值线会裁到区域边界，不能直接按完整圆求值。

### 方向图、统计与文件

- 数列 4、2、1、3 加三项无效值，均值与中位数为 2.5，总体标准差 √1.25。10、10、0 按 45、50、5 加权，算术均值 9.5，功率均值 10 log₁₀(9.55)，95% 和 99% 保证值分别为 10 和 0。等值门限 10 的两侧累计分别为 100 和 95。
- 双圆极化恒幅 10 与 1，同点 XPD 为 20 dB，AR 为 20 log₁₀(11/9)。方向性、参数、斜率、XPD 和 AR 与性能表差值小于 10⁻¹⁰。效率 50% 对应增益 10 log₁₀(50.5)，温度 101 K、效率 100% 时 G/T 为 0。星下点 40 dBi、功率 10 dBW、斜距 35786033 m 的 PFD 对照反平方公式，容差 10⁻⁸ dB。
- [方案验算](coverage-templates.md)以幅度 100 加偏置 2 得 42 dB，样式复制前后场值严格相等。1000 个冷目标应用无需读取文件。
- [文件验算](coverage-batch.md)用 WGS84 空间位置反算高斯离轴角，七位坐标试例最大电平误差 3.19×10⁻⁷ dB。GXT 掠地端点最大绝对仰角 5.67×10⁻⁶°。100 束按 99+1 分卷。多闭合区、跨日界线、边界开线、非法名、重名、部分失败和取消均有回归。
- [剖面验算](coverage-cuts.md)独立使用赤道象限、子午象限、近对跖测地距离，以及解析峰位 4.37 km、−3 dB 宽 2.8 km、−6 dB 宽 2.8√2 km。验证多峰、相切、缺口、服务跳变与连续交叉，不跨缺口累计宽度。

## 六、性能与生命周期

区域基准使用 101² 解析高斯网格、经度 ±50°、纬度 ±35°、约 9719 万 km²，N=400，各 134712 个几何采样位置。多束采用联合覆盖模式。计时含 Worker 任务发送、计算和收回数据，不含地图绘制、文件对话框和报表写盘。内存为采样的渲染进程工作集，含运行时及前一个场景可能尚未回收的分配。

| 波束 | 序列 | 区域耗时 ms | 主要结果数组 MiB | 采样峰值工作集 MiB | 10 ms 心跳最大间隔 ms |
|---:|---:|---:|---:|---:|---:|
| 1 | 1 | 205 | 6.7 | 143.3 | 11.0 |
| 10 | 1 | 451 | 8.2 | 161.6 | 11.8 |
| 100 | 1 | 2721 | 8.2 | 198.6 | 11.7 |

| 波束 | KML 含写盘 ms | 导出工作集峰值 MiB | 剖面每束 10001 点 ms | 剖面堆及数组增量 MiB |
|---:|---:|---:|---:|---:|
| 1 | 43 | 162.4 | 55.3 | 4.0 |
| 10 | 106 | 178.0 | 232.0 | 6.8 |
| 100 | 351 | 202.4 | 1932.0 | 25.6 |

剖面单束 100001 点耗时 191.3 ms，分块最长让出间隔 23.75 ms。批量按组写盘并逐束发送，剖面分片让出事件循环。区域每次任务传一次所选方向图，每区只回传一次网格，每序列转移结果缓冲。取消和关闭终止 Worker，改动配置后丢弃旧任务。界面保留所选序列的全量统计，100 束场景仍需要数百 MiB。

站点统计对 1 万条及以上记录按 3000 条分批给 Worker，仅传必要列和行号，返回极值行索引。对地只读结果超过 500 行启用可视区渲染，完整排序和选区沿用原网格数据。12000 站、24000 条测试验证统计数量、每束分母、DOM 行数小于 100 及滚至第 24000 条。未对这个试例的交互帧率作保证。

## 七、独立复查、兼容性与已修问题

除开发者自测外，三个并行子任务交叉复查了方案与采样快照、批量波束归属和文件边界、分位与地理积分、剖面服务切换和窗口清理。主任务再对集成、导出回读与性能复测。下列问题已有复现和修正。

| 发现 | 修复与核对 |
|---|---|
| 原批量应用覆盖极化和偏置，跳过从未加载的目标 | 新界面默认只选 13 项样式，按字段白名单保存 v2。无历史天线延迟按原默认配置回放，支持 v1、非法文件拒绝、撤销及重新打开 |
| 同一会话删除第 2 束再恢复删除前快照时原始序号错配 | 按原始数据和删除记录恢复，多 set 和解析天线均验证 1、2、3 原序号与实际场值 |
| 解锁地理指向在移动卫星后冷热加载不一致，实时跟踪后重开可能重复平移 | 保存指向参考位置。卫星由 (0°,0°) 至 (20°,3°)，原指向 (1°,2°) 在冷、热、重开与再次跟踪均为 (21°,5°) |
| 低轨相对距离误用 GEO 参考高度 | 550 km 星下点原本把 20 dB 算成约 56.267 dB。显式传入实际星高后复算为 20 dB。对地与对星取值、参数网格和批量计算同步调整 |
| 标量格式的补零分量产生虚假 XPD | 标量返回空值，真复场即使指定分量为零也可从 RSS 取得极化。比值场按 RSS 选服务束 |
| 近对跖的分离区域曾投影至错误一侧 | 增加多中心候选和逐环误差检查，0° 附近与跨 180° 矩形并集对椭球面积之和的误差断言小于 2×10⁻⁶ |
| XPD 服务切换发生跳变时宽度少算 | 在 4.4 km 跳变的 10 km 试例中验证两侧宽度 4.4 和 5.6 km，不生成虚假连续交点 |
| Excel 模型含响应式配置行，Electron 无法克隆 | 发送前移除行代理，实际生成工作簿再读回核对表数值和分布。CSV 检查区域名，PNG 检查文件签名 |
| 24000 条记录同时渲染导致界面验收超时 | 渲染可见行并保留全量计算。滚到末行、选择末站得到 1 站 2 条、切换筛选及重新请求全部站点均复测通过 |

项目快照保留天线设置和延迟设置。用户模板存储键为 satsim.grd.contourTemplates.v2，剖面方案为 satsim.grd.cuts.v1。撤销历史仅保留当前会话最近一次批量应用。旧工程中已经丢失指向参考星位的情况无法倒推出原始偏移。工程保存与恢复通过真实覆盖模块状态序列化、重建实例和同会话回放验证，未操作用户工程文件。

## 八、文件清单

以下为本任务涉及路径。共享工作区中另有开发中的功能，清单不将同文件其他改动计入本任务。

- 公共接线和依赖修改于 `src/pages/ConstellationMap3D.vue`、`package.json`、`package-lock.json`。新增直接依赖 geographiclib-geodesic、polygon-clipping 和 zip-stream。
- 方案新增 `src/components/ContourSchemeDialog.vue`、`src/viz/grd/{contourScheme,useContourSchemes,captureAntennas,capturePattern,capturePattern.worker}.js`。修改 `src/components/GrdSetSections.vue`、`src/viz/grd/{useGrdCoverage,useShellCoverage}.js`。
- 批量新增 `src/components/GrdBatchExport.vue`、`src/viz/grd/{batchExport,batchExport.worker,batchProcessor,batchContours}.js`、`src/viz/gxt/batchImport.js`、`electron/services/coverageBatch.js`。修改 `src/viz/{gxt,kml}/{parse,serialize}.js`、`src/components/{FileManager,BeamMapPanel}.vue`、`src/viz/beammap/useBeamMapDisplay.js`、`electron/ipc/register.js`、`electron/preload.js`。
- 区域和统计新增 `src/analysis/{AnalysisWindow,BeamPicker,DistributionChart,StatisticsPanel,RegionWindow,RegionOverlay,StationWindow}.vue` 和 `src/analysis/{language,sampling,statistics,export,regionGrid,regionRun,region.worker,station.worker}.js`。修改 `src/perf/GroundPerfWin.vue`、`src/components/ExcelGrid.vue`、`src/viz/grd/{usePerfTable,useSatPerfTable,perfWinHost}.js`。
- 剖面新增 `src/components/PatternCutsWindow.vue`、`src/analysis/cuts/{CutOverlay,CutPlot}.vue` 和 `src/analysis/cuts/{path,features,run}.js`。
- 新增并登记 `packages/core/test/{grdSelectiveScheme,coverageBatch,coverageStatistics,regionAnalysis,patternCuts}.test.mjs`。
- 本目录新增本报告和三个专项报告，`coverage-ui.mjs`、`coverage-fixture.js`、`coverage-templates-ui.mjs`、`coverage-templates-ui-entry.js`、`coverage-batch-ui.cjs`、`coverage-batch-fixture.mjs`、`coverage-{cuts,region}-{ui,bench}.mjs`、`coverage-{cuts,region}-renderer.js`、`coverage-region-bench.js`、`coverage-region-results.json`、`coverage-batch-{kml,gxt}.png` 及 `coverage-screens/` 下本报告引用的七张截图。

## 九、验收记录

2026-12-14 在工程根目录执行。PowerShell 使用 npm.cmd 透传参数。

| 命令或宿主 | 结果 |
|---|---|
| `npm.cmd test -- --check` | 337 个测试文件均存在、无重复或漏登记 |
| 下列专项命令 | 23/23 个文件通过，16.1 s。其中含 5 个新增文件和两个同期清单问题的复核 |
| `npm.cmd test` | 337/337 个文件执行，336 通过，1 失败，405.0 s。退出码 1 |
| `npm.cmd run build` | 退出码 0，主进程、预载及渲染包均产出，渲染阶段 52.00 s |
| `coverage-templates-ui.mjs` | 对地、对星设置组件、选择源与目标、方案与模板存取、撤销、冷读 Worker 通过 |
| `coverage-batch-ui.cjs` | 真实预载、IPC、Worker、临时目录写入和回读。ZIP 内 2 个 KML 共 5 束，另 3 个 GXT，状态前后一致 |
| `coverage-region-ui.mjs` | 区域、站点、筛选与选择、大表、取消后重算、地图遮罩、清除、极值定位、游标、导出及 Excel 回读通过。末次离屏窗口退出后 Chromium 报一次 GPU command buffer 状态警告，断言及进程退出码正常 |
| `coverage-cuts-ui.mjs` | 取点、拖动、双游标、图层退出、方案重开与删除、导出载荷通过 |

**历史与并发区分。** 变更前全量 326 个文件，rainDiversity、linkChain 和 sunOutageModes 三项失败。最后一项在基线和最终运行中均为 `AssertionError [ERR_ASSERTION]: 峰值时刻差 762s`，断言要求 ≤300 s，位于 [sunOutageModes.test.mjs](../../packages/core/test/sunOutageModes.test.mjs)。前两项在工作区后续运行通过，本任务没有改动对应模型或测试。中间一轮清单已引用 jointRun、jointOrbits，而同期任务尚未创建两份测试，曾出现模块不存在。文件就位后清单、专项和全量均重新运行，这两项通过。没有放宽断言或删除登记项。全量仍有上述日凌失败。

复跑命令如下，界面验收将重写此目录对应截图，基准会刷新区域 JSON。

```powershell
npm.cmd test -- --check
npm.cmd test -- grdSelectiveScheme coverageBatch patternCuts coverageStatistics regionAnalysis perfTimedCache satPerfTargets polKernel grdTickPartial grdContourScheme perfMirror perfCityLayer shellCovGates kmlCoverage gxtJson beamScript windowShell apertureModel edgeRefine whittaker gridXlsx jointRun jointOrbits
npm.cmd test
npm.cmd run build
node docs/research/coverage-templates-ui.mjs
node docs/research/coverage-batch-ui.cjs --bench
node docs/research/coverage-region-ui.mjs
node docs/research/coverage-cuts-ui.mjs
node docs/research/coverage-region-bench.mjs
node --expose-gc docs/research/coverage-cuts-bench.mjs
```

## 十、剩余风险与验证范围

- 以上为生产组件的独立 Electron 验收。宿主使用隔离的用户目录、构造数据与二维投影，部分文件选择、站点消息、定位回调由测试接口代替。未在完整三维主窗口逐一复演右键菜单、并发工具快捷键、背面裁剪或用户实际工程整文件的打开和另存。未进行长期内存泄漏压力测试。
- 未用 SATSOFT、GIMS 或 Google Earth 外部软件互验。GXT 仅验证平台格式和几何约束。动态非 GEO 快照、比值极化和带路损场的轮廓不应直接用于 GEO 增益申报。未测试外部真实超大多源 GRD。冷读过程中外部文件如被替换，任务没有冻结磁盘内容。
- 积分层支持孔洞，现有 Polygon 入口仅传单外环。测地线边界与现有按经纬连接的显示轮廓可能有差别。自相交、近全球、大于半球或含投影奇点的异常多边形不保证可算。跨屏跳变或背面时地图会跳过不连续单元，无法连续裁边时边缘可呈网格状，数值统计独立于显示。
- 极窄瓣、极窄缺口、瞬间切换、极小掠地弧须用更细网格或更小间距复核。指定分辨率下未命中的结构无法由局部细化保证恢复。未验证所有极化基与厂商约定。峰值、测距和面积误差仅约束已列出的算例。
- 后台任务和图层随窗口关闭释放。大表的原始方向图取值、超大 CSV 编码、报表组装和地图绘制仍有主线程开销。成百副大型天线、极细网格与超大工作簿的峰值内存仍需真实数据验证。
- 本次未打正式安装包、上传或推送。
