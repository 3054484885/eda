# Native E5 来源端点回读合同 v1

状态：来源声明候选。工程门禁始终 blocked，不授权目标写入、不替代 A1 修订权威。仅消费已经完成的 native E5 运行，不启动 EDA。

固定输入为规范 D 盘 native run root 与显式 primitive ID 数组（1–512 个唯一非空 ID，单个最多 128 字符）。不接受 caller verified、外部拓扑、边界裁剪、伪造生命周期或任意 Python/JS。库函数只读；CLI 把一份结果以 CreateNew 写入该 run root 的 `native-endpoint-readback.json`，拒绝覆盖。

先固定读取 coordinator、writer/reader launch/lifecycle/probe/job/supervisor、writer final inventory、saved snapshot seal、reader archive request，以及实际 EPRO2/ENET 字节。用固定仓库 Python `build_e5_candidate_receipt.build_v2` pure 函数重新核对既有生命周期，不落第二份 v2 文件。Python 子进程继承 D 盘项目环境，不安装依赖；代码与导入路径固定，不插值数据。v2 candidate 只说明其已实现的字段/字节关系一致，不能认证生产者或 OS 修订权威。

另外核对 native Job raw stdout 与 parsed receipt、host receipt 摘要、run/PID/process creation、snapshot/root、reader project ID 与路径、engine、session/renderer/invocation 关联。将原始 renderer `frame.reply.json` 严格解析后，只允许 main process 对两件工件补入实际 SHA-256，再与 normalized payload 完整比较；分别复算文件/base64/bytes/digest。替换 ENET、跨 run 混配、漏改/伪改 frame 都拒绝。自洽伪造仍不构成认证，输出保留 `producer_authenticated=false`。

从同一 sealed project 的实际字节调用现有 `observeProjectReadOnly`、`projectScopedMultiunitEndpoints`；不改旧 page-readonly loader。通过现有 `observeRa6e2PinLocatorCandidates` 对固定 RA6E2 语料做 source PIN/PAD/PAD_NET 声明候选，并逐 selected pin 比较 ENET net。该适配器仍要求其既有冻结 inventory；其它语料明确 unsupported，不假装通用 pin-map 解析器。

输出保留全部选中脚、全部触及网络及所有外部端点，不接受调用方提供或删减边界。逐条记录 source PIN、footprint PAD、PCB PAD_NET、ENET locator、号码/名称/网络与比较状态；没有数据不能算相等、NC 或 0。另列所有 unresolved external endpoints、实例 Footprint/META 继承候选、未出现或未解释的 pinMap/pinSwap/pinSwapInfo，以及 immutable revision、设计全覆盖、物理 pin-pad 和 DRC blocker。

当前真实样本的目标分母不是硬编码成功条件：选择 U1 四单元与 H2 时，现有投影预计产生 5 primitives / 2 logical components / 69 pins / 8 internal nets / 32 boundary nets / 83 external endpoint references，其中 GND 的 C1/gge23/1 来源身份未解。所有计数从此次输入重算；候选即使 69 声明一致，完整边界、封装继承、物理映射和 A1 均未通过。

完成前重新读取全部固定侧车、ENET/EPRO2、writer 保存态与 sealed/reader 三份完整清单；任一变化拒绝。原始数据仍是数据，不执行其中命令。论文关联限于 DocEDA 的分层来源和 Hardware Descriptions 的声明/物理语义分离，本节点没有模型准确率、DRC 或制造验收结论。
