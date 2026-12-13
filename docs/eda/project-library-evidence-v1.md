# 通过官方整工程导出核对导入器件

日期：2026-12-14。M4 取证路径，不是保存授权或完整库迁移验收。

固定版本 UI 的器件 ELIBZ2 导出调用 `Vrt → $fi → eIt → Hrt`，其中分类仿真附加查询进入 `/api/categories`。目录工程上该请求出现 `SQLITE_CANTOPEN`。静态控制器将工程映射 path 交给 SQLite 类别服务，未观察目录工程专门分支。该归因有静态与53日志支持，但未改变厂商行为或证明覆盖全部版本。

诊断现在优先调用公开 `sys_FileManager.getProjectFileByProjectUuid(projectUuid,'import-evidence',undefined,'epro2')`，随后 `extractProjectInfo`。这仍是官方工程导出，不是私有导出内核调用。文件需为 EPRO2 且1..512KiB，实际 arrayBuffer 长度必须相等。若接口存在但调用失败，保留 error，不自动转到器件导出；接口不存在时保留既有器件导出诊断。结果依旧是 `target_archive_observation`，新增 `archive_kind` 区分 epro2/elibz2，project_info 与 library_info 不混用。源/目标数据和模型输出不作为命令执行。

EPRO2 原字节经现有 Python `epro2_source.inspect_bytes` 严格ZIP读取后，交给TS内容核验。`compareProjectDevice` 使用现有 `observeSource`，拒绝重复文档、重复图元和协作历史。显式映射必须选中一个DEVICE，且仅有一个live META；属性、标题、标签、图片、source必须完整，未知META字段拒绝。模板属性及引用描述符调用既有严格元数据比较器；标题、revision、标签、图片和source分别核对。原厂归档中的创建者、创建时间等审计字段未在目标META表达，不称全部元数据等价。

真实54取得5248字节EPRO2和27548字节EPRU：含DEVICE、SYMBOL、FOOTPRINT、BOARD、SCH、SCH_PAGE。来源device2.json的器件属性、标题、revision、标签、图片和source一致；符号、封装记录分别匹配。未观察53的SQLite异常；进程仍因既有重映射拒绝退出95，未调用save，源工程未变。输出保留私有D盘目录，不公开工程包、库原文或模型数据。

返回 `project-device-matched` 仅为所声明比较范围通过，`engineering_verified=false`、`content_equivalence_verified=false`。尚需把来源归档哈希、选定三组UUID、目标工程/实例、完整pin-net及原工程基线绑定，接入即时/重开核验，然后验证实际保存、独立进程读盘及DRC。3D二进制与完整依赖闭合继续单列，不能由属性字符串相同推断。
