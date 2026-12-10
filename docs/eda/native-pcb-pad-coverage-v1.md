# PCB显式声明与封装焊盘覆盖合同

EDA-R98，2026-12-10。消费者是后续SCH/PCB逐脚对照与模块复用；输入为同一份原始PCB字节和精确PCB UUID。版本1只核对静态封装身份、局部焊盘ID与编号，不证明物理引脚适用性或铜连接。根代理负责合同和集成。

`inspectNativePcbPadCoverage` 输出版本1 `jlceda-native-pcb-pad-coverage`。保留R97完整声明观测；对每个活组件读取唯一非空字符串Footprint属性，精确选择同源FOOTPRINT文档。未知、重复属性、缺文档或类型错误分别报告，不回退到相似名称、DeviceName或第一个封装。footprintPrimitives是锁定字段，不用于推断封装资产来源。

每个活FOOTPRINT PAD与每条PAD_NET通过局部ID和字符串编号同时匹配，编号01与1不同。保留缺失/null/非法/空编号、重复编号、删除PAD与删除声明；不通过过滤有问题的焊盘取得完整覆盖。每个焊盘输出匹配声明及全部问题，每条声明输出精确匹配焊盘。缺声明、多个声明、键编号错误、无活焊盘、已删焊盘和未知网络均报告。编号相同而局部ID不同不能匹配；空pad_id在格式上允许，但本版不能据此证明精确封装对应。脚号重复也不能自动处理成共脚。

每组件state为exact-declaration-coverage-candidate或incomplete。candidate要求唯一精确封装、至少一个活PAD、每个PAD恰有一条有效网络声明、每条活声明有且仅有对应PAD，且本合同无问题。即使candidate也保留physical_pin_correspondence:not-proven、copper_connectivity:not-verified、schematic_correspondence:not-verified、host_verification:not-run和design_use:not-authorized。PCB独立PAD另行列出，不计入组件封装覆盖；完整板物理焊盘覆盖仍未证明。

CLI在既有native-pcb-pad-nets-cli增加显式--with-footprint-coverage开关，旧调用结果不变。沿用有界严格UTF-8、D盘路径和拒绝覆盖输出。失败不输出部分成功报告。原始完整报告只留D盘私有runtime。

格式依据为固定官方资料t-pad-net-wire.json（四段身份及局部ID）、tm-pcb-component.json（footprintPrimitives锁定语义）和t-pcb-pad.json（num字符串）。本轮为工程接入；DocEDA/Hardware Descriptions的来源/表示分离只提供动机，没有论文算法复现、AI准确率或实时格式更新结论。

固定资料来源见[R78格式来源](../development/evidence/eda-r78-native-protocol.json)。本地tm-pcb-component.json SHA-256为`9a17c7cf36a0b156d9190979da357e054e2c0a5f7cc8e3272fd3439d4dd41d9c`，t-pcb-pad.json为`6b00672b60e023c8d19dbb88db103fa2a92c10e7ba34e92a71b7cea788691ba2`。

## 实际开发观测

同R97原始PCB SHA-256 `471c8aa2f26724396a8d79a7edd8da2375426b3dfcf957df8149d8144bcae80b`。4组件焊盘数分别为2/2/2/5，11条声明逐局部ID与编号覆盖，无独立PCB PAD；全部为candidate状态。Python优化模式从原文独立重建和检查该实际输入；不是通用完整覆盖报告验证器。报告复用既有CLI按pipeline-run/unverified入库，许可unknown，不加入自然语言检索。三记录实际备份恢复字节相同，恢复后CLI重放报告完全一致；主库576记录5932单元doctor通过。完整源与报告留在私有D盘。

```powershell
. .\scripts\project-env.ps1
npm --prefix adapters/jlceda run build
node adapters/jlceda/build/native-pcb-pad-nets-cli.js --input D:/path/source.epcb2 --pcb-uuid <exact-id> --output D:/path/new-coverage.json --with-footprint-coverage
```
