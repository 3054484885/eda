# 模型需求候选与原话覆盖检查 v1

EDA-R66，2026-12-10，S01/E08进行中。权威边界合同为
`knowledge/schemas/wish-candidates-v1.schema.json`，Python接收端为
`scripts/wish_candidates.py`。本轮补可运行的候选检查与既有需求筛查接线，
没有关闭自由语言理解、自动选型或嘉立创专业版工程验收。

## 消费者和权威边界

模型提供`wish-candidates`对象；接收端独立读取完整用户原文，不接受模型替换原文。
Schema约束版本、字段、枚举、数值字符串和预算；关系与数量的匹配等由接收端进一步检查。
原始模型输出、原话、检查结果与既有`product-requirements-v1`投影分别保存。
Root负责合同集成，未来模型适配与需求审查消费此合同；现有组件筛查消费投影。
没有创建第二套对象/记录数据库，也没有修改原有记录或需求合同。

输出始终为`candidate-unreviewed`，`engineering_authorized=false`、`selection_decision=not-made`。
所有匹配原文的模型项进入既有消费者时仍是required/unimplemented。
投影另有一项完整原文的required/unimplemented守卫：即使模型只用一个引文覆盖全文，
其中的条件、否定或功能仍可能没有被正确解释。该守卫目前没有自动解除入口。
这条投影验证候选不会被现有筛查器误放行，不代表已经提供有效选型需求。

## 合同表达

| assertion.kind | 表达内容 | 仍需审查 |
| --- | --- | --- |
| quantity | exact、upper-bound、lower-bound、closed-range、one-of；参数、数值串、单位、工况 | 用户意图角色、量词、边界方向、备选关系及工况适用性 |
| dimensions | 两或三轴，每轴名称、长度和单位；未明确轴名为unspecified | 轴朝向、矩形包络、实际板框与结构约束 |
| intent | require、forbid或unknown及说明 | 否定范围、完整功能、可测指标 |
| lock | 原文实体子串和position等属性 | 专业版工程UUID、基线版本、实际保锁与变更影响 |
| unresolved | 未知、不能解释或需要澄清的内容 | 补证后新修订；未知不得转0 |

quantity的参数枚举覆盖输入/输出/器件供电电压、输出电流、成本和层数；电压/电流单位沿用
V/mV/uV/A/mA/uA，成本为CNY，层数为count。其他参数须先用intent或unresolved保留原话，
不能临时发明参数名。数值只接收不超过64字符的非负普通十进制字符串。
one-of至少两个不同字符串表示；`5`和`5.0`是否数值等价尚未检查，不能声称已验证数值互异。
多币种、负电源、容差和科学计数法不在本候选合同的quantity支持范围。

工况保留原文quote、continuous/peak/other/unknown与可空duration；持续时间支持s/ms/us。
连续2A、峰值3A持续10ms应表达为两条主张；不能合并成2~3A区间。
空conditions仅表示未提供结构化条件，不能据此推断无工况限制。

## 检查的实际范围

1. 严格JSON拒绝重复键、非法尾标、额外字段、枚举漂移和重复claim ID；最多24项主张、24个问题。
2. 引文按完整原文匹配所有位置，只有唯一匹配提供唯一锚点；重复和重叠匹配全部保留，禁止选第一个。
3. 坐标是Unicode码点、零起点、右端开区间；不是宿主JavaScript的UTF-16偏移。
4. 报告未覆盖的连续原文；纯空白/标点残余不单列，但完整原文仍在守卫中。
5. 检查参数/单位、关系/数量、层数整数表示、条件引文是否属于主张、锁实体子串和重复轴名。
6. 对支持的电压/电流exact或closed-range调用既有C++20内核，核验数值区间；运行失败向上报错。
7. 所有主张的`semantic_state`仍为not-evaluated。没有角色/否定/时序蕴含证明、通用冲突求解或物理锁验证。

`quote_coverage=no-content-residuals`只表示所匹配引文覆盖了非标点内容，既不是语义完整性
也不是正确性。表示错误只写诊断，不静默改正模型值；需要使用原文及后续模型/审查形成新候选。

## 运行

在D盘检出根目录的无profile PowerShell执行；response-file须为严格候选JSON，原文不是指令。

```powershell
. ./scripts/project-env.ps1
python scripts/wish_candidates.py --wish-file D:/your-case/wish.txt --response-file D:/your-case/response.json --requirements-id power-draft-1 --kernel .runtime/range-k1-kernel/build/eda_range_cli.exe --output-dir D:/your-case/candidate-output
```

输出目录必须不存在、父目录已存在且解析后位于D盘。成功生成source.txt、response.json、
inspection.json、requirements.json，前两份保留输入字节。检查失败不创建输出目录；写入阶段
发生磁盘等故障时可能留下不完整新目录，本轮没有实现目录事务发布。完整source及response指纹
在inspection中，模型/运行器/提示/采样的绑定由本轮实验记录承担；尚无生产模型运行器接口。

requirements.json可通过现有`component_screen.import_requirements`导入，按现有入口重建索引并doctor。
该兼容入口仍是root-only的调用者声明，投影不携带模型运行或候选报告父链；完整原话与未实现项
可以消费，不等于模型来源已贯通。后续必须新增显式派生需求合同及消费者版本分派，不能删除
现有`derived_from is None`检查来伪装兼容，也不能将备选/单侧界限强制转换成v1双端区间。
当前完整typed候选报告没有专用不可变入库/恢复重放入口；不要把普通输出目录宣称为新的权威库。
恢复实验覆盖的是现有需求投影、合成资料及筛查，不包含自动恢复整次模型运行。

## 实际开发验证及残留

本轮继续使用R65固定Qwen3-0.6B Q8_0/llama.cpp CPU资产，在新提示与新合同上重跑已有样例B。
这是已见开发题，8192上下文、2400最大生成token等配置也变更；不能与R65作受控效果或速度比较。
推理期间整仓测试也在运行，CPU资源竞争未隔离；本次计时不是性能基准。
模型约40.888秒退出0，诊断脚本只剥离已核对的`[end of text]`尾标，保留原始stdout，
生成严格response.json再交给正式接收端。接收端本身拒绝带尾标的原始stdout。

实际输出仍将备选电压写成supply_voltage双值上限，将连续与峰值合并，并把四层板写成毫米尺寸。
前两项触发relation-arity-mismatch；原文“输出可以”和“不要并联两路”成为残余。
四层板误释、duration挂在continuous上以及模型不必要的澄清问题没有被当前规则判为语义错误。
全部候选仍待审，不能声称模型理解改善。实际需求投影进入合成池后两项均needs-evidence、shortlist为空；
备份恢复与重建/doctor后结果一致，44个objects/records文件指纹相等。

论文关联仍是DocEDA对来源/表示/检查分层的启发；不是其算法复现。MuaLLM检索、BEIR独立标签、
Lost in the Middle位置扰动和厂商专用解析本轮均未执行。合同、路径和发布规则属于工程决定。
