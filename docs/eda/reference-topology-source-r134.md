# 参考拓扑直接驱动原理图预览（R134，进行中）

正式 `schematic-project-cli` 新增 `jlceda-reference-schematic-plan` 输入。唯一边界为 [JSON Schema](../../contracts/reference-schematic-source-v1.schema.json)，TypeScript入口 `resolveReferenceSchematicSource`。原候选v1不修改，不建立新的对象或记录仓库。

契约依赖使用 `urn:eda:reference-circuit-candidate-v1`；标准Schema消费者须将仓库内候选Schema按其 `$id` 注册到本地Registry，不进行远程解析。测试直接验证发布的契约原文；修复了先前URN基址下文件相对引用无法解析、测试临时改写引用而掩盖失败的问题。

候选提供来源记录、物理页、区域、器件、逐脚证据框和网络声明；绑定提供独立位号、值、符号、完整逻辑脚映射与显式位置；routes只提供网络名称及路径。输出网络成员直接由参考候选派生，调用者不能再填写第二份成员列表。每器件与每脚必须一一覆盖目标符号，未知网络、漏脚、重复脚映射、缺路径或几何短路在创建工程目录前拒绝。字符串身份保持精确，不能将01、1、TAB混同。

这是拓扑到现有生成器的工程接线，不是图像识别或自动布局/布线。位置、符号、电气类型、显示值和路线仍由调用者声明。有限数组和现有单页生成器预算继续有效；候选v1的更大范围不代表本消费者支持所有输入。单端网络、未连/未知脚及旋转实例仍不在当前生成器支持范围。

Python原有 `reference_circuit.py` 增加只读resolve命令，沿现有依赖、记录角色、父链与PDF区域检查输出当前候选和来源描述。输出要求新路径并在权威库外，不覆盖旧文件。示例（先加载项目环境）：

```powershell
. ./scripts/project-env.ps1
python scripts/reference_circuit.py --root 'D:/eda agent/knowledge' resolve --record-id <candidate_record_id> --output 'D:/export/resolved-reference.json'
```

单独调用TS入口不会访问基座或认证record id，报告明确 `source_authentication: not-performed`。本轮真实实验先Python resolve再装配输入，期间并未跨宿主执行持续持有来源锁，因此不是生产级来源新鲜性事务。尚需正式证据worker集成并保留依赖和生成回执；不能以声明哈希冒充认证或授权。

真实实验使用已见AMS1117参考图显式转录，复用原符号和路径，网络成员从此次解析的候选派生。专业版首次与保存销毁重开后均三器件七逻辑脚声明匹配，保存成功、pendingDocs空；打开前严格格式0错误/0警告/1条外部引用不可核实INFO。原生PNG仍有远距属性，图面不合格。三会话已关闭。

公开测试覆盖两种不同连通分区的合成输入与正式CLI、未知网络、映射缺失/重复、精确号码、换脚、额外成员输入和路径短路。无独立标注、模型推理或未见样本识别准确率实验。DocEDA提供拓扑与图像分层的设计动机；本轮不复现论文识别算法。物理TAB、MPN/封装、适用工况未确认，现有生成器仍禁止BOM/PCB；真实四层板、模块迁移、仿真制造及原工程保锁改版保持未完成。
