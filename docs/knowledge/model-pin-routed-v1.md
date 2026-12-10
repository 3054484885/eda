# 多表型模型引脚来源对照 v1

EDA-R108，状态：开发验证。`scripts/model_pin_routed.py` 将 R107 的来源路由结果接入 R106 同类的行列判定：精确名称单元格一致为 source-supported，同表声明名称冲突为 contradicted，其余保持 unresolved。现有 R106 入口及合同保持原行为。

## 选择与来源

调用方必须用 `--adapter` 显式选择 `explicit-pin-table-v1`、`interpreted-pin-table-v1` 或 `explicit-package-pin-table-v1`。不会按候选数或模型分数择优，也不会把多个适配器的 pin map 合并。两行表头必须传同一结构的已归档 `--header-record`，封装列须传精确 `--package` 标签。表头记录会重放；来源链过期、评测衍生、错结构或错哈希均沿用现有拒绝行为。

普通表读取原表头列角色；两行表头读取已复验解释的原始列角色及 body_start_row；封装表读取精确标签对应脚号列。模型锚点仍须逐字回查，正确名称须精确对应所请求脚号的完整名称单元格。名称出现在描述列、其他行或宽泛文本块中，不足以判定来源支持。每项输出原表的页、块、行、脚号列和名称列。

原始多行名称例如 `F\nSW` 原样保留，禁止修复为 FSW 或自动别名。单元格匹配不证明型号封装适用、完整引脚表、电气功能或物理 pin-pad 关系；NC 是文字名称，不等于批准不连接。候选维持 extracted / requires-review，本入口只读，不入库、不写 EDA、不授权选型。

外层合同为 `knowledge/schemas/model-pin-routed-v1.schema.json`；字段逐项按已有 `model-pin-reconciliation-v1.schema.json` 的 field 定义校验。本地明确载入合同，不自动解析任意外部 schema。输出包含完整路由报告、模型接收回执、任务/响应与实现/字段合同指纹。

该 JSON Schema 仅校验外层封套，不能独立验收导入报告的字段、嵌套来源或状态真实性。消费外部保存的报告时，必须对原任务、原响应和权威来源重新调用 `reconcile` 并比较完整结果；只通过外层 Schema 不够。共享字段合同的解析和指纹使用同一验证范围缓存的字节，避免同次运行中的文件替换导致指纹与校验内容不一致。

## 调用

在无 profile PowerShell 中加载项目环境，将示例路径和记录替换为实际值：

```powershell
. .\scripts\project-env.ps1
python scripts/model_pin_routed.py --root 'D:\path\store' --task 'D:\path\task.json' --response 'D:\path\response.json' --adapter interpreted-pin-table-v1 --header-record <表头记录ID>
python scripts/model_pin_routed.py --root 'D:\path\store' --task 'D:\path\task.json' --response 'D:\path\response.json' --adapter explicit-package-pin-table-v1 --package HSOP
```

任务、位置响应和精确引文响应沿用现有模型字段合同。当前只返回 JSON；如需不可变归档须走既有基座接口，不能手改已有记录。消费者必须保留所选适配器、来源及封装标签，不能仅拿 status 丢掉上下文。

## 本轮验证及论文边界

在已见真实 TI TPS62160 和 ST L7985 资料上，开发者从已有源表候选构造正确单元格、错误行名称、未知三类响应，检查六个结果及恢复库重放。这部分是注入的诊断响应。

另做两次真实 Qwen3-0.6B-Q8_0 离线 CPU 推理：每份任务给出原始表文本、全部非空且无首尾空白的原单元格及其行列，要求为8个已知脚号和探针99选名称单元格或null。候选包含脚号、描述和错误行，不按预期答案过滤；表格、适配器及封装配置由开发者指定，不是模型自主发现。两份原始输出均因运行器尾标被严格JSON拒绝。仅作诊断去尾标并投影回原单元格后，每份均0项来源支持、8项冲突、1项未解决；99的未解决不代表模型正确拒答。结果在恢复库重放相等，没有导入字段或写入EDA。

配置为4096上下文、输出上限700、2线程、GPU0、temp0，命令请求seed42但日志采样器为4294967295，不能声称固定seed复现。模型与全量测试同时运行，时间不用于性能比较。两份任务是已见开发资料，适配器候选作为对照也不是独立人工标签。这次失败不能外推所有模型或全部手册；它足以否定当前模型/输入方案已具备可靠引脚识别能力。ADI段落式说明仍未支持。

看到上述失败后，又仅撤除运行时 `-jf` 约束，保持提示、输入和模型设置，执行两次适应性开发对照。TI诊断仍为0支持/8冲突/1未解决；ST输出额外26个未请求字段，去尾标后仍被Schema拒绝，未擅自裁剪。该对照未改善结果，但不能据此把失败归因于唯一因素；它不是预注册实验或盲测。

Hardware Descriptions 的适配器分层、DocEDA 的结构关联、MuaLLM 的原文回查提供组织启发；具体行列比较与合同是工程实现，不是论文算法复现。BEIR 独立标签和 Lost in the Middle 位置控制实验未执行。

下游仍需精确嘉立创器件/符号/封装资产来源绑定与逐脚对照，且完整专业版宿主保存重开、四层电源、仿真及制造验收继续开放。本入口没有这些工程验证权限。
