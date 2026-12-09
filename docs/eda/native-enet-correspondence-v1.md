# 原生原理图与 ENET 候选对照 v1

日期：2026-12-10。此接口是嘉立创 EDA 专业版静态来源对照，不是工程同步认证或可复用模块验收。

实现入口为 `adapters/jlceda/src/native-enet-correspondence.ts` 的 `compareNativeEnet`，合同为同一 TypeScript 构建中的导出接口。它从两份原始文本重新运行原生库存 v2 和 ENET v2 解析，保存各自 SHA-256、原生定位与 ENET JSON pointer，不接受调用方缓存库存替代原文。

按完整位号逐字比较；只有两边各一个元件时才产生唯一位号候选。重复位号扣留引脚对照，缺失身份和单侧对象仍保存。唯一位号还要求原生符号已解析且 `symbol_doc_type === 2`，才比较脚号；图框、未知类型和未解析符号保留在元件行，`pin_comparison_state` 标为 `withheld-native-symbol`。

脚号按字符串精确比较，`01` 与 `1` 不合并；重复编号保存全部候选并标为歧义。原生缺失编号另存，空脚名保留 unknown，不由另一源填充。原生实例的断开声明为 yes、ENET 同脚网名非空时记录冲突；这不是最终有效 NC 求值。空网不表示有意不连接，未解实例属性原样保留。

固定边界为 `project_synchronization: unknown`、`native_network_membership: unknown`、`engineering_verification: not-run`、`design_use: not-authorized`。唯一位号统计含所有唯一身份候选，不是合格电路器件数。零冲突不证明网络、电源工况或 PCB 正确。

编译后的只读 CLI：

```powershell
. .\scripts\project-env.ps1
node adapters/jlceda/build/native-enet-correspondence-cli.js --native D:/input/source.epru --enet D:/input/source.enet --output D:/output/new-comparison.json
```

输入和输出实际路径限定 D 盘。输入各不超过 4 MiB，拒绝坏 UTF-8；输出使用排他创建，不覆盖已有文件。它不调用宿主，也不修改权威基座。全量报告与真实原件保留在本地 runtime，公开摘要见本轮 evidence。

当前消费者为对照 CLI 与研发回放；现有 v1 模块/原理图生成入口尚未消费该新接口。下一步需要显式绑定同工程双来源、许可与修订，接入既有不可变记录和模块适用性检查；不得把本报告强转为通过标志。

DocEDA 和 Hardware Descriptions 仅启发结构/来源分离及冲突保留。本轮精确匹配与输入预算是工程决定，没有复现论文算法或新增识别准确率结论。真实回放使用 OpenBattery 研发输入，不代替用户首选四层电源案例；未执行宿主保存重开、ERC/DRC、仿真、制造或硬件验收。
