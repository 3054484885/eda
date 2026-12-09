# 来源绑定的需求修正与筛查 v1

EDA-R68，2026-12-10，S01/S04、K02及E08的进行中工作包。
本轮把R67已归档的模型候选修正接入现有模块参数筛查，保留原始错误、完整愿望和未解决项。
模型语义正确性、最终选型与嘉立创专业版工程验收仍需后续实证。

## 权威与业务消费者

入口合同是[审查计划Schema](../../knowledge/schemas/wish-requirement-review-v1.schema.json)，
提供者和消费者实现在[同一Python入口](../../scripts/wish_requirements.py)。嵌套的
`corrected_response`由既有`wish_candidates.parse_response`按唯一的
`wish-candidates-v1.schema.json`验证；入口Schema不复制第二份主张结构，也不解析网络引用。

派生需求继续使用`knowledge/objects`和`knowledge/records`，保存一个不可变的
`pipeline-run`记录，角色为`wish-derived-requirements-v1`，直接以原inspection为父记录。
它不是用户原始根声明。旧`component_screen._requirements`保持只接受旧v1根声明，
旧改版检查点也没有因本轮自动获得派生需求支持。

本轮新增的`screen_requirements`显式消费派生需求，复用现有
`component_screen.screen_candidates`和C++20区间内核。调用者显式选择筛查版本1或2，
默认2；版本2可消费旧模块v1和原生引脚证据模块v4。它没有改变原生引脚适用性审查规则。
返回结果是普通诊断值，本轮没有为它提供不可变归档接口，不应把重定向输出文件称为权威记录。

## 审查计划

| 字段 | 含义和约束 |
| --- | --- |
| `schema_version`、`kind` | 整数1、`wish-requirement-review`；不接受浮点版本和额外字段 |
| `requirements_id` | 显式新身份；同一URI只允许同一内容幂等导入 |
| `inspection_record_id`、`inspection_sha256` | 精确绑定R67检查修订及对象哈希，重新解析所有原始依赖 |
| `reviewer` | `kind: ai/human`与`identity`只是调用者声明，API不认证真人或模型身份 |
| `decisions` | 每个原主张恰好一项，绑定原claim ID和规范JSON哈希，使用`retain/replace` |
| `corrected_response` | 完整的修正后typed候选；仍是候选，没有语义正确状态升级 |
| `additional_questions` | 单独保留新增待澄清问题；原模型`questions`必须原样保留在corrected_response |
| `diagnostic_conditions` | 必填数组，未声明时写`[]`；可提供显式诊断场景，不能伪装原话中的工况 |

`retain`的`replacement_claim_ids`必须仅包含原ID，修正对象中的该主张须逐项完全相同。
`replace`须提供至少一个新ID，可以一拆多；不能复用任何原claim ID，也不能与其他决策共用目标。
缺少原主张决策、删为空数组或哈希变化均拒绝。无法解释的主张应替换为`unresolved`，
不能用丢弃来假装所有要求已覆盖。修正对象中未被决策指向的新ID作为补充主张单独记录来源。

新替换/补充主张必须在完整原话中具有唯一引文位置。保留的原模型主张可以继续含无引文或
歧义引文，但不能因此成为数值条件。引文唯一只是定位检查，不能证明其参数角色、量词、
否定范围、时序和含义正确。原始模型输出和检查仍可沿父链回查，不改写旧对象。

审查计划按规范JSON保存于派生包内，**不承诺保留外部审查文件的空白和原始字节**。
原始JSON中会在Python序列化时改变十进制身份的浮点token在写前拒绝，例如
`0.1000000000000000001`不能静默变成`0.1`。需要精确小数的场景值可使用字符串；
普通可往返的`0.1`允许。重复键、非有限数、非法尾标和预算超限也会拒绝。

## 数值诊断与完整愿望守卫

所有派生包保留`semantic_state=not-evaluated`、`assessment=candidate-unreviewed`、
`engineering_authorized=false`和`selection_decision=not-made`。填`reviewer.kind=human`
不会改变这些状态，也不构成组织审批。

完整、未改写的原始愿望始终是一项required/unimplemented守卫。每条修正主张另有required项：

1. 引文唯一、表示无诊断错误、参数为支持的电压/电流、关系为`exact/closed-range`且
   typed `conditions=[]`时，可以投影为区间**诊断**。来源为`system-assumption`，
   血缘另在`projection_mapping`和`claim_origins`中保留，不宣称用户已经接受模型解释。
2. 备选、单侧边界、连续/峰值条件、持续时间、成本、层数、尺寸、功能、否定和锁等内容
   保持typed对象及unimplemented项。本轮不把备选5V/12V变成连续5~12V，
   不把峰值3A/10ms丢掉工况投影成普通3A，也不把四层板当4毫米。
3. `diagnostic_conditions`每项为`{claim_id, conditions, reason}`，目标只能是上述可投影、
   无typed工况的数值主张；conditions为非空有限标量映射。重复、缺失、备选或有typed工况
   的目标均拒绝。该声明仅为有限诊断场景，原typed主张不改写，声明和理由完整保留。
