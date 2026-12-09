# DDM 引脚图开发实验与待核对身份差异

2026-12-09，EDA-R51，属于 M2/E02 的已见资料开发实验。复用 R45/R48 实现，没有新增识别器、修改存储或关闭整体研发阶段。可重复的两个区域请求、文本块选择及来源指纹见 [实验参数](../development/evidence/eda-r51-requests.json)，观测结果见 [验证摘要](../development/evidence/eda-r51-validation.json)。原始许可 PDF、完整原词、报告与备份保留在 D 盘私有运行目录。

## 实际观察

冻结的 ADI LT8609 系列 Rev. J 手册物理第 2 页中，调用者选择两个 DDM 图框：可调输出图框保留 `LT8609/LT8609A`，固定输出图框保留 `LT8609-3.3/LT8609-5`。每框得到 10 个侧边脚与编号 11 的 GND 裸焊盘候选。两者第 6 脚分别为 `FB` 和 `VOUT`，不按相同封装合并。

固定输出图框标签与同份手册参数段存在字面差异：第 4 页 p4-text20/p4-text48 使用 `LT8609A-3.3`，第 5 页 p5-text37 使用 `LT8609A-3.3/LT8609A-5`；订货表也有带 A 的完整固定输出代码。现有证据没有消除这个差异，不能擅自补 A、断言原厂笔误或建立别名，更不能据此将订货号绑定到电气脚位图。

这些位置是原结构块锚点，不是独立人审结论。精确文字来源、坐标及关联记录见验证摘要；源 PDF 字节和结构记录仍为权威。

## 重复实验

在无 profile PowerShell、仓库根目录加载环境后，使用已有 CLI；将 STORE 和 STRUCTURE 替换为包含同一冻结源及 v2 结构的 D 盘知识库和结构记录 ID：

```powershell
. ./scripts/project-env.ps1
python scripts/native_pinout.py --root D:/data/store derive --structure STRUCTURE_ID --request D:/data/adjustable-pinout.json
python scripts/pinout_scope.py --root D:/data/store derive --pinout PINOUT_RECORD_ID --request D:/data/adjustable-scope.json
python scripts/pinout_scope.py --root D:/data/store query --record SCOPE_RECORD_ID --number 6 --out D:/data/new-pin6.json
```

从实验参数中分别取每个 case 的 `pinout_request` 和 `scope_request` 写为请求文件；两者分别符合已有 R45/R48 合同。程序不执行参数文件内的命令，也不自动寻找图框。模型配置为无模型；裁剪、编号列、块 ID 和预期差异均由开发者选择。

本次实际运行生成两个候选报告，重建索引与 doctor 通过；执行真实备份和全新目录恢复，314 个对象/记录文件逐字节相同，两个报告完整重放相同，恢复库 doctor 通过，派生诊断报告没有进入资料检索。没有重跑 R50 的 636 项全量测试，本次没有生产行为变更。

## 下游集成入口

现有 `module_evidence.py` v2/v3 消费带字段断言的引脚表报告；R48 原生图框清单不具备同样的字段断言和精确订货适用性，不能冒充旧报告输入。下一步应显式扩展模块证据消费合同：

1. 独立接收原生图框报告 ID，完整重放父报告并保留所有来源依赖，不改写旧记录。
2. 保留器件标签、封装标题、普通脚/裸焊盘角色和未解决行；精确订货身份与图框标签比较分别呈现。
3. 标签不等、别名未证、NC/缺失差异或导出引脚不明时保留冲突/unknown；不通过字符串裁剪与后缀猜测产生兼容结论。
4. 用真实源报告与合成模块检验合同接线，并分别报告“真实文档”和“合成工程”范围；随后再接真实嘉立创工程回读。

该入口是下一工作包的设计要求，尚未实现。它仍不授权电路复用、自动连线、Footprint 生成或制造。

P1 DocEDA/P5 Hardware Descriptions 提供原文、结构、解释和厂商适配分层的研究动机。本次确定性区域配对及恢复为工程实验；没有复现论文模型、独立标签、跨厂商准确率、仿真或四层板验收。完整进度见 [R51 反馈](../progress/2026-12-09-EDA-R51.md)。
