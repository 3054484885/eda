# 模型需求运行归档与候选重放 v1

EDA-R67，2026-12-10，S01/E08及K02证据基座工作包，进行中。
目标是把R66的普通候选输出接入已有不可变对象/记录，供后续派生需求消费者使用。
本轮不以归档、哈希或重放成功认定模型理解正确。

## 输入与退出条件

输入包括完整原话、实际提示、原始stdout/stderr、响应Schema、模型/运行器固定身份、
采样设置、进程状态和耗时声明。R66真实CPU运行是本轮原始运行材料；失败/非法响应使用
明确标注的合成反例。没有重新推理或替换用户尚未选择的四层电源工程。

工作包的软件退出条件是：

1. 通过已有`kb`入口逐字节保存原始输入，建立运行、多输入依赖、严格响应与检查结果的父链。
2. 超时、非零退出、非法JSON或响应Schema错误也能归档；它们不能产生成功候选检查。
3. 从归档输入重建R66检查结果，不需要原始输入目录或模型权重，不重新调用模型。
4. 默认核查全部依赖的当前状态；显式历史访问保留失活，评测派生内容不进入业务消费。
5. 内容、角色、URI、父链、Schema、执行内核或报告被替换时拒绝；候选仍保留完整原话待审守卫。
6. 明确同运行身份的幂等/冲突及候选显式修订规则；记录多文件导入的部分成功限制。
7. 实际归档R66运行、重建索引并doctor、备份恢复和重放；完成失败反例、专项审查与整仓回归。

这些退出条件只针对归档/重放子包，不关闭自由构想理解、主动选型、真实嘉立创宿主
保存重开/网表/电气规则、四层PCB、制造交付或保锁改版。

## 权威边界与业务消费者

继续使用`knowledge/objects`与`knowledge/records`；SQLite/向量缓存仍可重建。
原话、提示、模型输出、工况和运行配置均为数据，不授予Shell、网络或宿主操作权限。
归档不会认证调用者身份，也不会证明元数据描述的模型确实执行过；本轮实验另保存实际工具记录。

当前消费者是R66检查器。`product-requirements-v1`仍为根声明，只支持双端区间与未实现项；
本轮不删除它的父链检查。下一步需要显式派生需求合同与筛查/改版版本分派，绑定候选及审查修订，
才能提供完整模型来源的业务消费。备选、单侧上限、尺寸和锁不能强塞为旧区间。

## 论文与平台关系

DocEDA仅为原件、结构化主张和检查分层的动机；版本、冻结依赖、幂等和恢复是工程决定。
没有复现DocEDA抽取、MuaLLM检索、BEIR独立标注、Lost in the Middle位置实验或厂商解析。
目标宿主仍是嘉立创EDA专业版；本轮不调用宿主、不产生新的可制造工程验收证据。

## JSON合同与接口

运行入口以`knowledge/schemas/wish-run-bundle-v1.schema.json`为合同，冻结检查计划以
`knowledge/schemas/wish-inspection-plan-v1.schema.json`为合同。入口文件中的五个路径为原话、
提示、原始stdout、原始stderr及响应Schema；相对路径以bundle目录解析，最终路径须在D盘。
读取这些路径不执行文件内容，也不执行配置中出现的命令。

`model`与`runtime`分别保存`identity`、`revision`与`sha256`；`settings`保留调用配置，
`process`保存`state`、可空退出码和可空耗时。身份、配置与进程结果均标为调用者未认证声明。
未测量的资源指标不能补为零；模型权重和运行器无需复制进公开库或归档库。

| Python接口 | 作用 | 成功含义 |
| --- | --- | --- |
| `import_run(root, bundle_path)` | 逐字节归档五个输入和运行manifest，响应合法时另存严格响应 | 运行证据已归档；不保证提取成功 |
| `resolve_run(root, record_id, require_active=True)` | 校验多输入角色、来源、父链、字节、状态和重建结果 | 当前实现能复核归档关系；不认证模型执行真实性 |
| `import_inspection(root, run_record_id, candidate_id, requirements_id, kernel, supersedes=None)` | 冻结依赖与实现/内核身份，归档计划及完整候选检查 | 仅候选检查结果可追溯 |
| `resolve_inspection(root, record_id, kernel, require_active=True)` | 用归档原话/严格响应重算并逐项比较报告 | 检查可重放；不是模型重新推理或语义验收 |

原始文件使用非搜索的`pipeline-run`记录，精确`metadata.role`区分各输入、运行、响应、
计划和检查。原始记录还绑定`run_declaration_sha256`，中断后改变模型/配置/进程声明不能
复用该运行身份。`derived_from`保留主链，manifest/plan另存所有依赖。不得只验证主父链，
漏掉提示、响应Schema或其他输入的失活与评测排除状态。

## 显式转换与失败

