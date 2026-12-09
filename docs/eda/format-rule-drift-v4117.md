# 固定格式技能与本机类型规则差异

EDA-R57，2026-12-09，只读调查。R56的失败不改写，本轮没有生成新工程或修改生产代码。

本机4.1.117的 `doc format TMSchematic` 明确返回 board/title/source/zIndex；`doc format TMBoard` 返回 title/zIndex。固定技能的两份JSON Schema与之相符，均无folder必填。相同技能的validate-source.js内置表却分别增加folder要求；安装内0.3.93.dbdfd1dd校验器的内置表没有这项。

因此已确认固定包内部规则不一致，以及它与目标安装的版本差异；不据此虚构folder默认值、改厂商校验器或用宽松通过。当前目标格式的字段依据是本机文档和实现，但双工具严格门槛依然未过，宿主打开/保存/重开/网表验收仍缺。未来若采用更新工具，需新版本指纹及差异复验，不覆盖旧结果。

调查还发现引脚类型需收紧：本机API将已知类型规范化，未知文本返回Undefined。当前生成器只检查大写token，不能保证类型语义。后续应支持有依据的类型集合并拒绝未知输入；原候选不能因此获得电气验证状态。

[机器证据摘要](../development/evidence/eda-r57-format-drift.json)包含两类字段、工具表及文件指纹。私有原始CLI响应保留D盘.runtime/r57。命令成功与静态字段核对不是现场业务成功，亦非DocEDA等论文算法复现。
