# 原厂 SPICE 模型与数据手册证据关联 v1

本模块使用现有不可变 JSON 记录与原始对象，不另建权威库。输入合同是 [plan JSON Schema](../../knowledge/schemas/spice-model-evidence-plan-v1.schema.json)，模型结构合同是 [词法库存](spice-model-inventory-v1.md)。关联包由原始模型、输入 plan、字段 v2/v3 及全部支持源确定性重建。它不执行模型，也不修改 EDA 工程。

## 为什么把模型与器件分开

模型子电路的端口顺序、物理引脚编号、封装焊盘、MPN、硅版本和手册修订是不同身份。模型头里的器件家族不能证明适用于完整订购料号。词法未引用的端口保持待核对，不能变成 NC。数值输出存在也不能消除这些问题。

plan 明确 device 的 manufacturer、mpn、package、document_revision；选择一个精确区分大小写的 subcircuit；每个模型端口恰好出现一次，字段引用是 field_record_id 与 field_index。datasheet_field 为 null 表示不知道对应关系。显式绑定同一物理脚的多个端口会产生诊断；顺序按模型声明输出，不依赖 plan 的数组顺序。

model_claims 保存 part、revision、simulator、analysis、datasheet_revision 的源行、短引与声明值。只核对字面出现，不判断否定、适用性或真实性；例如否定句中的型号仍可能满足字面检查。lexical_body_reference 也只是词法命中，参数或实例标识中出现端口词不证明电气节点被建模。消费者必须保留这些限制。

## 关联包和状态

输出包含 plan_sha256、model_record_id、device、selected_subcircuit、inventory、model_claims、ports、operating_fields、issues、dependencies、summary 和 limits。字段保留 source/page/block/quote、原图引用、完整工况、推荐/典型/绝对极限分类、未知状态和原语义诊断。所有支持 structure/source/preview 及其父链均进入依赖，不能只检查主来源。

summary.association 可以是 rejected、requires-review、traceable-candidate。最后一种仅表示这份关联声明没有已实现的结构诊断，仍然是候选。以下状态始终分开：mapping_verification=not-run、condition_compatibility=not-evaluated、simulator_compatibility=unknown、execution=not-run、engineering=unverified。不得把关联包当作可执行许可或自动连线依据。

## 使用

先在同一无 profile PowerShell 加载 scripts/project-env.ps1，再运行：

```powershell
python scripts/spice_model_evidence.py --root D:/my-store build --plan D:/inputs/model-plan.json
python scripts/spice_model_evidence.py --root D:/my-store import --plan D:/inputs/model-plan.json
python scripts/spice_model_evidence.py --root D:/my-store resolve --record <packet_record_id>
```

模型以 pipeline-run 非检索证据导入；字段按既有 import-assertions 导入。导入关联生成 plan→model、packet→plan 两条不可变记录，复合许可指回各项依赖，status 为 unverified。存在中途 I/O 失败时可能留下有效 plan 父记录，不能据此声称 packet 完成；没有跨多记录事务。重新导入相同 plan 可复用既有内容。

导入后重建索引并运行 doctor。模型、plan 和 packet 不进入资料检索文本。评测记录及其后代不能作为模型或字段来源。默认拒绝任何被替代的依赖；resolve --historical 显式读取历史，返回 active=false。旧对象不改写。

resolve 从不可变 plan 和所有原件重建整个 JSON 后比较，不能用伪造 packet 自我认证。inventory 绑定解析器与 Schema 的实际哈希：未来实现升级后旧包可能无法在新工具下重建。应保留相应版本工具重放，或导入新的 plan/packet 修订；不承诺任意未来解析器可直接解析旧包，也不静默升级历史结论。

本轮 backup.zip 包含权威对象与记录，验收目录旁的实现快照不自动进入该备份。长期复现须同时保存验收目录中的快照或匹配的 Git 工具版本，不能只凭一份数据备份承诺跨版本重建。

单份模型最多 2 MiB，plan 最多 1 MiB，单份字段集最多 16 MiB，字段集累计读取最多 32 MiB，重建字段单元累计编码最多 16 MiB，最终 packet 最多 16 MiB。该限制不是全库扫描、Python 解码、嵌套支持验证或峰值内存的硬配额，未做海量库压力验收。

## 本轮真实资料验证及边界

[验收脚本](../../scripts/verify_spice_model_evidence.py) 只接受冻结哈希的本地 TI PDF 与模型，不下载或运行模型。它以明确开发者标注生成六个字段，保留精确 LM317DCYR / DCY 封装、当前手册 SLVS044Z 与模型所引 SLVS044V 的差异，并将第四模型端口保留 unknown。主文档、订购附录与包装附录日期分别保留，不能统称同一次修订。

完整 PDF 为 45 页，其中两页无文本层保留 OCR_REQUIRED；没有通用 OCR、AI 自动字段识别或电路图识别。字段按定位引用保留原文，工程适用性与工况相容仍未判定。源资料、原厂模型、波形、运行日志和备份只在 D 盘私有目录保存。

另外六次固定原模型探索用于观察 ngspice 默认模式失败及明确 PSpice 兼容模式下的数值；这不是生产模型执行接口。R15 理想电路 runner 继续拒绝任意模型/include。固定直流激励下的瞬态点列不构成启动、负载阶跃、热、容差、PCB 或真实芯片验收。完整结果与发布状态见 [R16 反馈](../progress/2026-12-09-EDA-R16.md)。

P1/P5 的结构/身份/出处分层、P2 回原证据是设计依据；本轮关联合同和状态机属于工程决定，五篇论文没有证明模型适用性。没有新增 P3 独立盲标、P4 模型位置实验或真实识别准确率。
