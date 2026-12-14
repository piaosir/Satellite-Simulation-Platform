# 对地覆盖分析 · 整星批量导出验收

2026-12-14，Windows 运行环境。本文仅报告整星 KML 与 ITU GXT 批量导出。其他分析功能、集成构建与全量测试见总报告。

## 操作与对标

对地覆盖树中右键卫星，选择「导出文件 → 批量导出 KML… / 批量导出 GXT…」。预设为该星全部天线、每副天线一个文件、全部保留波束、包含地表峰值。可改为指定天线、当前已绘制天线、已勾选波束、按波束拆分、卫星名加天线名、重名自动编号或跳过并报告、目录写出或 ZIP。已删除波束不参加，序号继承原始 set 序号。顶栏「导出当前绘制」及可编程导出仍走原入口。

[TICRA SATSOFT 3.8 说明](https://www.ticra.com/satsoft-3-8/)与[官方界面](https://www.ticra.com/wp-content/uploads/2026/12/Batch_export_annot.png)展示在卫星节点的导出子菜单，单次处理该星全部天线，每天线独立 KML。其流程沿用 [SATSOFT 3.7 的 ITU GXT 批量导出](https://www.ticra.com/satsoft-3-7-is-released/)。另查阅了[等值线设置截图](https://www.ticra.com/wp-content/uploads/2026/12/Apply_to_antennas_annot_2_enhanced-6.png)、[3.6](https://www.ticra.com/satsoft-3-6-is-released/)、[3.5](https://www.ticra.com/satsoft-3-5-is-released/)及[产品页](https://www.ticra.com/software/satsoft/)。这些材料未披露内部取线算法、文件命名和错误处理。跨日界线、精度、分组、归档及重名规则按下述平台实现验证。未用 SATSOFT 软件比较数值或验证互读。

![批量导出 KML，浅色中文](coverage-batch-kml.png)

![批量导出 GXT，深色英文](coverage-batch-gxt.png)

## 计算链

- 系统目录选定后，在同一同步执行段读仿真时刻与 `grd.captureAntennas(keys)`。按星固定位置，按需保留目标位置、姿态轴、挂点和独立设置，使用 `beamBasisFrom`。未载入天线惰性读取，解析 GRD 或按参数物化解析天线，不加入地图绘图缓存。已有源数据只读共享，派生缓存留在专用 Worker。
- 每次发送一个波束，原数组保留在宿主。复用 `whittakerBeam`、`fieldDb`、`peakRefDb`。路径损耗启用时先用 `projectGrid` 得到格点斜距，沿用千米斜距，相对路损以冻结的实际星高为参考距离。所有档先转为绝对场值，绝对档直接用原值，相对输入档加参考值，相对峰值档加该波束当前峰值。直接在原天线网格域调用 `bandGeometry`，步长固定为 1，按 `refineAtDens` 和路损决定是否复用 `edgeRefineFor`。独立于地图显示画质。单束派生网格超过 800 万点时显式返回该束错误，不降密度。
- 与实时渲染的差别在投影顺序。批量导出将等值线顶点经 `gridDir`、`projectLimb` 逐点投至 WGS84 椭球。跨地平线段按 `limbMargin` 在天线参数域二分 40 次，用 `limbPoint` 求切点。两个端点均在地平外时额外查中点。复用 `stitchLoops` 拼接，端点匹配量化尺度约 5.6 mm（赤道）。失交的峰值不导出伪地表点。解析高斯无路损时按精确轴向定位，其余情况按当前场最大节点定位，峰值电平仍按共享峰值函数取值。原始 GRD 非节点真峰的位置仍受网格分辨率限制。
- 地图原实现中的视口步长、整批 800 万点的显示回退、三级小数预截断均不用于该出口。角域取线不会强制闭合截断于网格边缘的路径。极小掠地弧若端点与中点均脱离地球仍可能漏取，未给出全局误差界。
- 每次仅保留一个输出组的轮廓和文本，逐组写盘。目录由 Electron 主进程选择，IPC 会话绑定发起窗口及随机令牌。路径清洗，扩展名白名单，独占新建避免覆盖。ZIP 使用项目 ExcelJS/archiver 依赖链中的 zip-stream，并登记直接依赖。上一个条目写入返回后才继续。可取消、按束与按文件记录异常，保留已完成文件，ZIP 在结束时封装已接收条目。冷启动文件 I/O 已在途时可能要等该次读取返回。关闭进程或进程被强杀时的磁盘整包原子性没有承诺。

## 格式约束和差异

**KML**　以卫星和波束分 Folder。ExtendedData 记录天线名、原始波束号、仿真 UTC、极化、偏置、路损、等值线类型、输入参考值、峰值和档位绝对值。保留原始用户档位。复用增益渐变或读取逐档实际线色，包括平台的 rgb() 格式。选择 3 至 8 位坐标小数，默认 6 位。普通闭合线以无填充 Polygon 写出，开线及跨日界线轮廓以 MultiGeometry 内的 LineString 写出，±180° 处成对断开。重读时按标记恢复逻辑归属。未进行 Google Earth 实机互操作验证。

**GXT**　采用 [ITU-R Preface 2026 年 10 月版，Section III Chapter 2 §4.1–4.3](https://www.itu.int/en/itu-r/space/preface/preface_e.pdf#page=135)。每个文件一次 FormatInfo、一次 GeoMain、按波束分别写 COHeader 和 B/C 节。图数超过 99 时按 99 分卷。每图最多 99 条独立线，坐标 4 位小数，轨位 2 位，增益 2 位，按绝对场值减峰值输出相对 dB，峰值记 0。一个相对档的多个不连续区域分别计数。闭线首尾相同，开线须两端均位于地平，方向图数据边缘截断的非地平开线会导致该波束报错。GXT 经度归一到 ±180°，保留跨经线的连续点序，不在日界线人为制造两个非地平端点。

按 `2Np < min(7840, 7967 − 10Nc − 2Nb)` 校验每图总点数，其中 Nc 为线数，Nb 为中心数。仅在超出限制且用户指定容差大于 0 时启用 ECEF 三维点到弦距离的 Ramer–Douglas–Peucker 简化。容差默认 0.1 km，0 关闭。该容差约束量化后离散线点与保留弦的距离，不能单独代表相对真实场的总误差。简化仍超限则报错。保留简化波束计数。

GXT 的 beam_id 按原始序号，最多 8 位。卫星网络名是可编辑的最长 30 位 ASCII 名称，初值从星名过滤，空值用 SAT。原始中文星名、天线名、波束名及计算口径用 ITU 允许的 # 注释记录，非 ASCII 字符转义。adm 初值沿用平台 G，收发、极化鉴别、原因初值为 E、C、C，均可修改。业务上应由申报人确认这些字段与实际申报内容。当前导出为地表轮廓的 format_ver=1 交换文件。动态星为固定时刻几何，long_nom 写该时刻星下经度。非 GEO 动态快照、比值极化、添加路径损耗的场量都不能自动视作合规的 GEO 天线增益申报材料。未用 ITU GIMS 进行正式申报验证。

文件管理器按本平台批量标记拆分 GXT 图，保留单束原文，归档名带天线、原始编号和波束名。同名波束在库中可区分。新 KML 与 GXT 回导的标量统一归入 dB，波束地图仅在含这类数据时提供 dB 选择。普通外部文件和旧版文件保留原归类流程。

## 自动化与数值结果

`node packages/core/test/coverageBatch.test.mjs` 通过。覆盖两颗卫星、三副天线、重复波束名与 XML 特殊字符、已绘制及指定范围、未勾选冷读、工程状态比对、逐星固定几何、ZIP 字节、重名及非法文件名、取消、异常隔离、回读和波束地图入库。100 束实际计算 GXT 分为 99 + 1，原始第 100 束编号回读为 100。其他回归包括 kmlCoverage 30、gxtJson 20、beamScript 174、windowShell 122、cmdIndex 31 项通过。gxtJson 自带外部云数据样本在本机无对应目录，其既有可选分支跳过。

独立校验使用赤道 0°、高度 35786 km、峰值 42 dB、偏置 +2 dB、波束宽度 1.5° 的解析高斯。绝对档 41 dB 与相对输入档 43−2 dB 产生相同坐标，GXT 输出 −3 dB。用 WGS84 长半轴 6378.137 km、扁率 1/298.257223563 从输出经纬度独立反算空间位置，用 `atan2(hypot(y,z),42164.137−x)` 算离轴角，再以 `−40 log10(2) (θ/1.5°)²` 复核。坐标 7 位试例的最大绝对电平误差为 3.19×10⁻⁷ dB。偏轴 9° 的掠地试例没有虚构中心，回读 GXT 两端最大仰角绝对值为 5.67×10⁻⁶°。该组测试还验证多闭合区域、跨日界线、路径损耗对几何的影响、不同 Whittaker 密度、超限拒绝与显式容差简化。这些结果仅约束相应试例。

`node docs/research/coverage-batch-ui.cjs --bench` 通过。隐藏的独立 Electron 窗口加载真实 Vue 对话框、预载脚本、IPC、计算 Worker 和写盘服务。仅替换系统目录选择结果与 GRD 存储为临时目录和内存记录，未访问真实用户库。由界面触发 2 副天线共 5 束 ZIP 写入并重读 2 个 KML，关闭、切换英文深色、重新打开，指定单副天线拆出 3 个 GXT 并重读。两次 getState 前后相同。卫星右键入口由主页面负责，独立宿主从对话框起测。

## 性能样本

本机 AMD Ryzen 9 8945HX，Node 22.16.0，Electron 隐藏窗口开发模式。每组使用单副已加载高斯天线、五档、Whittaker 1、KML 六位、每副一份，计时含 Worker 启动、序列化、IPC 与写盘，排除选目录和试例生成。按平台解析模型原规则，1、10、100 束每束网格分别为 101²、81²、49²。以 15 ms 周期抽样 Electron Tab 进程工作集。心跳为渲染线程 10 ms 定时器，两者均非 CPU profiler 指标。

| 波束 | 总节点 | 耗时 ms | 输出字节 | 工作集初值 / 采样峰值 MiB | 最长心跳间隔 ms |
|---:|---:|---:|---:|---:|---:|
| 1 | 10,201 | 43 | 39,460 | 151.3 / 162.4 | 10.6 |
| 10 | 65,610 | 106 | 307,482 | 154.9 / 178.0 | 11.0 |
| 100 | 240,100 | 351 | 1,913,491 | 176.1 / 202.4 | 11.6 |

单次观测，进程工作集含其他组件和运行时，存在 GC 与计时波动。未验证数百副真实超大 GRD 及单副数千束场景。内存上界仍受单副源方向图及其输出组大小影响。

## 文件

- 新增 `src/components/GrdBatchExport.vue`、`src/viz/grd/batchExport.js`、`batchExport.worker.js`、`batchProcessor.js`、`batchContours.js`、`src/viz/gxt/batchImport.js`、`electron/services/coverageBatch.js`。
- 修改 `src/viz/{gxt,kml}/{parse,serialize}.js`、`src/components/FileManager.vue`、`src/components/BeamMapPanel.vue`、`src/viz/beammap/useBeamMapDisplay.js`、`electron/ipc/register.js`、`electron/preload.js`。页面接线、快照接口、依赖与测试清单由对应公共模块统一维护。
- 验证材料含 `packages/core/test/coverageBatch.test.mjs`、`docs/research/coverage-batch-ui.cjs`、`coverage-batch-fixture.mjs` 和本报告两张窗口截图。