4. 没有诊断场景时不从候选手册反向补猜温度。既有资格检查要求非空且精确匹配的工况，
   所以空工况的区间可能返回indeterminate；不能把候选提供的25°C当作用户需求。

显式合成25°C场景可以得到一个候选区间covered、另一个outside；完整愿望守卫使前者仍为
needs-evidence，后者为ruled-out-by-range，shortlist保持空。此结果只证明来源绑定的修正
确实被参数消费者使用，没有证明最终设计可用或主张含义正确。

## 不可变导入与重放

派生包保存审查计划、R67全部当前输入依赖描述、声明实现/Schema和可信内核指纹、
修正候选的完整检查、逐主张来源及投影映射。模型源、提示、stdout/stderr、响应Schema和
inspection必须全部核对；只验证`derived_from`主链不够。

默认导入、读取和筛查要求当前依赖活跃；显式历史读取保留`active=false`。
评测排除项即使历史读取也不能进入业务结果。任何重哈希后删除守卫、篡改值、升级授权、
删依赖或换可信实现/内核的记录都须在重建比较时拒绝。

同`requirements_id`只允许相同规范内容和完整合法记录身份幂等重入。不同声明必须使用新ID，
本轮没有同ID修订、自动supersedes迁移或新旧需求差异/锁合并接口。单个派生记录沿用既有
对象/记录写入机制；这不等于跨工具业务事务或断电恢复认证。

当前投影项使用包内顺序编号，并在`projection_mapping`回链claim ID；它不是跨修订的需求
身份映射。后续接入锁定改版时必须显式绑定新旧主张，不能按相同数组位置推断是同一要求。

重放需要对应字节的当前实现、Schema和调用者显式提供的可信D盘C++内核。
不执行归档中宣称的命令/路径，不重新调用模型，不认证模型原执行真实性；
没有完整冻结Python、第三方环境或原生依赖，不承诺任意版本/机器兼容。

## 接口和运行

| Python接口 | 返回范围 |
| --- | --- |
| `import_review(root, plan_path, kernel)` | 写前验证完整来源及计划；导入单个派生包并返回record ID |
| `resolve_requirements(root, record_id, kernel, require_active=True)` | 从原始inspection与审查计划重建，核验规范字节及当前/历史依赖 |
| `screen_requirements(root, record_id, screen_id, packet_ids, kernel, require_active=True, version=2)` | 显式冻结模块池的数值/原生待审诊断；结果含派生包和来源状态，不归档、不最终选型 |

以下为命令结构；尖括号参数须替换为已有真实记录ID。review.json需按Schema生成，
不能填写虚构检查ID或哈希。所有项目文件、缓存、临时文件和输出均应放在D盘。

```powershell
. ./scripts/project-env.ps1
python scripts/wish_requirements.py --root D:/eda-data/knowledge --kernel D:/eda-tools/eda_range_cli.exe import-review --plan D:/eda-data/review.json
python scripts/wish_requirements.py --root D:/eda-data/knowledge --kernel D:/eda-tools/eda_range_cli.exe resolve --record <derived-record-id>
python scripts/wish_requirements.py --root D:/eda-data/knowledge --kernel D:/eda-tools/eda_range_cli.exe screen --record <derived-record-id> --screen-id power-screen-1 --screen-version 2 --packet <packet-record-id>
```

多个packet参数按ID排序且不重复，最多32份；超过限制拒绝，不截取前若干项。
单次修正最多24个typed主张，完整愿望最多4096字符，派生包上限4MiB；
其他上限沿用既有候选、模块和C++检查合同。导入后按既有入口重建索引并运行doctor，
pipeline-run材料不成为资料检索文本。

筛查限制了输入数量及各子报告，但当前没有结果总序列化大小检查；上述4MiB仅针对派生包，
不能据此宣称整个筛查输出有相同内存或大小上限。

## 验证与剩余工作

[专项测试](../../tests/test_wish_requirements.py)包含原始错误保留、真正一拆多、补充否定、
精确claim/inspection身份、未知/备选/峰值/层数/锁、诊断条件边界、隐藏输入失活、
评测排除、伪造守卫/授权/依赖、单ID冲突、严格JSON及数值精度丢失的写前拒绝。
这些开发合成材料不是独立人工标签，也不构成识别准确率。

DocEDA提供原件、结构主张与诊断分层的组织动机；本轮的身份绑定、只读重放和状态合同是
工程决定。未复现DocEDA抽取、MuaLLM检索、BEIR独立标注、Lost in the Middle位置实验或
Hardware Descriptions厂商解析结果。

目标仍是嘉立创EDA专业版。本轮没有调用宿主、生成可编辑原理图/四层PCB/制造文件，
也没有执行真实原工程保锁改版。后续必须将派生需求显式接入改版消费者，验证用户原意的
语义接纳/拒绝机制、真实器件选择、正常全D盘宿主打开/保存/重开和工程回读。
完整实验、专项/整仓结果、恢复范围以[R68阶段反馈](../progress/2026-12-10-EDA-R68.md)、
[证据摘要](../development/evidence/eda-r68-wish-requirements.json)和
[规划/平台/赛题审计](../development/audits/eda-r68-alignment.json)为准。
