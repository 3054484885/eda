# EPRJ3 文件夹工程绑定观察 v1

日期：2026-12-12。本入口将清单与实际原理图、PCB、面板源文件绑定，为模块理解提供工程范围；不启动专业版宿主、不生成设计、不认证工程正确性。

## 输入和关联

实现位于 `adapters/jlceda/src/source-project.ts`，复用上一轮 `observeSource` 的保守源记录读取器。只支持清单 `format=folder`，从 `profile` 读取 boards、schematics、sheets、pcbs、panels；不能把顶层空 boards 数组当成没有板。原清单完整保留为数据，不执行其中内容。

映射规则：

| 清单对象 | 预期文件 | 必须匹配 |
| --- | --- | --- |
| schematics | `sch/<name>/<name>.ecfg` | SCH UUID、唯一 META 的 board |
| sheets | `sch/<schematic.name>/<title>.esch2` | SCH_PAGE UUID、清单父原理图及其 board 存在 |
| pcbs | `pcb/<title>.epcb2` | PCB UUID、清单 board 存在 |
| panels | `panel/<title>.epan2` | PANEL UUID |

每个文件必须恰有一个相应主文档段，不能用同文件内嵌 SYMBOL/FOOTPRINT 代替。项目主对象 UUID 不得重复，清单映射路径不得大小写冲突；不根据位号或文件名猜 UUID。嵌入库保持源文件作用域，不在不同文件间自动合并。

缺文件、错误类型/UUID、未知 board/原理图引用、同一路径多映射、根目录第二个 EPRJ3、未映射设计文件均拒绝。非空 blockSymbols、simSchematics、simulations、嵌套 PCB parent_uuid 暂不支持，显式拒绝。已知源文件扩展或 sch/pcb/panel 下额外文件不能被当作无关资料跳过；根目录说明文件等保留完整清单。其他未知格式仍需扩展适配，不能据此宣称任意工程覆盖。

## 文件边界

清单名称字段仅作单级路径段，拒绝路径分隔符、盘符/ADS、`..`、控制字符、Windows设备别名和尾部点/空格。项目文件名称也检查该边界。

CLI 使用真实 D 盘项目根目录，遍历文件树，拒绝符号链接/junction及逃出根目录的解析路径；最多 1024 项、512 文件、每文件 16 MiB、合计 128 MiB。文件以已开句柄有界读取，比较前后 stat。绑定后第二次读取完整目录，要求路径集合及每个文件字节一致。此为前后观察一致性，不能防止 A→B→A 瞬时变动，也不是原子快照、OS 沙箱或作者认证。

报告输出独占创建，禁止位于项目根目录内，避免自身污染目录清单。报告可能很大并含私人信息，默认仅本地保存。既有 `snapshot-project` 继续承担完整工程不可变归档；本入口没有新增权威库或索引行为，不把观察直接发布成设计事实。

## 使用

从当前 Git 检出在无 profile PowerShell 执行：

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
node adapters/jlceda/build/source-project-cli.js --manifest "D:/your-project/name.eprj3" --output "D:/your-reports/new-project-observation.json"
```

输出父目录须预先存在。当前目录、TEMP/TMP、输入和输出解析路径要求 D 盘。报告 `observed-supported-folder` 只说明上述支持子集的文件绑定和字节观察成功；宿主、电气验证始终 not-run，connectivity 始终 not-inferred。

## 真实观察及剩余验收

历史 SHTC3 本地夹具共 6 文件、346307 字节，4 个主文档绑定成功；包含图页、原理图配置、PCB、面板和辅助说明，全部文件哈希另行重查一致。结果保存在当前检出 `.runtime/source-project-20261212/project-final.json` 和 `summary.json`，不公开工程字节/身份。该案例不是待选的四层电源项目。

本轮合成与实际 CLI 测试覆盖身份错配、缺文件、未知父引用、路径歧义、额外设计文件、未支持种类、重复 JSON 键、输出保护等。尚未验证跨文件实例一一对应、符号引脚与焊盘映射、PCB 覆盖后的几何、宿主网表和保存重开。

架构落点为 M2 原工程理解，后续连接 S05 模块复用及 M4 工程生成。这是输入一致性的工程措施，不是论文证明的识别效果。DocEDA 的拓扑识别、模型准确率及真实工程验收仍需按研究验证矩阵执行。
