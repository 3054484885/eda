# 模型字段候选接收合同 v1

本环节服务于嘉立创专业版选型与模块设计前的手册证据准备。它接收模型输出，转为既有 `field-assertions-v3`；没有新增第二套权威存储，没有执行 EDA 修改。源位置与字面值相符只能产生 `extracted` 候选，不能授权工程决策。

R104 增加兼容的 [准确原文片段响应](model-field-quotes-v1.md)，由程序唯一定位后复用本接收检查。原位置响应合同保持原义；片段的原始响应独立归档。

权威输入合同为 [model-field-candidates-v1.schema.json](../../knowledge/schemas/model-field-candidates-v1.schema.json)。同一文件定义调用方任务与模型响应；由独立 JSON Schema 校验器消费。任务选定结构修订、源 PDF 哈希、字段 ID、类别、标量/文本类型、单位与引脚身份。任务定义是调用方假设，不能视作模型证明。身份从源记录元数据继承，未知身份保持 null，元数据本身也未认证。

响应必须覆盖每个任务 ID 一次。`unknown` 的值与来源必须均为 null；不允许静默遗漏、重复、额外字段、NC 推断、NaN、重复 JSON 键或尾部运行器文本。每份输入上限 1 MiB，最多 128 字段。

`known` 提交原始字面字符串及页、块、上下文 start/end、value_start/value_end。所有位置均为 `structure_chunks.block_text` 输出的 Unicode 码点位置，从零开始、右端不包含；不是 PDF 字节、UTF-16、显示列或 OCR 坐标。页码从 1 开始。表格字符串采用既有行/单元格拼接规则，修改该规则需要合同版本评审。程序按位置生成准确引文，不接受模型自行重写引文。

接收器检查值必须逐字等于选中片段；标量仅支持现有有限 ASCII 十进制/科学记数法。拒绝数值子串、被丢弃的符号、分数组合、千位分隔及歧义的空白分组；不自动修复或换算。单位须作为完整文本出现在所选上下文中。这个检查不能证明数值属于该单位、表头、推荐/极限类别或指定引脚。文本须有完整词边界。图像、电路拓扑、范围和 NC 不属于本版能力。

所有结果保留 `semantic_binding=null`、`conditions={}`，原因明确写明条件与语义归属待审；空条件对象不代表无条件。现有语义消费者给已知值 `requires-review`，未知值 `unknown`。后续选型消费者必须要求适用条件、身份及语义审核，不能把“成功入库”作为可靠选型门槛。

```powershell
. .\scripts\project-env.ps1
python scripts/model_field_candidates.py --root "D:/eda agent/knowledge" --task "D:/path/task.json" --response "D:/path/response.json"
python scripts/evidence_base.py --root "D:/eda agent/knowledge" index
python scripts/evidence_base.py --root "D:/eda agent/knowledge" doctor
```

任务和响应是文件输入；不会运行其中指令或访问其给出的网络地址。接收在同一存储写锁内检查结构/祖先仍为当前版本并写入。断言直接派生自结构，以兼容现有字段检索；`metadata.dependency_record_ids` 关联包含任务、响应及检查报告的 `pipeline-run`。运行报告不进入自然语言索引。版本沿革仍由原库负责。

两条不可变记录不是事务：中断可能仅留下运行记录；重试相同任务、响应和实现时复用内容身份。验证失败不新增权威对象/记录；锁文件可存在。索引是可重建缓存，写入后需要重建。备份恢复测试包含候选、来源、运行记录及未知字段回读。

本版是工程接收边界，不是论文算法复现。DocEDA 的多种证据分离原则对应结构与字段分开保存；MuaLLM 的来源回查原则对应页/块定位。这里没有实现二者完整方法。没有 BEIR 检索比较、Lost in the Middle 位置扰动实验，也没有 Hardware Descriptions 多厂商适配验证。测试数与精确 span 检查不代表 AI 准确率、工程认证或赛事验收。
