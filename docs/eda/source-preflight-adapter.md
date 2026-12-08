# 严格源码预检适配与格式来源冲突

2026-12-09，EDA-R14。此工作包提供离线源码预检入口，继续推进 R13 的真实工程接入；不关闭 R13 的宿主生成、保存重开与逐脚对账目标。

## 为什么需要绑定校验器

结构化基座采用版本化 JSON，完整工程保留原始字节。工程源文件是带外壳、载荷和文档段的日志，不能把所有历史载荷直接当作当前器件或网络。格式文档与工具返回同样是待核对的来源，不能因为署名官方就消除版本差异。

本机安装内校验器与新取得的官方格式 Skill，对同一份未改动的历史双层工程返回不同的严格结果：

| 源文件 | 安装内 `0.3.93.dbdfd1dd` | 格式 Skill 固定修订 |
| --- | --- | --- |
| 面板 `.epan2` | error 0、warning 1 | error 1、warning 1 |
| PCB `.epcb2` | error 5、info 1 | error 6、info 1 |
| 原理图页一 `.esch2` | error 0、warning 1、info 1 | 相同计数 |
| 原理图页二 `.esch2` | error 0、warning 1、info 1 | 相同计数 |

新增错误均为 `META.folder` 必填；原有 PCB `PREFERENCE.preferenceConfig` 与四项 `PRIMITIVE.display` 缺失仍在。此次比较只证明两份实际工具的诊断不同，不能认定其中一方更符合当前宿主，也没有修复原工程。宽松模式不参与本适配器的验收。

Skill 来源为 `easyeda/easyeda-format-skill`，固定提交 `e640ab3ec6fbb00c320cee36ccdfe64d4d97be5f`。中文技能从 `skill_zh-cn` 安装到 `D:/eda agent/.agents/skills/easyeda-format`，保留 750 份文件的路径、字节数和 SHA-256 清单；没有安装其 npm 依赖，没有改动 EDA 安装包。仓库版本、技能入口 metadata 版本与安装内包版本分别保留，不合并成一个兼容性版本。私有安装清单为同级 `easyeda-format-install.json`。本公开仓库不分发完整第三方技能。

## 日志语义冲突

安装附带的 `docs/easyeda-format.md` 与新技能的 `SKILL.md`，对判优键、client 胜负方向、删除载荷有不同描述。独立 AI 审查读取了工具代码，并执行 14 个合成探针及 14 次 CLI 调用，得到以下有限证据：

| 问题 | 新校验器实际行为 | 接入处理 |
| --- | --- | --- |
| 同 ID、不同 type | 单个段内按归一化 ID 判优，高 ticket 胜；可报类型变化 | 不从旧文档推导 `type+id` 就是当前态键 |
| 相同 ticket 的 client | 比较记录外壳 client；未证明文档头 client 竞争 | 保留来源冲突，等待宿主验证 |
| 同 UUID 多个 DOCHEAD 段 | 分成独立段，未合并为完整文档状态 | 段级通过不证明有效全工程状态 |
| pend / revoke | pend 被读取但未参与判优；未见 revoke 实现 | 不支持的协同语义不能静默忽略后认证当前态 |
| 空载荷与 JSON 字符串 `""` | 前者标删除，后者产生非对象数据诊断 | 不把二者当作同一种删除编码 |
| DELETE_DOC | 采用最后有效布尔值，未按 ticket 判优；空载荷未复活已删段 | 不据此证明真实宿主的文档删除/撤销行为 |

探针使用 `--no-schema` 隔离解析规则，且部分探针在 VM 副本中暴露内部函数用于观测；没有改工具原件。这些是工具行为实验，不是完整格式通过、真实宿主实验或人工工程审核。技能内对末行终止符也存在不同表述，生成器须以明确版本及真实保存回读实验收敛。

因此本轮不实现日志当前态归并、不自动抽取有效连接，也不把未消解历史记录接入设计事实检索。原始工程与诊断通过既有不可变入口关联保存。

## 可运行入口

