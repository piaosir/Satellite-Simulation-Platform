# 对星覆盖分析一期

入口为「星座 3D → 对星覆盖分析 → 联合分析」。原有天线树、壳层和独立性能表在「空间覆盖」中。联合分析使用源端判据，输出候选机会。地球遮挡、方向图候选窗、外部计划分别保存。没有终端机构跟踪、射频链路余量或排程推断。

## 最小复现

1. 通过「导入星历」预览并提交 [ISS 3LE](orbits/ISS-3le.3le)。使用本例时，同一 NORAD 编号只保留一个导入版本。导入组优先于在线目录，冲突会列出。
2. 在空间覆盖的卫星树添加三个固定星 GEO-A、GEO-B、GEO-C。经度分别为 100°、−140°、−20°，纬度 0°，高度 35786 km。几何视线无需创建天线。
3. 切换联合分析，判据选「几何视线」，选三个中继及用户 ISS（25544）。时间从 2026-08-18 12:00 UTC 到次日同一时刻，北京时间为两天的 20:00。掠地高度、最短弧段及首尾扣时均为 0，探查间隔 10 s、边界容差 1 ms。
4. 计算后检查联合与重叠统计。三颗中继全时段覆盖。去掉 C 后重算，在中断表按时长升序，定位最短中断，放大时间轴并同步主时钟。单独选 A 再算可复核单星结果。
5. 在 A+B 的结果中导入 [参考区间](exchange/reference.int)，映射到 ISS、联合、TT&C，查看对照。导出全部并回读 [工作簿](screens/联合分析.xlsx) 与 [历史 JSON](screens/联合分析.json)。原始区间表中的物理量对应扣时前弧段。切换「筛选结果」可单独导出筛选集。
6. [scene.json](scene.json) 是应用原生地图设置中的最小场景片段，供下方隔离验证脚本回放。界面「方案 JSON」读取的是 [带三中继计算快照的交换文件](exchange/analysis.json)。跨机使用仍须准备星历和天线，历史快照只读，重新计算后才能导出当前结果。

## 复核资料

| 内容 | 数据和验证 |
|---|---|
| T01–T04、T07、T09、T10 | [扫描、边界、统计及独立 1 s 对拍](engine.md) |
| T05、T06、T11 | [生产扫描调用与真实目录压力测试](../../packages/core/test/jointRun.test.mjs)、[应用操作](steps.cjs) |
| T08 | [时间轴、表格、导出与局部放大](view.md) |
| T12 星历 | [版本、时标、坐标、单位和转换精度](orbits.md)、[正反样例](orbits/) |
| T12 窗口、计划和报告 | [格式矩阵、标准链接和独立验证](exchange/README.md)、[交换件](exchange/)、[PDF](exchange/summary.pdf) |

计算快照按用户分别输出指标。同一中继下各资源先独立扣时和过滤，再合并计数。界面“已算”按完成的用户数统计，时段经过模式另记排除数。未完成用户的已算部分保留，后续时段及未开始的路径记未知。取消后重新计算会重新捕获输入。星历表不外推。只要有一条已知路径可见就能确认联合覆盖，所有相关路径已知不可见才能确认中断。比例的已知时长分母按覆盖阶数独立确定。

## 复跑命令

从仓库根目录执行。独立 XML 校验脚本需联网取官方 XSD 和示例，Python 依赖见交换矩阵。

```powershell
node scripts/run-tests.mjs --check
npm test -- joint satcovScan satPerfTargets shellProj shellCovGates visTimeCoverage modelAttPointing gaussCoverage ephemFormats visAccessXlsx
npm test
npm run build
node packages/core/test/jointView.test.mjs --ui
node docs/joint/electron.cjs
$env:JOINT_EXCHANGE_TEST='1'
try { node docs/joint/electron.cjs } finally { Remove-Item Env:JOINT_EXCHANGE_TEST }
python docs/joint/orbits/verify/verify_xsd.py
python docs/joint/exchange/verify.py
```

Electron 验证启动工程主进程、预加载脚本和 Vite 渲染入口，使用独立临时用户数据及正式应用的开发验证钩子。需要本机可正常启动平台。窗口移到屏外，调用系统保存对话框时将保存路径重定向到验证目录，运行会更新截图和样例。未执行安装包或发布脚本。

## 2026-12-14 验证记录

- Windows，Node 22.16.0。测试清单 337 个文件，专项 14/14 通过。生产构建成功。全量 `npm test` 用时 417.6 s，336/337 通过。仅 `sunOutageModes.test.mjs:119` 失败，实测峰值时刻差 762 s，原上限 300 s。在隔离目录解出未修改的 `c9dc7d8`，同样得到 762 s。该断言基于中星 6C 的 9 月 16 日历元，安装目录已更新到 11 月 26 日。仅在隔离副本取 `4912e32` 的原始 `resources/omm/csv_geo.csv.gz` 后重跑日凌测试，5 个共同事件日，最大差 204 s，扣除漂移后残差 24 s。工作区的日凌算法、断言与轨道数据未改动。
- T11 取随包 `csv_active.csv.gz` 的 510 条实际 SGP4 记录，以第一颗历元起算 600 s，三颗中继，先取消再重算。独立进程一次实测 166 ms、95720 次路径采样、峰值 RSS 210712 KiB。510 个目标全部完成，1530 条路径，异常、缺失、冲突、重复、未算均为 0。另测单用户计算中途取消，保留前缀并验证未执行的两条路径没有形成假中断。501 目标导出回读的单独测量见交换矩阵。
- Electron 实际导入 3LE，三中继扫描 24 h，联合 100%，双星及以上 71.065996%。两中继时最短中断约 266.229 s。加载 UTCG 参考窗口，按资源映射，16 张工作表与 JSON 互核。切回空间覆盖创建两副解析天线、同时开两张独立表，按 3 dB 相对峰值扫描，得到 2 段与 1 段。切换主题和调整显示高度保留结果，改掠地高度、清空资源或在扫描中修改门限后旧任务无法回写。重新加载窗口恢复资源、门限、用户与弧段视图，重新计算后出数。
- 真实 STK、Orekit、卫通测控软件和第三方排程系统均未做端到端互操作。独立验证覆盖标准样例、XSD、区间语法及文件数据类型。902.1 附录例的 XS-DS 枚举差异、一次退出时的 GPU 日志见交换矩阵。

## 截图

[1366×768 三维联合分析](screens/joint-1366.png) · [最短中断](screens/short-gap.png) · [1920×1080 二维深色](screens/flat-1920.png) · [外部对照](screens/comparison.png) · [收起侧栏](screens/collapsed.png) · [原空间覆盖](screens/spatial.png) · [独立表一](screens/perf-0.png) · [独立表二](screens/perf-1.png) · [双天线弧段](screens/beam-arcs.png) · [恢复并重算](screens/restored.png)
