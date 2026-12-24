# 真实来源候选：精确查询与最小恢复

状态：来源/导出声明候选。本文复用现有生产入口，不增加业务编译器、索引或存储；不授权 A1、目标依赖闭包或 EDA 迁移。

## 两种实际输入与分母

| 输入 | 来源与选择 | 实际可查询内容 | 保留的限制 |
| --- | --- | --- | --- |
| 既有 native E5 reader 的 ENET | 原始 35 器件、173 脚；U1 四个 primitive 与 H2 一个 primitive 按精确逻辑身份归为 2 个器件 | 69 脚、8 内部网、32 边界网、83 个外部引脚引用，涉及 33 个外部器件；GND 有 9 个选中脚和 31 个外部脚 | 来源 C1 身份冲突仍保留。ENET 范围、修订权威、物理 pin-pad、DRC 未通过 |
| OpenBattery 原始归档与另行发布的历史 ENET | 原始页 125 器件、312 脚；发现原候选中的 R1 与 LED1，没有复制或生成器件 | 2 器件、4 脚、1 内部网、2 边界网；24 个外部引脚引用，涉及 22 个外部器件 | 历史 ENET 并非本次保存/导出。原始 EPRU 不是完整 EPRJ3；同步修订及新鲜度未知 |

OpenBattery 几何发现得到 118 个重叠候选，不是 118 个功能模块或准确率样本。现有批量 ENET review 的 32 上限按合同拒绝本次全部候选；实验没有提高上限或静默截断，而是用现有显式选择器检查原候选集合。21 个候选具有内部网与边界，5 个在声明范围内组件身份及引脚均可映射。最小器件数量优先、再按未知/阻碍和候选 ID 排序得到 R1/LED1；这个开发选择规则不是功能推荐或独立盲测。

R1/LED1 的内部导出网为 `$1N106`；同一个来源 WIRE 缺 NET 字段，涉及的两个引脚成员都保持 unknown，未把导出名回填原件。这里是一个 WIRE、两条缺名引脚成员，不能误报成两条缺名 WIRE。`+3V3` 保留 23 个外部脚，`LED1_NETWORK` 保留 1 个外部脚。两器件分别有 2 个源 PIN 与 2 个候选 PAD 的号码声明；DEVICE 库回退未证明实际继承或物理映射。已观察的库范围仅 DEVICE META、SYMBOL、FOOTPRINT，不代表全部模型依赖。

## 使用既有命令查询

先在无 profile PowerShell 中加载项目环境；下列私有路径和记录 ID 须来自实际输入及成功回执，不从文件名猜测。

```powershell
. ./scripts/project-env.ps1
node adapters/jlceda/build/enet-cli.js --input D:/eda-private/source.enet --output D:/eda-private/new-normalization.json
python scripts/verify_jlceda_enet.py --report D:/eda-private/new-normalization.json
python scripts/enet_module_store.py --root D:/eda-private/knowledge import --report D:/eda-private/new-normalization.json --selection D:/eda-private/selection.json --source-uri '<实际来源URI>' --license '<实际许可或unknown>'
python scripts/enet_module_store.py --root D:/eda-private/knowledge resolve --record '<返回的candidate_record_id>'
python scripts/enet_module_store.py --root D:/eda-private/knowledge query --record '<返回的candidate_record_id>' --component-id '<精确逻辑器件ID>' --pin-id '<精确脚ID>'
python scripts/enet_module_store.py --root D:/eda-private/knowledge query --record '<返回的candidate_record_id>' --net-name '<原始精确网名>'
python scripts/evidence_base.py --root D:/eda-private/knowledge index
python scripts/evidence_base.py --root D:/eda-private/knowledge doctor
```

每一步必须检查实际退出码和输出状态，失败后停止。只有已有依赖可直接运行；需要构建时按 [继承说明](../development/m41-recovery-and-cleanup.md) 准备，不另装用户级工具。

本次数据直接兼容 v1 normalization。候选合同固定 v1，不能改 v2 报告版本号、补缺失 `props` 或放宽 Schema 强行入库。若库中已有经过当前 verifier 的相同原始报告，应直接复用其对象路径、准确来源 URI 与许可；本次 OpenBattery 复用了既有 source 和 normalization 两条记录，只增加新的双器件候选。

逻辑器件 ID 与原始图元 ID 是不同层。ENET 查询使用逻辑 ID；例如 OpenBattery 显式来源选择是 `e1599/e1651`，对应导出逻辑 ID 是 `gge353b166cc2dee846/gge7a65b453ee5a9ec2`。不要把两种 ID 混用，也不要把四个 U1 primitive 当作四个逻辑器件。

## 保存、关联与恢复的范围

现有链为 `原 ENET → normalization → candidate` 三条不可变记录。`resolve` 会重建候选并核对原字节；查询保留触及网络的全部导出对端，不能为了小结果删除外部边界。候选和运行报告使用 `pipeline-run`，不进入泛资料检索。缺原件时不能只靠公开摘要重造来源。

原始 native 回读报告和 OpenBattery 来源诊断另以现有 `kb.py ingest --kind pipeline-run --derived-from <candidate_record_id>` 保存。这是可定位关联；当前候选 resolver **不消费该子记录来认证宿主运行或来源修订**。同样，URI、元数据、哈希匹配或单 parent 都不是完整 run attestation。

本次分别在 D 盘自动清理临时目录中，用现有 import 入口重建相同三记录最小消费闭包，调用现有 backup/restore，再 index、doctor、resolve 和 query。两次恢复都保持候选和查询结果一致，泛检索单元为 0；6 文件备份分别为 45,428 和 52,093 字节。没有复制 128 MB 主库，也没有把这项最小消费恢复写成整库、原工程、宿主进程或 LIMENGPC 的恢复验收。临时副本、备份与展开结果已清理，小回执和唯一诊断保留。

下一实际宿主实验仍是：用户确认安装并在官方界面手动授权 `.eext` 后，对 OpenBattery 原归档执行一次来源摄取，取得完整 EPRJ3 与同次 ENET，再对 R1/LED1 的 4 脚和所有 24 个外部引用回读。没有这些证据时保持 A1 blocked，不进入目标工程。

DocEDA 的分层对象/来源和 Hardware Descriptions 的声明/物理语义分离启发本工作。此处确定性查询、恢复及候选实验不复现论文模型，不给出检索准确率、功能识别、DRC 或工业认证结论。