实现位于 `adapters/jlceda/src/source-preflight.ts` 与 `source-preflight-cli.ts`，使用同一 TypeScript 包内的类型边界，编译为 Node 可执行 JavaScript。没有新增平行的存储系统或独立服务合同。

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
New-Item -ItemType Directory -Force .runtime/my-source-preflight | Out-Null
node adapters/jlceda/build/source-preflight-cli.js --kind installed-cli --tool "D:/Program Files/lceda-pro/resources/app/assets/pro-api/0.3.93.dbdfd1dd/cli.js" --input "D:/your-project/pcb/PCB1.epcb2" --output "D:/gptwork/eda-core/eda/.runtime/my-source-preflight/new-report.json"
```

`--kind format-skill` 对应 `--tool "D:/eda agent/.agents/skills/easyeda-format/validate-source.js"`，其余入口相同。路径按本机实际位置明确填写；来源文件内容不能指定执行路径。输出父目录须存在，输出文件须不存在，且不得放进输入文件目录或工具目录；不会覆盖原报告。

两种工具都使用固定严格参数、最多 200 条诊断、不带 `--lenient` 或 `--no-schema`。只接受 100–30000 ms 的单次命令预算，默认 15000 ms。单输入上限 16 MiB，工具目录库存上限 2048 项/64 MiB，原始捕获输出上限 4 MiB。项目路径、工作目录及 TEMP/TMP 必须在 D 盘；预安装 Node 可以从其他盘只读调用，并记录其实际路径、版本与前后指纹。不会迁移全局 HOME 或安装配置。

报告保存源文件、Node 和工具目录的前后清单、严格原始诊断、stdout/stderr 捕获文本及文本哈希。文本哈希不是原始进程字节流保真承诺；工具信任由调用者承担，目录指纹不是发行者认证，也不是进程沙箱。前后相同不保证期间没有瞬时变动。

只有传输完整、退出码/布尔 ok/错误数一致、输入路径和字节数一致、文档项必要字段类型/计数/起始行合法、各 severity 与 byCode 数量和完整问题列表一致、源和工具前后不变，才标 `state=completed`。`format_result=passed/failed` 单独报告；严格失败可以有完整诊断，`completed` 不等于格式通过。缺失、截断、非空 stderr、歧义 JSON、输入/工具变更或后查失败标 `incomplete/unknown`；不重试。CLI 在严格失败或不完整时返回 1，检查报告才能区分二者。运行前检查失败可能只留下保留的空输出文件与 CLI stderr，空文件不能当报告。

宿主与电气验证始终 `not-run`，诊断状态保持 `unverified`。报告通过 `pipeline-run` 进入既有基座，不成为可检索工程事实；源文件由完整项目快照保留。

## 本轮实际验证

适配器对上述四份真实源文件分别调用两个官方校验器，共八次：完整诊断八份，其中五份格式通过、三份严格失败，所有通过项仍带 warning/info。八份解析后的原生结果分别与先前冻结结果相等，源和工具前后指纹不变。没有从这五份通过推出整个项目通过。独立审查发现并修复畸形 docs 项误接受问题后，最终代码另跑八次官方工具，解析结果仍与冻结结果一致；这八次另计，不改变原归档实验命令数。修复后适配器全套67项、独立聚焦14项通过；独立审查163项原验收材料通过，原反例与修复轨迹保留。

复用现有 CLI 完成八文件快照、十八份 `unverified` 诊断记录、索引/doctor、备份恢复、重建索引/doctor。包括八次适配器调用共三十三条实际命令；两个库 `objects`、`records` 逐字节相等，两个索引都为零检索单元。规则探针及宿主静态复核的原始材料另作为私有 ZIP 诊断归档，未提供可重装的工具或系统环境镜像。

私有材料位于 `.runtime/jlceda-r14-source/`、`.runtime/jlceda-r14-review/`、`.runtime/jlceda-r14-host-review/`、`.runtime/jlceda-r14-acceptance/`。不自动公开原始工程、完整诊断、第三方工具、权威对象、记录或备份。

## 原生宿主的 D 盘边界

独立静态复核没有找到本安装中可确认的普通启动方案，能同时把配置、数据库、日志和缓存留在 D 盘并保留正常 CLI 桥。普通初始化从 Windows Documents/home 派生路径，`tp()` 又设置 userData；仅传 `--user-data-dir` 不足以证明全部路径已改。`config set` 的工程/库目录设置也不覆盖这些根。

内部 embed 分支改变启动与许可语义，未作为正常宿主启动方案执行。没有修改全局 HOME、Known Folder、C 盘联接、安装包或许可。桥端点还与 userData 身份相关，后续须同时核对宿主和 CLI 的端点一致性。当前结论仅限所审阅安装和路径，不声称所有版本均不支持隔离启动。

## 验收边界

离线预检只回答：在给定输入、工具指纹和配置下，严格格式诊断是否完整取得，源与工具在前后检查中是否一致。它不回答有效当前态、跨文件完整性、网络拓扑、电气正确、DRC、仿真或制造是否通过。

P1/P5 的结构与出处分层、P2 回查原证据用于 K02/S05/S06 的来源追踪；具体校验器绑定和拒绝策略是工程选择。没有复现这些论文算法，也没有新增 BEIR 独立标签或 Lost in the Middle 的实际模型证据位置实验。下一项工程验收仍是副本中的真实宿主读取、模块生成、保存重开及逐脚对账。
