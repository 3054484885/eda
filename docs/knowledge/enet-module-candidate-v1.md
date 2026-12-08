# 网表模块候选证据 JSON v1

日期：2026-12-08。EDA-R6 交付显式器件选择的证据子图、不可变归档与精确查询。输入是 [R5](../eda/enet-normalization-v1.md) 已验证的 `.enet 2.0.0` 规范化报告原始字节，以及调用者给出的器件 ID 数组。它是开源工程模块研究的输入，尚不能自动识别电源功能或判断模块可复用性。

## 合同与消费者

权威合同为 [JSON Schema](../../knowledge/schemas/enet-module-candidate-v1.schema.json)，限制由 [配置](../../knowledge/config/enet-module-candidate-v1.json) 提供。[enet_module.py](../../scripts/enet_module.py) 建立并校验候选，[enet_module_store.py](../../scripts/enet_module_store.py) 复用现有存储。Python 执行证据投影；没有新增设计求解器或宿主写入接口。

| 字段 | 含义与约束 |
| --- | --- |
| source_report_sha256 / source_sha256 | 分别绑定原始序列化报告及原始导出字节，不以重新排版 JSON 代替原件 |
| selection.component_ids | 精确且唯一的组件 ID；相同位号或型号不合并，前导零和空格保留 |
| components | 所选组件的完整导出引脚、属性与出处 JSON Pointer |
| nets | 所涉非空网名及全部已导出的内部和外部引脚；internal-export / boundary-export 只描述导出内成员 |
| external_components | 对端组件 ID、属性和出处；未复制其全部引脚 |
| unconnected_pins | 原导出明确空网名的所选引脚；NC 意图 unknown |
| assessment | candidate-unreviewed；功能和工况 unknown；功能完整性 not-established；物理脚、电气及持久化验证 not-run |

选择为空、重复、未知或报告未规范化时拒绝。候选读取从原报告完整重建预期子图后逐项比较；删对端、删引脚或改属性，即使另算合法哈希仍拒绝。Schema、哈希和匹配结果不能升级工程审核状态。

## 存储、修订与失败

复用 immutable objects 和版本化 JSON records：原始导出 → 规范化报告 → 模块候选。三条记录都是不进入泛文本检索的 pipeline-run，各有固定 role；derived_from 连父记录，原始导出必须是链根，评测后代不能伪装为它。报告和候选 URI 同时绑定内容及父记录身份，许可从根传播，未明确时为 unknown。

同源新修订沿用 active/superseded 规则，按 (ingested_at, record_id) 取最大项；同刻时由记录 ID 决定，不能假设最后调用就是当前修订。默认拒绝旧修订及后代；显式 --historical 访问历史，输出 active 和 historical_access。每次读取核对对象/记录完整性、父链角色、许可、源字节、源重建及候选，不手改既有对象和记录。

**三记录导入不具备整体事务原子性。** 单条记录复用原子写入及存储锁。如果同 URI 新原件已入库而后续报告写入失败，新原件可能立即使旧候选退出默认 active 视图，此时导入失败。旧候选仍可历史读取；修复 I/O 后重试相同输入可幂等补齐链。没有自动回滚或当前候选始终可用的承诺。测试覆盖故障中间态和重试恢复。

## 使用

在本检出的无配置 PowerShell 中运行，全部项目路径留在 D 盘。selection.json 是组件 ID JSON 数组，例如 ["alpha"]，应替换为真实身份；下列 record-id 应替换为导入返回的 candidate_record_id。

```powershell
. ./scripts/project-env.ps1
./.venv/Scripts/python.exe -O scripts/enet_module_store.py --root D:/eda-data/knowledge import --report D:/eda-data/report.json --selection D:/eda-data/selection.json --source-uri explicit://project/revision --license unknown
./.venv/Scripts/python.exe -O scripts/enet_module_store.py --root D:/eda-data/knowledge resolve --record record-id
./.venv/Scripts/python.exe -O scripts/enet_module_store.py --root D:/eda-data/knowledge query --record record-id --component-id alpha --pin-id 01
./.venv/Scripts/python.exe scripts/evidence_base.py --root D:/eda-data/knowledge index
./.venv/Scripts/python.exe scripts/evidence_base.py --root D:/eda-data/knowledge doctor
```

根目录及输入先核对 D 盘；报告读取预算 32 MiB，选择文件 1 MiB；项目环境将临时文件置于 D 盘。验证链也限量读取。未建立大规模图容量或内存保证。

支持组件、所选组件引脚、精确非空网名的组合查询。未知身份拒绝；已知身份之间无交集返回空交集。窄查询保留每个命中网络的完整内部/外部引脚及外部组件属性。所选组件详情按查询过滤，因此其他内部对端可能仅有引脚引用，可再次按组件 ID 查完整详情；外部组件不支持完整引脚查询。纯 lookup 标记来源未校验，存储 CLI 查询另附源重建 validation 和 provenance。

这些图记录尚未纳入通用 BM25/语义索引，目前按记录 ID 精确读取。重建后零泛检索单元说明隔离生效，不表示已完成模块语义搜索或 AI 抽取准确率验收。

## 验证及论文落点

合成导出覆盖同位号不同组件、前导零引脚、带空格网名区分、完整边界对端和 unknown NC。失败测试覆盖源损坏、合法重哈希但删对端、错误父角色/许可、修订、I/O 部分失败。实际 python -O CLI 链覆盖导入、查询、预期拒绝、重建/doctor、备份及新目录恢复再查询；结果见 [R6反馈](../progress/2026-12-08-EDA-R6.md)。合成测试及独立 AI 审查不代替人审或工程验证。

DocEDA 和 Hardware Descriptions 的结构与出处分离为工程借鉴，与 [研究矩阵](../architecture/research-and-validation.md) E06 模块复用衔接；本轮仅完成显式子图证据准备，没有复现论文模型、自动功能分割或工况推导。MuaLLM 多模态、BEIR 独立标注、Lost in the Middle 证据使用实验仍待执行。

本轮新鲜原生预检为 connection/session unavailable，没有调用设计读取接口。首个用户选定四层电源工程尚未提供；PCB 几何、物理焊盘、电流回路、模型、仿真、ERC/DRC、保存重载均未在此子包验收。完整 T06 与整体 Agent 未完成。
