# 联合分析星历兼容矩阵

## 样例与验收

[样例库](orbits/) 中的每个文件均有 [同名反例](orbits/invalid/)。`node packages/core/test/jointOrbits.test.mjs` 以无扩展名的字节流逐一调用 Electron 的星历服务，预览并提交到隔离临时库，取出平均根数或点序列表，交给渲染端的位置接口，再各做一次源星和用户星扫描。12 种正例均通过，12 种反例均带诊断拒收。可写的 10 种格式做了序列化、重读、取位比对。

| 格式与版本 | 读 | 写 | 时间系统与单位 | 参考系与轨道量 | 正例、验证及限制 |
|---|---|---|---|---|---|
| TLE 双行 | 是 | 是 | UTC，两位年及年内日，8 位小数 | TEME，rev/day、度、隐含小数点偏心率 | [ISS](orbits/ISS-tle.tle)；校验位错误告警，非法历元或两行编号不一致拒收 |
| 3LE | 是 | 是 | 同 TLE | 同 TLE | [ISS](orbits/ISS-3le.3le)；含名称行，缺第二行拒收 |
| OMM GP CSV | 是 | 是 | UTC，ISO 秒 | 地球，TEME，SGP4，rev/day、度 | [ISS](orbits/ISS-omm-csv.csv)；必需列缺值报错 |
| OMM GP JSON | 是 | 是 | UTC，ISO 秒 | 同 GP CSV | [ISS](orbits/ISS-omm-json.json)；显式 TDB 拒收 |
| OMM KVN 2.0/3.0 | 是 | 是 | UTC，含年积日写法 | 同 GP CSV | [ISS 2.0](orbits/ISS-omm-kvn.kvn)；不支持的理论、参考系、单位拒收 |
| OMM XML 2.0/3.0 | 是 | 是 | 同 KVN | 同 GP CSV | [ISS 2.0](orbits/ISS-omm-xml.xml)；SANA 2.0.0 XSD 验证通过，弧度输入拒收 |
| OEM KVN 1.0/2.0/3.0 状态矢量 | 是 | 3.0 | UTC、TAI、TT、GPS、TDB，ISO 秒 | 地球，km 与 km/s，帧见下文 | [ISS 3.0](orbits/ISS-ccsds-oem-kvn.oem)；跨日两段间 120 s 均为未知，缺失或未知时标拒收 |
| OEM XML 1.0/2.0/3.0 状态矢量 | 是 | 3.0 | 同 OEM KVN | 同 OEM KVN，另识别明示 m 与 m/s 并归一 | [ISS 3.0](orbits/ISS-ccsds-oem-xml.xml)；SANA 3.0.0 XSD 验证通过，缺失 EPOCH、未知单位或损坏 XML 拒收 |
| STK .e 4.x–13.x 关键字子集 | 是 | 12.0 | UTC，EpSec、UTCG、ISO-YMD、JDate、YYDDD | Earth，m、km、ft 对应的 STK 关键字，速度每秒 | [ISS 12.0](orbits/ISS-stk-e.e)；米与千米取位一致，EpSec 缺 ScenarioEpoch 拒收 |
| SP3-c | 是 | 否 | GPS、UTC、TAI、GLO、GAL、QZS、BDT、IRN | 地固，位置 km、速度 dm/s | [GPS 双星](orbits/GPS-c.sp3)；PRN 独立，未知帧拒收 |
| SP3-d | 是 | 否 | 同 SP3-c | 同 SP3-c | [GPS 双星](orbits/GPS-d.sp3)；G16 缺测不影响 G22，未知时标拒收 |
| 中国卫通 .eph 实物版式 | 是 | 是 | UTC，另识别北京时、GPS、BDT、TAI、TT，UT1 近似时告警 | 标准输出地固，m、m/s，输入沿用原有单位及动力学校验 | [ISS 地固 GBK](orbits/ISS-cs-eph.eph)；编码经 textCodec 识别，原有机动及重复时刻处理保留，未知明示时标拒收 |

矩阵中版本为解析器接受的版本范围。具体验证件以链接中的文件头为准。STK 单位关键字支持 Meters、Kilometers、Feet，缺省为米。GP CSV/JSON 是 CelesTrak、Space-Track 的平铺格式，省略固定元数据时按 Earth、TEME、UTC、SGP4 处理；显式给出时逐项核对。OMM 要求 NORAD_CAT_ID 和可传播的平均根数，未接入 SGP4-XP。TLE 号段按标准五列及 Alpha-5 处理，大号写出失败时保留 OMM。

