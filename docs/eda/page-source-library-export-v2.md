# 当前页来源见证的官方库导出探测 v2

日期：2026-12-14。属于 M4 跨工程模块复用先决工作，整体仍进行中。

## 问题与接口选择

既有 v1 探测在工程库 `lib_Device.get` 失败，不能因此推定 `sys_FileManager.getDeviceFileByDeviceUuid` 也不可用。v2 显式选择另一种来源：当前原理图页的器件、Source 记录和导出网表三者交叉核对，然后单独调用官方库导出接口。v1 保留原行为，不发生自动降级或失败重放。

入口仍为 `owned-library-export-launch.js`，运行前在同一无 profile PowerShell 加载 `scripts/project-env.ps1`。JSON 请求沿用 v1 的 page、libraryUuid、devices、maxBytes；改为 `schema_version: 2`，增加且只接受 `identitySource: "page-source"`。不接收调用方代码。查询作用域仍限当前工程身份或 `project`，原始器件来源库 UUID 单独保留。

## 来源见证

按工程树唯一页取得 schematicName/pageName，检查活动文档身份和 tab。请求的每一器件必须在该页出现，核对所有匹配实例：

- canvas 的 uniqueId、primitiveId、designator 必须非空且各自唯一；当前实现不支持重复位号的多单元页。
- 完整器件 UUID、原始 libraryUuid、名称必须与请求一致。
- Source 的实例、Device、Unique ID、Symbol、Footprint、位置、旋转、镜像、subPartName 与 canvas 一致。
- 网表的 Device、Designator、Unique ID 与实例一致；完整引脚数量、编号、名称和显式网络字符串与 Source 对应。
- 导出后再次采集以上记录，保留每个实例的三方见证；规范化后必须与导出前相同。主进程再次拒绝缺失、空、重复或矛盾的见证。

这只证明当前页实例提供了稳定的导出请求来源，不证明工程库模板与实例业务参数一致，也不证明归档内部完整性。真实电阻实例 Value=10k，而归档模板 Value=10kΩ；迁移时必须分别处理实例覆盖与库默认值。

## 真实实验与未解决问题

实验 35/36/37 均为专业版 4.1.128、完整 D 盘隔离副本、官方 typed 调用。35/36 请求两颗器件，导出分别为 8624/8627 字节；每次有三个电阻实例和一个电容实例的见证。37 请求单颗电阻，导出 4518 字节，保留三个实例见证。三个 renderer 结果均通过最终主进程校验器的事后检查，但完整宿主运行均因未处理的 `SQLITE_CANTOPEN` 异常退出 93；不能把 renderer 导出等同整次运行成功。

两器件 metadata 列出两个器件、两个符号和两个封装。对 35 的归档只读检查确认 ZIP 内有 `.elibu` 和 `device2.json`；仅查看这些条目不能证明全部引脚、焊盘和依赖完整。归档 35 的字节另存私有 `observed-unverified-library.elibz2`，名称明确其未验证状态。没有执行导入或迁移。

35/36/37 的源工程字节均未变、进程退出已确认。35/36 的宿主进度文件记录了 dispose 返回，但异常触发的报告快照缺少完整清理证据；不得事后补写成成功。37 同样保留失败。宿主异常记录现保留有界 stack/code，实际仍只有 SQLITE_CANTOPEN，没有更具体数据库路径；根因未知。源工程保持只读不代表 SDK 没有在隔离运行目录写缓存或临时数据。

私有证据位于 `.runtime/lceda-4128-library-export-{35,36,37}`，完整原件、运行文件和归档不随公共 Git 发布。仍只允许 `device-library-exported-unverified`、`archive_identity_verified=false`、`migration_ready=false`。CLI 三次退出均为 1，不能用于后续迁移。

## 验证与下一步

新增失败测试覆盖网表 Unique ID 错配、缺失/重复 canvas 身份、库/符号/封装/引脚错误、导出后漂移、删除见证和伪造见证。AI 审查发现的两处缺口已按实际反例修补；这不属于人工电气审核。

下一步定位库解析/导出流程的异步数据库异常，完成正常清理；解析归档实际器件/符号/封装依赖并与来源对账。单对象归档是官方 `addFromLibraryFile` 的输入先决条件，该接口声明多个可放置对象会拒绝；接口发现不代表真实导入成功。随后才可在独立目标工程验证导入放置、实例属性、完整引脚和保存关闭重开。真实电源、PCB、仿真和保锁增量改版仍按整体架构推进。

研究关系：本工作是 DocEDA/MuaLLM 结构化信息进入可编辑工程的宿主执行基础，不是论文识别算法、准确率或工业能力复现。
