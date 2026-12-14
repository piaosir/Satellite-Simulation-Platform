# 联合分析交换矩阵

|格式|方向与版本|时间、单位和参考系|范围、限制和验证入口|
|---|---|---|---|
|[Interval List](https://help.agi.com/stk/content/stk/importfiles-04.htm)|读写，写 stk.v.8.0 ASCII|UTCG 或 ScenarioEpoch + 秒，毫秒|无历元须显式指定。分轨输出及清单。官方 UTCG 例和 Python 复核|
|[CCSDS 902.2-B-1](https://ccsds.org/Pubs/902x2b1.pdf) §3.3、附录 C|读写限定 COMMS，CSSM 1.0.0|UTC 年积日 B 码，毫秒|读入地球遮挡、前向、返向。仅导出掠地高度 0 的完整地球遮挡事件对，TEST，标识须手工指定|
|[CCSDS 902.1-B-1 TC1](https://ccsds.org/Pubs/902x1b1c1.pdf) 附录 C|读 Simple Schedule，CSSM 1.0.0|UTC 年积日 B 码|计划包、活动、站点、天线、业务、频带、跟踪起止|
|CSV、XLSX|读写，UTF-8 / OOXML|ISO 8601 含时区，写 UTC。XLSX 日期单元格以 UTC 读写，时长秒，比例 0–1|表头映射、名单和窗口。导出多表，ExcelJS 与 openpyxl 独立检查|
|JSON|读写 joint-coverage v1|UTC Unix 毫秒、秒、km、°、dB|方案、引用、外部记录和计算快照。轨道和方向图须在接收端另备|
|PDF|写，jsPDF|UTC、秒|逐用户分页，复用平台内嵌中文字体|

上述格式无坐标系转换，轨道输入见星历矩阵。XML 使用 [SANA 发布的 CSSM XSD](https://sanaregistry.org/r/service_management_xml_schemas/) 和 [官方 CPIF 示例](https://github.com/cssAreaGH/CSSM-XML-InstanceExamples)。

## 输入、输出与复核口径

- `analysis.json` 和 `analysis.xlsx` 由测试中的 ISS 根数与 A、B、C 三个定点星计算得到。分析起点 2026-08-18 12:00 UTC，24 h。定点星按 100°E、140°W、20°W 建于赤道 35786 km，名称依次为 GEO-A、GEO-B、GEO-C。导入 JSON 会列出未映射 ID。快照以历史数据只读打开，接收端核对轨道、姿态、方向图后重算。
- 名单用 `targets.csv`、`targets.xlsx`。测试窗口用 `reference.int`、`relative.int`、`reference.csv`、`reference.xlsx` 和 `schedule.xml`。这些外部记录专用于验证跨日、时区与映射。无身份的 INT 必须手工选择用户与资源，资源可选联合。CSV、XLSX 表头支持自选列，导出工作簿中可直接选择“外部窗口”“候选弧段”“联合窗”等表。CSV 使用 UTF-8 BOM 和双引号转义，对公式前缀和易被 Excel 改写的编号另加单引号。XLSX 标识写作文本，导入时拒绝公式、对象和不安全的大整数单元格。外部文件上限 64 MiB，XLSX 解压声明上限 256 MiB。
- 机器交换时刻四舍五入到毫秒，外部原始时间串及行号随记录保存。JSON 快照保留引擎浮点毫秒。XLSX 和 CSV 的秒数直接由引擎区间求差，受时间列格式化影响，端点显示值相减与时长可能相差约 1 ms。报告极值对应扣时前原始弧段。已知覆盖率单独使用该阶数已知时长为分母。外部覆盖率使用分析段内外部区间并集为分母，预测未知与仅外部单独记录。
- STK 输出为 ASCII、CRLF、每轨一个文件。空轨仅在 manifest.json 中列出 count=0。导出窗口小于毫秒且舍入后退化时明确报错。输入只接受 Gregorian UTCG 或相对秒，保留可选数据串供手工映射。实测 [官方相对秒例](https://help.agi.com/stk/content/stk/example_intervalList1.htm) 中的负起点、三级版本号和官方 UTCG 数据串例。未安装 STK，未在 STK 执行文件加载。
- CSSM 使用 urn:ccsds:schema:cssm:1.0.0，输入 XML 上限 8 MiB、深度 32、元素数 120000。Saxes 流式解析，不允许 DTD 与自定义实体声明，不访问文档给出的网络位置。运行时执行所选字段与结构检查，完整 XSD 校验在独立验证脚本中进行。仅支持 apertureReference 标识路径和 UTC 时间，不支持其他天体、额外事件、几何参数扩展或闰秒。独立 XML 事件先按 user、siteRef、apertureRef、事件种类、关联标识组分桶，再按时间配对，冲突与孤立事件报错。未处理的其他事件单独计数。计划服务起止采用 beginningOfTrack 与 endOfTrack。无业务标识时不生成通信或计划。
- `occultation.xml` 由 A 对 ISS 的完整地球遮挡事件生成，排除分析边界、星历边界与预算截断，且仅允许掠地高度 0。导出为单一用户、单一资源，组织、用户、站点标识由操作者给定，状态 TEST。样例标识只供测试，未核验 SANA 注册资格或任务方业务约定。比较地球遮挡时使用对应路径纯遮挡区间与几何未知段，避免混入天线失指。
- `summary.pdf` 采用相同 ISS 根数作为源，对六个不同经度的定点星计算 3 h，用于分页检查。平台需提供可用的 Windows 中文 TTF 资源，当前实测 SimHei。缺字库时明确报错。

## 可复跑检查

在项目根目录执行。带 --examples 会重新生成此目录的导出样例。verify.py 从标准发布站获取 XSD、CCSDS 示例和 PDF，依赖 Python requests、lxml、PyMuPDF、openpyxl。Electron 检查沿用主项目测试入口，系统保存位置指向临时目录。

```powershell
node packages/core/test/jointExchange.test.mjs --examples --stress
python docs/joint/exchange/verify.py
npm run build
$env:JOINT_EXCHANGE_TEST='1'
node docs/joint/electron.cjs
Remove-Item Env:JOINT_EXCHANGE_TEST
```

2026-12-14 验证记录如下。

1. SANA 两套 XSD 及其依赖均成功取得。lxml 独立校验通过 `occultation.xml`、`schedule.xml` 和官方 CPIF 示例。实际解析官方 CPIF 得到一条前向、一条返向，排除火星遮挡等 19 个非支持事件。902.1 C.3.2 首包实读得到 GAIA 的起始时刻 2016-05-13 03:32:52 UTC。该标准 PDF 示例使用 XS-DS，SANA XSD 枚举不包含此值。导入保留原值，独立验证仅在内存副本改作 X-DS 后通过。
2. Python 分别解析两种 STK 文本，跨日时长均为 73.155 s。openpyxl 验证日期、时长、比例及无公式。PyMuPDF 检查两页中文正文，人工查看首屏页面渲染，中文清晰，时间轴和分页未越界。
3. Windows、Node 22.16，501 个不同经度的赤道定点星、3 个中继，扫描 100 s，21768 次采样，501 个用户统计、1503 个中继统计，未算和异常均为 0。含计算和 JSON、CSV、XLSX 导出回读耗时 1494 ms，进程峰值 RSS 335056 KiB，含前置样例生成成本。
4. Electron 1366×768 实机从轨道导入到三中继联合覆盖，再经对话框导出 4 个 INT 及清单、16 张 CSV、PDF、CPIF。实机输出经 Python csv、PyMuPDF、SANA XSD 核查。逐项导入 INT、CSV、XLSX、902.1 对照，每条 73.155 s，另验证 CSV 与 XLSX 名单加载。截图见 [CPIF 导出](screens/exchange-cpif.png) 和 [计划映射](screens/exchange-schedule.png)。未运行第三方任务规划系统。

5. 扩展 Electron 检查经对话框写入 XLSX 与 JSON，openpyxl 复核 16 张表与联合覆盖率 1。导入地球遮挡 XML 分类正确，回读 JSON 历史快照保留联合覆盖率 1、双星覆盖率 0.7106599595811632，普通导出禁用。页面运行期无控制台错误。一次运行完成并退出后，Chromium 输出 GPU state invalid after WaitForGetOffsetInRange，未影响导出或回读。