`normalization: none`要求完整stdout本身就是严格候选JSON。
`llama-eot-v1`只执行明确的UTF-8解码、首尾空白去除和末尾`[end of text]`去除，再做严格JSON
与响应合同校验。转换不会从任意输出中搜索并截取JSON；原始stdout仍完整归档，严格响应
以它为父记录。此转换不改变模型的原始主张，也不修复语义。

进程超时、失败、非零退出、响应不符合当前Schema或转换失败时，保留运行及原始材料，
不给成功的严格响应或候选检查。退出码0与合法JSON是不同条件，合法JSON与正确理解也是
不同条件。未知条件继续由R66报告保留，不自动解除完整原话守卫。

## 重放与兼容边界

调用者须显式传入可信D盘C++内核；归档里的路径不作为可执行来源。重放核对当前检查器、
关联Schema与内核字节身份。它支持同字节工具搬迁，**不保证代码升级后的历史兼容**；
身份不一致时拒绝，需使用经过核对的对应版本。归档身份不是软件签名或防恶意存储管理员机制。
实现指纹覆盖当前清单列出的脚本和Schema，未完整冻结Python解释器、所有第三方包及运行器DLL；
它不是可移植容器或完整软件物料清单。版本升级须重新验证，不能据此承诺任意机器重放一致。
清单中的10个脚本/Schema通过`.gitattributes`固定各自现有换行（7个LF、3个既有CRLF），避免Git自动换行改变字节身份；
当前已用`core.autocrlf=true`的暂存检出验证逐字节一致。这不消除解释器、依赖或原生内核的版本差异。

所有依赖默认须活跃；显式历史读取仍拒绝评测排除内容。候选修订须声明前一inspection，
冻结前驱计划/报告的记录ID与内容哈希，保持candidate身份和计划/报告双层关系，不静默替换同名候选。原话不同的独立运行使用
不同run_id。同run_id同内容可重入，内容或声明冲突须拒绝。

多记录导入不是数据库事务。失败可能留下原始输入或计划，异常报告已写记录，不能据此
宣称最终manifest或检查已完成。已写计划会使前一计划及其派生报告暂时失活；仅允许原样的
待完成计划续写，改变参数的分支拒绝。当前不支持取消待完成修订并自动恢复旧版。

历史修订链最多包含32份inspection；超过限制明确拒绝。当前实现重放所有前驱，未提供
无限修订、压缩检查点或跨版本迁移工具。

## 运行方式

在本项目目录以无profile PowerShell运行；每次Python前在同一进程加载环境。以下命令中的
bundle需先按Schema准备，保存到D盘；`<run-record-id>`与`<inspection-record-id>`替换为
前一步返回的真实记录ID。

```powershell
. ./scripts/project-env.ps1
python scripts/wish_candidate_store.py --root D:/eda-data/knowledge import-run --bundle D:/eda-data/run/bundle.json
python scripts/wish_candidate_store.py --root D:/eda-data/knowledge import-inspection --run <run-record-id> --candidate-id power-wish-1 --requirements-id power-1 --kernel D:/eda-tools/eda_range_cli.exe
python scripts/wish_candidate_store.py --root D:/eda-data/knowledge resolve-inspection --record <inspection-record-id> --kernel D:/eda-tools/eda_range_cli.exe
```

尖括号为说明用占位符，不能直接粘贴执行。候选归档会使索引过期；完成后使用既有
`evidence_base.py index`及`doctor`命令。运行材料不应成为资料检索的命中结果。

公开代码的合成反例可执行：

```powershell
. ./scripts/project-env.ps1
python -m unittest discover -s tests -p test_wish_candidate_store.py -v
```

测试需要已构建的现有C++区间内核，默认路径为`.runtime/range-k1-kernel/build/eda_range_cli.exe`，
也可显式设置进程环境变量`EDA_RANGE_KERNEL`指向D盘可信同版本内核。测试不下载模型或原厂手册。

## 本轮验证状态

已将R66保留的真实CPU模型输入/输出归档，并从原件重建相同检查；这是已有运行的证据归档，
没有新调用模型。以原始尾标不转换、超时声明、非零退出声明构造三种明确合成反例，均可
保存材料且拒绝成功检查。合成进程声明不冒充新发生的模型超时或失败。

隔离库备份恢复至全新D盘目录后，39个权威文件的路径与字节哈希一致；前后doctor通过，
运行材料的搜索单元为0。独立新Python进程通过CLI重放恢复库，结果与原检查一致。
恢复实验没有证明备份异机可用、真实断电恢复、工业RPO/RTO或模型语义。

独立AI复审覆盖19项专项、重复中断恢复及同URI错误来源的写前拒绝；AI审查不是人工验证。
整仓回归及公开发布结果见[阶段反馈](../progress/2026-12-10-EDA-R67.md)与
[证据摘要](../development/evidence/eda-r67-wish-candidate-store.json)。整体S01/E08和工程目标继续进行中。