## 可复核数据来源

- ISS 取自仓库 `modelAttPointing.test.mjs`。卡片只修正第一行校验和。六种平均根数格式的比较时刻为 2026-08-18 23:55:00 UTC。四种点序列由该 TLE 的 SGP4 逐分钟生成，跨至次日 00:05。OEM 在 23:59 与次日 00:01 之间保留段缝，STK 演示 SegmentBoundaryTimes，卫通采用既有缺口误差估计和机动拆分规则。测试在采样点与直接 TLE 传播位置对拍，平均根数容差为 8 m，点序列为 1 m。
- SP3 两件专用于验证格式。取仓库 `resources/omm/csv_gps.csv.gz` 中 2026-11-26 的 GPS PRN 22 和 16 平均根数，以 00:00:00 GPS 为起点，每 900 s 做 SGP4 推演并转入地固系。将 PRN 16 在 00:45:00 GPS 的位置写成三零缺测哨兵，钟差列均为标准无数据标记。不得将这些文件用于精密定轨。测试验证首时刻为 2026-11-25 23:59:42 UTC，G16 的缺口两端独立建段，缺测时只有 G22 可取位。
- XML 以限制嵌套层数和输入长度的 SAX 解析，拒绝 DTD、实体声明，不访问文件内提供的网络地址。为兼容历史样本，读取时用局部元素名。运行时做结构及物理字段校验，未嵌入完整 XSD。2026-12-14 使用 Python lxml / libxml2 2.11.9 离线解析两个正例，分别对照 SANA 官方无命名空间 [2.0.0 主模式](https://sanaregistry.org/r/ndmxml_unqualified/ndmxml-2.0.0-master-2.0.xsd) 和 [3.0.0 主模式](https://sanaregistry.org/r/ndmxml_unqualified/ndmxml-3.0.0-master-3.0.xsd) 及其所有依赖，共 12 和 13 份 XSD，通过两项验证。独立复跑命令为 `python docs/joint/orbits/verify/verify_xsd.py`，需要 lxml 和访问 SANA 下载模式的网络。未在 STK、Orekit 或卫通业务系统中导入这些文件。

## 精度与模型边界

1. 平均根数保留源字段，TLE 分辨率为 0.00000001 d。OMM 自由小数位数随文件，GP 样例为 6 位秒。SGP4 的 OMM 入口使用 Date，历元会截去不足 1 ms 的尾数。点序列保存原时标及小数位，内部以 UTC Float64 毫秒和 km、km/s 入表，2026 年附近的时间数值间距约 0.000244 ms。卫通读数按既有规则取整到毫秒。数值存储分辨率不代表轨道物理误差。
2. STK 和 OEM 复用现有帧转换。J2000、EME2000、ICRF、GCRF 按对应格式映射至 J2000，MOD、TOD、TEME 各自处理；Fixed、ITRF 系列和相应地固帧转换成 TEME 后插值。历元固定轴需有帧历元。SP3 限已识别的地固实现，例如 IGS20、IGb14、ITRF。SP3 的 GAL/QZS/IRN 采用 GPS 时间原点，GLO 采用 UTC。TDB 近似 TT，忽略极移和 ΔUT1，转换误差边界详见[项目口径说明](../星历导入与轨道向导说明.md)。
3. OEM 读写采用状态矢量子集，不处理协方差、加速度动力学或并行重叠段的业务优先级。插值基于采样段，使用 Lagrange 或相邻两点三次 Hermite。独立表在范围外和段缝中返回空值，叠加表按导入优先级搜索，均无数据时才回落本体。联合分析显式使用 0 ms 端点容差。格式识别、读取、取位、传播和时间窗分类均在测试中覆盖。

核对依据包括 [CCSDS 502.0-B-3](https://ccsds.org/Pubs/502x0b3e1.pdf)、[CelesTrak GP](https://celestrak.org/NORAD/documentation/gp-data-formats.php)、[STK Ephemeris](https://help.agi.com/stk/Content/stk/importfiles-02.htm) 与 [IGS SP3-d](https://files.igs.org/pub/data/format/sp3d.pdf)。
