# 模块证据消费原生引脚图 v4

EDA-R52，M2/E02/E06 的证据消费接线。权威入口仍为 `scripts/module_evidence.py`，使用新的 `module-evidence-plan-v4.schema.json` 与 `module-evidence-packet-v4.schema.json`。原生报告提供者仍为 `scripts/pinout_scope.py`；不另建资料库，不把原生图框清单伪装成字段断言。

## 消费任务与版本

模块需要同时查看导出组件与来源图框的逐脚文字差异，回到原文检查未知项。v4 在原 v1 字段关联之外增加必需的非空 `native_pinouts`；`links` 允许为空，其字段关联沿 v1 语义，不支持 v2/v3 的 `pin_proposal_record_id`。v1–v3 的输入、输出和归档角色保持原行为。v4 不替换现有引脚表消费版本。

示例是请求形状，不是现成的工程证据：

```json
{
  "schema_version": 4,
  "kind": "module-evidence-plan",
  "binding_id": "my-module-source-check",
  "candidate_record_id": "MODULE_RECORD_ID",
  "links": [],
  "native_pinouts": [
    {
      "component_id": "U1",
      "scope_record_id": "SCOPE_RECORD_ID",
      "identity_properties": {"mpn": "MPN", "package": "Package"}
    }
  ]
}
```

两个记录 ID 实际必须是 64 位十六进制 ID，组件 ID 必须存在于选定模块；属性键由调用者明确选择，null 表示未提供属性选择，不表示器件不存在。每个组件/图框报告组合唯一，可并列多个图框供比较，不自动决选适用图框。默认覆盖仍表示组件具有证据关联，不表示其功能或引脚均已验证。

## 来源与比较

每份图框报告先经提供者完整重放，核验原 PDF、页结构、当前实现、所选块和候选清单；错误适配器、修改载荷、失活或评测隔离依赖均拒绝。报告及其父链、显式源记录、结构记录加入依赖清单。输出嵌入完整报告，不只留下几条成功引脚；普通脚与裸焊盘角色、未知行、所选块、原生词元和原文锚点得以保留。

v4 输出 Schema 包含提供者 v1 完整报告形状的冻结副本，局部 `$ref` 已重定位，且排除只有 request 的分支；运行时仍以提供者的当前 Schema 与完整重放验证来源。此副本不是可单独修改的识别合同；提供者合同变化需核对并迁移模块合同，不能只改输出说明来放宽验证。不解析网络 `$ref`。

| 比较 | 输出含义 | 不能据此得出的结论 |
| --- | --- | --- |
| MPN/封装 `literal-match` | 导出属性逐字出现在器件标签列表/等于封装标题 | 完整订货号适用、电气兼容、厂商身份或Footprint正确 |
| `literal-difference` | 两边已提供的原始文字不同 | 不等于断言两器件不兼容；别名关系尚未评估 |
| 身份 `unknown` | 属性/标签未提供或不可解释 | 不补全后缀、不将空值当NC |
| 脚号 `number-not-observed` | 当前清单没有完全相同字符串的编号 | 不能证明原文或器件没有该脚；`01`不改成`1` |
| `ambiguous-number` / `source-row-unresolved` | 来源编号重复或原生行尚未解决 | 不选择最高分候选补齐 |
| 引脚 `literal-match` / `name-difference` | 唯一已配对编号的名称逐字相同/不同 | 不证明符号到物理焊盘的映射，更不授权NC连接 |

每个导出引脚都保留比较条目；来源清单中未被任何导出编号表示的条目通过 `unrepresented_inventory_indices` 返回，索引指向完整报告的 `scope.inventory`。型号差异不会被脚号/名称一致覆盖。所有关联保持 `candidate-unreviewed`、`applicability=not-evaluated`、`design_use=not-authorized`；包的电气与物理验证仍未执行。

## 运行与故障边界

无 profile PowerShell、仓库根目录运行：

```powershell
. ./scripts/project-env.ps1
python scripts/module_evidence.py --root D:/data/store build --plan D:/data/native-plan.json
python scripts/module_evidence.py --root D:/data/store import --plan D:/data/native-plan.json
python scripts/module_evidence.py --root D:/data/store resolve --record PACKET_RECORD_ID
```

build 仅生成候选 JSON；import 复用已有 plan/packet 不可变归档入口。修改语料后用现有索引重建与 doctor。两个归档种类仍为 `pipeline-run`，不进入技术资料检索；原文与候选字段仍经原有入口消费。

沿用模块 32 MiB 输入/输出预算；提供者 64 MiB 上限不代表该模块允许同等大小报告。没有原生解析进程资源隔离。`--historical` 不会绕过原生提供者的活跃来源要求，已替代图框链需要重新派生并关联，不能宣称历史重放已支持全部原生报告。

当前下游 `component_screen.py` 只消费其既定 v1 包角色；本轮没有把 v4 宣称为已接入完整自动选型，更没有宿主编辑、仿真或制造输出。首个真实四层电源工程仍待输入和验证。

## 验证与研究边界

合成 PDF/模块测试覆盖完整报告与角色保留、前导零、未知身份、后缀/封装标签差异、FB/VOUT差异、未表示裸焊盘、错误报告/伪造/重复/未选组件、CLI归档、失活来源、索引隔离及恢复。实际数据实验消费 R51 两份真实 ADI 图框报告与**按其清单构造的合成模块**，验证链路和冲突传递；该合成模块名称来自报告，不是独立标签或真实EDA项目。

P1 DocEDA/P5 Hardware Descriptions 支持原文、结构、候选解释与来源分层的设计动机；本轮的版本合同、逐字比较和恢复是工程实现，不是论文模型复现。P2 MuaLLM的原文回链动机不等于已实现多模态回答；P3/P4独立检索评测及上下文位置实验也未由本轮关闭。实际测试、问题和证据见 [本轮反馈](../progress/2026-12-09-EDA-R52.md)。
