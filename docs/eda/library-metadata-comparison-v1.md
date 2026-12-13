# 重映射器件关联元数据比较

日期：2026-12-14。M4 中间取证组件；不是保存授权。

`compareLibraryMetadata(source,target,mapping)` 接收官方 `extractLibInfo` 两端观测和显式三个映射。器件、符号、封装必须各一个；每类映射唯一，源与目标 UUID 各不碰撞，模板 Symbol/Footprint 与依赖对象一致。SymbolName/FootprintName 描述符经严格 JSON 解析，要求完整 name/uuid/source，不接受重复键。

比较投影只将器件、符号、封装对象 UUID、两个属性 UUID 及两个描述符内 UUID 映射回来源身份。其余提取元数据完整比较：MPN、制造商、数值、3D 引用、文字说明、图片、标签和新字段均不忽略。额外符号、封装、panelLibs 或 simModels 不支持。每端元数据上限256KiB。输入与原始描述符保持不变，规范投影不写回任何库或工程。

`library-metadata-matched` 只证明提取元数据的这项比较通过；`content_equivalence_verified=false` 和 `engineering_verified=false`。调用方仍须核查归档字节、实际符号/封装内容、依赖闭合、物理引脚到焊盘映射和保存回读。

导入流程新增两个只读诊断：`page_source_observation` 保存官方当前页源码（最多2Mi字符）；`target_archive_observation` 保存官方按目标器件导出的 ELIBZ2（最多512KiB）和提取信息。状态严格区分 unsupported、undefined、value、error。诊断不会取消当前重映射拒绝，也不会触发保存。

真实52页源码只含页及实例，不能当完整器件库。53取得4458字节目标归档，元数据与归档内符号/封装记录对照匹配；随后宿主因 `/api/categories` 的 `SQLITE_CANTOPEN` 退出93。因此产物可供失败分析，不能称迁移成功或正常执行。原始项目未变，未执行保存，原件保留私有D盘实验目录。下一步解决支持的初始化/导出条件，再整合完整导入核验。
