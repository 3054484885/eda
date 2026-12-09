# 专业版原生静态归档观测 v2

EDA-R79，2026-12-10。为实际 EPRO2 内的 EPRU 提供独立、显式的只读入口，承接 [R78 协议研究](../development/evidence/eda-r78-native-protocol.json)。旧 `native-records.ts`、原理图库存 v1 与现有生成消费者不自动升级。

本轮实际输入是固定修订的 OpenBattery Hub 开源专业版工程，来源、硬件许可和第三方内容边界见 [R77 来源记录](../development/evidence/eda-r77-real-input.json)。它是开发输入，用户首选四层电源案例仍未指定。

## 合同与边界

`schema_version:2`，`kind:jlceda-native-static-archive`，`profile_id:jlceda-native-static-archive-v2`，成功状态为 `observed`。完整报告包含原始 `source_text`、UTF-8 SHA-256、文档客户端、每条 outer/payload 解析值及原文、物理行号、UTF-8 字节起止位置和整行原文。定位区间不含行尾 CRLF/LF；可选文件头 BOM 保留在源文并计入字节偏移。

`firstTicket` 与 `ticket` 分别保留，前者显式 0 与不存在不同。不以创建时钟替换更新时钟，不凭本轮观察添加两者大小关系。

身份按文档分组，类型不是对象身份的一部分；相同原始身份或相同规范化身份再次出现即拒绝。NET/RULE_SELECTOR 的身份对**整个原始 ID 字符串**执行固定 Unicode 17 默认全大写映射，保留原始值；其余 ID 精确比较。数组式字符串 ID 不重排、不去空格、不重新序列化；本支持配置要求首元素等于外层类型，其余元素仅保留数据，包括嵌套 RULE_SELECTOR 和空网络名。这是受限支持规则，不宣称涵盖官方所有语法。

固定映射位于 `knowledge/config/jlceda-native-uppercase-v17.json`，1,580 项来自 Unicode 17 `UnicodeData.txt` 大写字段与 `SpecialCasing.txt` 无条件大写规则。来源 URL、文件指纹与 Unicode-3.0 许可随配置记录，许可正文位于 `third_party/unicode/LICENSE.txt`。两种语言均使用该规范表，避开各自运行时 Unicode 版本漂移。配置内容按 LF 规范化后固定 SHA-256；Git 换行转换不改变其语义身份。TS 使用进程加载时的固定映射快照，Python 每次使用核对内容。

输入上限 4 MiB、20,000 条记录、1,024 文档；每份外层 JSON、载荷 JSON 和数组 ID JSON 的容器深度最多 48、值节点最多 200,000。身份最多 512 UTF-16 单元，禁止控制符、DEL、记录分隔符及孤立代理字符。重复 JSON 键、非有限或不安全整数拒绝。

不支持的输入抛错，CLI 非零退出且不产生成功报告：重复文档/对象、协作更新历史、外层 pend/revoke/client/num、EDIT_HEAD/DELETE_DOC/REVOKE/PEND、空载荷墓碑、旧信号别名及其数组首元素。不得删除这些内容以伪造读取通过。最后一行可无末尾分隔符；具有换行的记录仍须完整终止，不执行损坏恢复。

读取器保留网络、焊盘和规则等载荷，**不解释它们的电气意义**。`network_membership:unknown`、`dependency_closure:not-proven`、宿主和工程验证 `not-run` 是固定结论。可读取不等于图元 schema 通过；R78 保留的官方严格原件校验 187 项缺失诊断仍有效，本轮未补造字段。

## 运行与独立重建

在仓库根目录的无 profile PowerShell 加载项目环境；构建/测试缓存和所有输入输出须在 D 盘：

```powershell
. .\scripts\project-env.ps1
Push-Location adapters/jlceda
npm run build
Pop-Location
node adapters/jlceda/build/native-static-archive-v2-cli.js --input D:/path/source.epru --output D:/path/new-observation.json
.\.venv\Scripts\python.exe -O scripts/verify_jlceda_native_static_v2.py --report D:/path/new-observation.json
```

CLI 核对输入及输出父目录的实际 D 盘路径，有界读取严格 UTF-8，禁止覆盖已有输出。来源文本从不作为命令执行。独立 Python 校验器重新扫描原文、重算全部文档/记录/身份/定位/计数，并逐 JSON 类型比较报告；修改图元值、字节定位、统计或验证状态都会拒绝。两种实现消费同一规范映射，映射正确性另有官方规范重建和穷举标量对照，不能把共享表当两次独立推导。

## 实际证据与下一消费者

实际原文 4,131,434 字节，SHA-256 为 `61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab`。编译后 CLI 和 Python 优化模式独立重建均得到 263 文档、14,897 记录、14,634 对象、146 条创建时钟、150 条大写身份规则记录。文档包括一份 PCB、一份 SCH_PAGE、50 份 SYMBOL、92 份 DEVICE、115 份 FOOTPRINT 及其他容器。

真实完整报告和原件留在私有 D 盘，公开仓库仅提交代码、合成失败测试、规范映射及结果摘要。`verify_jlceda_native_static_roundtrip.py` 复用既有不可变对象/记录、索引、备份与恢复入口，核对原件/映射/报告字节、来源关系和状态；全部以 `pipeline-run/unverified` 归档，不进入资料检索。该恢复是观测材料恢复，不能代替包含图片等兄弟资源的完整工程恢复。

下一业务步骤是将此显式 v2 来源接入原理图库存、模块/手册对照及同源网表比较，核对精确库身份、引脚和模块适用性。当前不把文件记录自动升级为模块、工程经验或可复用设计；官方宿主、物理映射、完整四层电源、制造及保锁改版继续等待真实验收。论文关系是 DocEDA/Hardware Descriptions 启发的表示和出处分离，协议兼容与 Unicode 规则为工程决定，不是论文效果实验。

私有衔接实验只替换既有编译库存的解析入口，保留原有属性/符号关联逻辑，实际在 `Unknown native attribute parent` 停止。对 51 份 SYMBOL/SCH_PAGE 文档的 2,430 个属性检查定位到 10 个 `NO_CONNECT` 属性使用复合父身份，旧逻辑要求独立对象，因而不能直接消费。实验未修改生产库存逻辑、未丢弃属性、未把字符串匹配升级为实际 NC；这是下一消费者的已观察缺口，不是模块迁移成功。
