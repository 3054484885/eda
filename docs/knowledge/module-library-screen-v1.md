# 显式模块与原生页库声明的缺口筛查

2026-12-10，EDA-R92，整体 `in_progress`。本入口让已有 ENET v2 模块候选消费 R91 归档的嘉立创专业版原生页库声明。输入是显式选择的子图和逐器件对应计划，输出是只读诊断；它不自动发现功能模块，也不授权绘图、PCB 或制造。

计划合同为 [module-library-screen-plan-v1.schema.json](../../knowledge/schemas/module-library-screen-plan-v1.schema.json)，实现为 [module_library_screen.py](../../scripts/module_library_screen.py)。同一只读校验作用域内验证两路完整依赖，重建 ENET 模块和原生整页。默认拒绝过期记录及评测祖先；`--historical` 仅放宽活动状态，不能绕过完整性与评测隔离。

每项绑定必须一一覆盖全部选中器件，不能只对成功器件输出。逐项比较 ENET ID 与原生 Unique ID、位号、符号 UUID、完整引脚编号集合及名称；保留前导零、未知与冲突。编号重复或缺失、名称未知、身份不符、库声明缺口均使该器件 `withheld`。没有这些声明差异时只得到 `exact-key-number-candidate`，仍为 `candidate-unverified/not-authorized`。原生符号引脚到封装焊盘的编号关系也仅是库页声明候选；即使编号相同，物理对应仍固定为 `not-proven`。精确字符串相等不证明两份导出同步，更不证明电气正确。

结果保留完整 ENET 子图、所有外部网络同伴及其来源定位、每项原生库绑定和引脚原始字段。两路来源分别保留许可，原生来源 descriptor 包括记录 ID、哈希、URI、状态和派生关系。未知许可仍是 unknown，不合并或升级。输出不写权威 objects/records，也不进入检索语料；完整结果含来源内容，应放在 D 盘私有运行目录。

在无 profile PowerShell、D 盘检出目录运行，先加载项目环境并使用已构建的 TS 原生消费者：

```powershell
. ./scripts/project-env.ps1
./.venv/Scripts/python.exe scripts/module_library_screen.py --root D:/your-store --plan D:/your-plan.json --output D:/your-private-runtime/screen.json
```

计划包含 `schema_version: 1`、`kind: jlceda-module-library-screen-plan`、`candidate_record_id`、`library_record_id` 和 `components` 数组。数组每项显式提供 `enet_component_id/native_component_id`，不能用位号自动猜测。父目录须存在，已有输出拒绝覆盖；完整校验失败前不创建输出。计划上限 256 KiB、512 项、ID 512 UTF-16 单元，结果上限 64 MiB；这些不是操作系统资源隔离。

已见 OpenBattery 开发输入的 U10 实验得到 1 个编号/名称/身份精确候选，保留 3 条边界网络及 51 个外部器件。仅选中 U10，未选外围电容等，不能称为完整电源模块。主基座记录保持 566 条；与 R91 已有全新恢复副本的完整结果相等。本轮没有重新执行一次真实全库恢复；合成专项包含新备份/恢复验证。两路记录许可均为 unknown。结果是同实现一致性证据，不是独立语义评审、可复用资格或准确率。

专项覆盖名称相等/冲突/未知、身份及编号差异、不完整绑定、评测依赖、历史访问、恢复、独占输出及重复 JSON 键拒绝。实际全量结果见本轮阶段反馈。DocEDA 与 Hardware Descriptions 仅启发表达分层和来源关联；本轮没有复现论文抽取方法，也没有 MuaLLM、BEIR 或 Lost in the Middle 效果实验。

下一步需要完整功能模块的边界与适用工况证据、外围器件约束、官方宿主回读及电气核验。正常宿主全 D 运行、正式四层电源、选型、仿真、制造文件与保锁增量改版仍未验收，M0–M6 不变。
