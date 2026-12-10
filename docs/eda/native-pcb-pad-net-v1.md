# 原生 PCB 删除记录与焊盘网络声明

EDA-R97，2026-12-10。显式 `native-static-archive-v3` 承接 R96 历史双层 SHTC3 PCB 的读取失败。旧 v2 与既有消费者不自动升级。

## 表示与使用

静态归档 v3 保留唯一身份记录中的空载荷，表示为 `payload:null`、`payload_state:empty`，包含原行、物理行号和 UTF-8 字节定位；字面 JSON `null` 仍非法。DOCHEAD/META 空载荷、重复原始或规范化身份、协作控制、文档删除、pending/revoke 历史仍拒绝。没有通过删除原始行获得成功，也没有实现通用日志回放。计数区分全部记录、对象、墓碑与非空对象。输入预算及 Unicode17 规范表沿用 [v2](native-static-archive-v2.md)。

`inspectNativePcbPadNets` 消费原文和精确 PCB UUID，仅读取选中文档的 COMPONENT、ATTR 与 PAD_NET。输出 `schema_version:1`、`kind:jlceda-native-pcb-pad-net-inventory`。PAD_NET 的数组字符串身份按四段准确解码，保留原始键、器件 ID、焊盘编号和封装局部 ID；不按标点分割、不转换数字、不拼猜引脚。相同解码键但不同原始字符串保留并标歧义，不能以后到记录覆盖。

缺失、null、空网络名、非法类型、空局部焊盘 ID、缺失活器件分别报告；空载荷声明标 deleted，不转成 NC。原始载荷和属性完整保留，不解析表达式、不填继承默认值。`unresolved_declarations=0` 仅说明已出现声明没有本合同列出的缺口，不证明焊盘覆盖完整、封装适用性或铜线导通。

```powershell
. .\scripts\project-env.ps1
npm --prefix adapters/jlceda run build
node adapters/jlceda/build/native-static-archive-v3-cli.js --input D:/path/source.epcb2 --output D:/path/static-v3.json
node adapters/jlceda/build/native-pcb-pad-nets-cli.js --input D:/path/source.epcb2 --pcb-uuid <exact-id> --output D:/path/pad-nets.json
.\.venv\Scripts\python.exe -O scripts/verify_jlceda_native_static_v3.py --report D:/path/static-v3.json
.\.venv\Scripts\python.exe -O scripts/verify_jlceda_native_pcb_pad_nets.py --source D:/path/source.epcb2 --report D:/path/pad-nets.json
```

两个 TS CLI 限制真实输入及输出父目录在 D 盘，有界读取严格 UTF-8，拒绝覆盖已有输出。Python 为独立原文重建校验器，不能仅凭输出结构或哈希判断语义正确性。Python路径应由调用者按项目规则显式放在D盘。

## 实际实验与边界

同一 R96 不可变 PCB 成员字节 SHA-256 `471c8aa2f26724396a8d79a7edd8da2375426b3dfcf957df8149d8144bcae80b`，132313 字节。v3 读取10文档、535记录、525对象、3墓碑、522非空对象。选中PCB包含4组件、11条非空PAD_NET声明，本合同未解决声明数为0；三个删除记录为NET、RULE_SELECTOR、LINE。Python优化模式独立重建已实际核对。原始报告及来源许可 unknown，留在私有D盘。

静态记录与显式网络声明仍不能证明铜连通、pin-pad映射、SCH-PCB同步、DRC/DFM、仿真或正常宿主保存重开。后续需同源网表和封装资产对照；用户正式四层电源案例尚未确定。此次不操作宿主、不生成制造文件。

格式依据为本地固定版本官方格式资料的删除节、`t-pad-net-wire.json` 及其数组身份说明；其来源固定提交见 [R78格式来源](../development/evidence/eda-r78-native-protocol.json)，本地 schema SHA-256 为 `f16c4ad45253cb43e93cf64ccb1d772a75af16fb585104fcdae426c2289f2ffa`。本轮在线原文请求未返回可读内容，未声称实时确认新版格式。DocEDA/Hardware Descriptions 只提供原始证据与派生表示分离的动机；协议支持和失败策略是工程决定，不是论文算法复现或AI准确率实验。
