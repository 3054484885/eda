# 显式电源条款到需求候选

EDA-R64，状态：进行中。目标消费者为 `component_screen.py` 的既有
`product-requirements-v1` 入口，属于 S01 产品意图处理的前置实现。
本轮没有生成模型调用，不完成自由语言理解、产品架构或自主器件选型。

`scripts/wish_intake.py` 接收 UTF-8 用户原文，输出原文、条款偏移与处理原因的
`draft.json`，以及可直接导入现有基座的 `requirements.json`。两者为候选导出文件，
尚未导入的文件不是基座权威记录。既有导入器负责不可变记录和原文保存，未建立第二套存储。
诊断草稿偏移使用 Unicode 码点、左闭右开；TS 界面不能直接当 UTF-16 偏移使用。

## 当前明确语法

以中文/英文分号或换行划分条款。仅整条匹配以下标签和闭区间：

| 标签 | 参数名 | 维度 |
| --- | --- | --- |
| 输入电压 | input_voltage | V |
| 输出电压 | output_voltage | V |
| 输出电流 | output_current | A |
| 器件供电电压 | supply_voltage | V |

允许冒号、空白、非负十进制，范围连接词 `~`、`～`、`至`、`到`。
单位支持 V/mV/uV/A/mA/uA；左端未写单位时继承右端。例如
`输入电压：9000mV至24V；输出电流0～3A`。
`输入电压` 不映射为器件 `supply_voltage`：模块输入与具体器件供电的适用性必须另建证据。
正负压、多输出、精度、单点额定值、效率/瞬态/纹波/温度、成本/结构/层数等尚未解释。

每个非空条款必产生一个 required 项。未支持的条款保留完整原文为
`unimplemented`，使既有筛查器保留证据缺口并阻止 shortlist 放行。
否定、限定语、备选、逗号连接的组合不做局部截取；同参数多条范围全部扣留，
即使两条看起来一致，也不擅自选择、合并或假定同一端口。
条件保持 `{}`，不推定25℃、满载或常温；现有带条件的证据不会因此自动匹配。
数值区间由现有 C++20 内核验证，逆序/非法范围转为未实现；工具缺失、执行失败直接报错。

4096码点、32条上限超出直接拒绝，不截断。输出目录必须为 D 盘下全新目录；
已有目录拒绝覆盖。写入故障可能保留部分诊断文件，失败不表示已导入或已完成。
条款文本仅作数据，不执行其出现的命令、URL或工具指令。

## 运行与消费者

在 `D:/gptwork/eda-core/eda` 的无 profile PowerShell 中：

```powershell
. ./scripts/project-env.ps1
python scripts/wish_intake.py --wish-file D:/cases/power-wish.txt --requirements-id power-wish-1 --kernel D:/gptwork/eda-core/eda/.runtime/range-k1-kernel/build/eda_range_cli.exe --output-dir D:/cases/power-wish-1
python scripts/component_screen.py --root D:/cases/knowledge --kernel D:/gptwork/eda-core/eda/.runtime/range-k1-kernel/build/eda_range_cli.exe import-requirements --file D:/cases/power-wish-1/requirements.json
```

目录和输入文件需先存在。导入返回 record_id 后，使用既有 build/import/resolve
流程筛查及重放；修改基座后按基座文档重建索引并 doctor。
测试 `test_wish_intake.py` 使用明确的合成器件/PDF证据消费此接口；不是实际电源选型。

## 论文、平台与下一验收

原话、解释候选与数值验证分离借鉴 DocEDA 的分层表示动机；范围规则、语言分工和
保守扣留是工程决定，五篇论文没有证明此解析器的准确性。MuaLLM检索、BEIR独立标签、
Lost in the Middle模型上下文及Hardware Descriptions厂商解析算法本轮均未运行。

目标仍为嘉立创EDA专业版：需求进入既有ENET/模块证据筛查链，而非新建EDA。
本轮不调用宿主、不生成原理图或PCB、不通过ERC/DRC，也未解决正常宿主的D盘写入隔离。
下一步需要模型候选接入、逐条覆盖/冲突核验、工况与模块适用性，再以真实四层电源工程
验证需求到器件/模块和工程回读；当前显式语法不能代替这些原验收条件。
