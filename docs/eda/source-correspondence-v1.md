# 原理图与PCB源身份、模板引脚及焊盘候选

日期：2026-12-12。状态：M2/M4进行中，仅离线源观察。

## 目的与入口

在完整文件夹工程绑定之后，保留原理图实例、符号子部件/引脚、PCB实例、封装焊盘与网络声明的来源，形成后续开源模块理解和迁移的输入。当前不生成EDA设计，也不建立原理图导线拓扑。

从已加载项目环境的D盘PowerShell运行：

```powershell
. ./scripts/project-env.ps1
npm --prefix adapters/jlceda run build
node adapters/jlceda/build/source-project-cli.js --manifest D:/project/design.eprj3 --output D:/reports/new.json --analysis correspondence
```

沿用工程CLI完整库存、两次字节对比、D盘边界、符号链接拒绝及输出独占创建。报告只接受进程内observeProject结果，不把任意外部报告当可信观测输入。报告包含原工程观察，可包含私有设计信息，默认仅保留本地。

## 单板焊盘声明诊断

持有清单明确归板的唯一 PCB、完整工程目录及该 PCB 的已知 SHA-256 时，可单独读取 PCB 的模板焊盘与 `PAD_NET`。先按上节加载环境和构建。输出目录须已存在且位于工程外，输出文件须不存在。

```powershell
node adapters/jlceda/build/source-project-cli.js --manifest D:/project/design.eprj3 `
  --output D:/reports/pcb-pads.json --analysis pcb-pad-declarations `
  --pcb-path pcb/Board.epcb2 --pcb-sha256 <已知小写SHA256>
```

将示例中的路径与摘要替换为实际值。该入口只为明确指定的一个 PCB 支持 40 MiB 和 250,000 条非空记录。普通解析仍使用 16 MiB 和 100,000 条记录。两次读取发现文件或成员变化时停止。

查看 `summary.states`，再沿实例、原始声明与模板 `line` 回查。精确引用只说明原始封装的局部焊盘 ID 与字符串编号相符。缺少直接封装时保持 `unknown-footprint`。报告保留空网声明，物理映射和同次保存的网表仍须独立核对。完整输出可能包含网名，仅留在获准的机器。只查 H610 结果时，在 GitHub 搜索 `M4.1-N1-H610-PAD-DIAGNOSTIC`，无需保留或下载完整报告。

## 数据规则

- 实例身份提取ATTR及内嵌attrs两个来源；没有证据支持优先级，重复主张即歧义，即使字符串相同也不自动归并。missing/null/空串/非字符串保留原值，不能充当身份。
- 使用显式board和Unique ID组织原理图与PCB候选，位号仅作比较。跨板不匹配；重复身份保留全部成员，不猜是多部件或多通道。不自动选择第一项。
- 库仅在当前文件内按精确UUID及文档类型定位。原理图必须用实例partId匹配PART，再读取属于该PART的PIN；其他部件和孤立PIN单独列出，不丢弃。
- Pin Number、Pin Name、Pin Type分别保留原始ATTR。Undefined不改成已知电气角色。PAD.num保留字符串，01不等于1。每项包含路径、内容SHA256、文档UUID、原始行、图元ID和字段定位。
- DEVICE的META与实例值分别保留，实例Footprint=null不自动继承器件库默认值。封装缺失、错类型、引用不存在分别报告。
- PAD_NET同时核对组件、局部焊盘ID和精确号码。空net_name是空声明，不能当NC；同名网络不证明铜连续。PRIMITIVE完整保留，未应用到模板；实例旋转/镜像、覆盖、pinSwap不能假定没有。
- 数字相等最多形成number-equality-candidate；重复数字形成ambiguous，单侧存在形成pin-only/pad-only。尚未检查器件pin-pad映射、交换、实际实例几何和原理图网络，因此不能将候选当工程映射。
- 最多2048个组件和200000个实例展开库原子，超限拒绝整次分析，不截断成部分成功。原工程CLI的文件/字节限制继续适用。

## 本地观测与失败测试

历史SHTC3样例实跑：6文件、9实例（5原理图含图框、4PCB），4个身份候选、11个号码候选，1个实例缺少可用身份。11个PAD_NET均有精确模板引用；原理图实例封装为null，所以4组封装比较仍为unknown。全部6原件SHA256复查不变。

私有输出：`.runtime/source-correspondence-20261212/observation.json`，不随Git发布。该样例为开发材料，不能算独立评测、四层电源验收或正确电路金标准。

合成失败测试覆盖：缺身份/空值/数值、两种属性来源重复、同UID多实例、跨板碰撞、未知PART/错误库类型、孤立和其他PART引脚、前导零、重复焊盘号、PAD_NET局部ID缺失/号码冲突、展开上限、原件/项目观察不变及真实CLI输出。合成片段只是解析器夹具，不是交付的EDA格式设计。

## 架构与研究边界

服务M2原工程理解与M4模块复用，继续向可编辑原理图/PCB生成推进。本轮是来源与身份工程实现；DocEDA的图像拓扑理解、MuaLLM的检索收益及完整模块设计效果仍需各自实验，不能据本轮候选或单元测试宣称论文复现成功。

后续必须核对官方器件映射和真实宿主网表、实例覆盖及坐标语义，再将有证据模块交给生成接口。保存、重载、逐脚与几何对账、ERC/DRC、制造和四层案例验收继续待执行。
