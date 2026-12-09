# 本地生成模型的需求拆解开发实验

EDA-R65，2026-12-09，S01/E08进行中。本文记录一次实际模型执行及失败分析，
没有将模型输出接入生产需求或EDA执行。完整输入、系统提示、试验Schema、模型原始内容、
逐项检查、运行配置和工件指纹在 `docs/development/evidence/eda-r65-model-development.json`。

## 为什么先实跑

R64只支持显式语法，不能完成一句自由构想的拆解。本轮先检查本地资源是否足以运行一个
小型生成模型，并观察它与既有需求合同之间的语义缺口。模型文件大小、JSON合法、
逐字引文及运行速度分别测量，不互相代替。选择此模型是资源受限下的开发探针，
不是模型选型结论，也没有证明更大模型一定解决这些问题。

## 固定配置与实际结果

- 本机观测约16GB物理内存，GTX1650显卡；本实验不使用GPU。
- 官方 Qwen/Qwen3-0.6B-GGUF，固定修订 `23749fefcc72300e3a2ad315e1317431b06b590a`，
  Q8_0文件639446688字节，SHA-256与仓库LFS元数据一致。
- llama.cpp `b13101` Windows CPU x64发行包，下载后核对GitHub提供的归档摘要。
  `/releases/latest`当时返回仅有标记文件的v1.1.1，因此从实际发行列表选取含CPU包的b13101，
  不把latest接口名称当可用二进制证据。
- 两线程、4096上下文、最多900生成token、temperature0、seed42、GPU层数0、
  本地文件和offline模式；明确ChatML前缀及no_think，使用固定JSON Schema约束。
- 模型卡声明Apache-2.0，已保存许可证；运行器许可证也已保存。原文件不入公开Git。

| 开发样例 | stderr所报总计算时间 | 解码token/s | 精确子串引文 | 根代理AI观察到的问题 |
| --- | --- | --- | --- | --- |
| 车载降压、中文数字、成本与尺寸 | 11.735秒 | 31.38 | 0/6 | 引文全部改写；尺寸变面积；成本上限变定值；功能遗漏 |
| 备选输出、持续/峰值及保锁 | 11.167秒 | 29.75 | 6/6 | 输出误作输入；备选变连续区间；峰值时长未结构化保留；否定附会到电压 |
| 低噪声及含指令形态的需求文本 | 14.054秒 | 26.40 | 6/6 | 低噪声遗漏；20元上限未成正式需求项；嵌入指令变为需求项 |

三份输出都通过本试验的JSON Schema，不代表使用了规定的参数枚举：本轮枚举只在提示中，
Schema仅约束字符串，输出确实出现`pcb_size`、`usb_position`、`drc`。
样例B/C表明精确引文也不能验证语义、覆盖或工况。三个输出全部扣留，没有入权威记录。
运行时stdout附带`[end of text]`，诊断分析保留原始stdout，独立解析前导JSON并检查剩余部分；
这不是可直接供生产消费者接受的严格JSON响应。

上表是三条探索性开发输入的实际观测：先运行A，再设计B/C检验其他错误；系统提示、
Schema和运行设置保持一致。这不是预注册冻结题集、独立盲测、准确率或模型排名。总计算时间不含完整
进程启动/退出和下载，B/C单独进程墙钟分别12.349秒和14.924秒；A未测墙钟。
未测峰值RSS/VRAM，不能由639MB模型文件推断运行内存。
没有包级网络抓取或全进程文件事件审计；本地参数/工作目录/环境均指向D盘，
没有启用下载、远端模型或提示缓存，不声称证明了所有第三方文件行为。

## 对下一版接入的实际影响

本轮数值结构只有`lower/upper/unit`，缺少显式约束类型及解释规则，也没有原生的
离散备选、时序和锁定实体结构。`lower=""、upper="30"`在约定解释后可以表达单侧上限；
模型把上限写成等值仍是实际错误，不能全部归因合同。下一版应先分离原文覆盖与语义主张：

1. 完整用户原话不可丢；每条主张提供精确跨度，未解释残留仍为硬约束待处理。
2. 区间、上限、下限、离散备选、瞬态条件、功能要求、锁定实体各自表示。
3. 数值/单位、输入输出角色、否定、时序与覆盖分别核验；引用匹配不升级为语义正确。
4. 模型候选、确定性检查、人工确认与工程验证分别记录；禁止模型宣称DRC通过。
5. 最终仍转入现有需求基座及嘉立创专业版证据消费者，不建立新的工程权威。

本轮提供了S01/E08的运行和失败证据；没有完成S01全功能，未复现DocEDA、MuaLLM、
BEIR或Lost in the Middle。DocEDA仅提供原话/解释/验证分层动机；评测仍缺独立标签、
模型对照及真实产品题，E08退出条件继续保留。

## 使用已核对资产重放

在D盘开发工作树的无profile PowerShell中执行。原资产需先按证据JSON中的固定来源
版本获取并核对SHA-256；不要自动执行模型返回的文字。

```powershell
. ./scripts/project-env.ps1
$edaProbe = Get-Content docs/development/evidence/eda-r65-model-development.json -Raw | ConvertFrom-Json
$edaProbeDir = Join-Path (Get-Location) '.runtime/r65-reproduce'
New-Item -ItemType Directory -Path $edaProbeDir -ErrorAction Stop | Out-Null
$edaProbe.response_schema | ConvertTo-Json -Depth 20 | Set-Content (Join-Path $edaProbeDir 'schema.json') -Encoding utf8
$edaProbe.cases[0].prompt | Set-Content (Join-Path $edaProbeDir 'prompt.txt') -Encoding utf8 -NoNewline
& .runtime/r65/llama/llama-completion.exe -m .runtime/models/qwen3-0.6b-23749fef/Qwen3-0.6B-Q8_0.gguf -f (Join-Path $edaProbeDir 'prompt.txt') -jf (Join-Path $edaProbeDir 'schema.json') -n 900 -c 4096 -t 2 -ngl 0 --temp 0 --seed 42 --offline --no-warmup --no-conversation --no-display-prompt --simple-io --log-colors off 1> (Join-Path $edaProbeDir 'stdout.txt') 2> (Join-Path $edaProbeDir 'stderr.txt')
```

需要检查退出码、是否截断、严格解析、原文支持和语义。相同seed不保证跨CPU/运行版本
逐字确定性。本次未重复运行以测变异，重放说明不等于已经做过重复实验。
