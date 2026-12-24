# 当前实施状态与公开范围

2026-12-24 [OpenBattery 真实摄取与完整快照](../progress/2026-12-24-M4.1-A-OFFICIAL-INTAKE-SUCCESS.md)：0.3.1已通过官方API实际导入，同请求在已知前置失败后显式恢复一次，旧终态保留。5文件3315362字节、3文档完成完整快照和来源观察绑定；三次531586字节归档摘要一致。新snapshot c0c232ca…可回读，字段比较4543差异未归一化。来源导入成功不等于A1或工程验收；同次ENET、独立修订与保存重开/pin-pad/DRC仍待完成。

2026-12-24 [普通 renderer 身份与 File 名称兼容修复](../progress/2026-12-24-M4.1-A-RENDERER-FILE-COMPAT.md)：真实确认 0.3.0 已启用且外部交互已勾选；旧自有启动器的随机 UUID 误传官方 session，已修正为普通 renderer 无 CLI session。重开同 profile 后真实 ready 和一次消费已观察，结果因 File.name 完整路径检查在 intent/导入前 blocked。0.3.1 候选改按实测字节/摘要校验并规范导入文件名，尚未现场执行；旧终态保留。以下历史状态不替代本次结果。

2026-12-24 [宿主目录合同修复](../progress/2026-12-24-M4.1-A-PROJECT-ROOT-TRANSPORT.md)：已定位旧固定槽不在宿主允许目录、读取文件选择框不授予目录访问的集成缺陷。0.3.0 候选改用公开项目根查询及 v2 槽，错误阶段不再混称；真实安装、ready 与导入仍待验证。此前权限已开启的事实保留，不再当成用户未授权。

2026-12-24 [真实沙箱摘要兼容修复](../progress/2026-12-24-M4.1-A-SANDBOX-SHA256.md)：0.2.0 已实际安装授权，但真实沙箱不提供 `crypto.subtle`，旧 VM 曾注入完整 Web Crypto，来源任务一直未投递。当前 0.2.1 候选改用固定许可库适配，加入无文件选择器的后台启动菜单；实际安装、ready 与摄取仍待现场验证。当前分发包替换同一路径，历史版本由 Git 保存；不把功能测试或新包生成当作后台成功。

2026-12-24 [隔离 profile 受控重开](../progress/2026-12-24-M4.1-A-UI-PROFILE-REOPEN.md)：OS 和新窗口清单实证旧 owner 已结束但退出未知后，复用原 D 盘资料，新回执单独写 `ui-reopens/<UUID>`。真实窗口恢复了旧扩展及其授权，经官方界面更新 0.2.0 成功；EDA 自动重置外部交互权限，用户报告再次开启。当前尚未观察后台 ready，未投递来源任务。更新成功、授权报告和消费者运行分别验收，不据此升级 M4.1/A1。

2026-12-24 [来源摄取后台入口候选](../progress/2026-12-24-M4.1-A-BACKGROUND-SOURCE-INTAKE.md)消除每次操作文件选择器的设计依赖：0.2.0 使用官方启动激活与定时器读取固定 D 盘单槽，复用既有 intent、摘要、空目录与未知停止规则；配套 CLI 将准备和显式投递分开。真实来源已 prepare-only，尚无可消费 job。当前仍运行 0.1.0，0.2.0 首次官方更新/加载、旧动作结束、唯一消费者及真实后台运行均未验收；不能据新包或测试宣称接通。使用与边界见 [扩展说明](../../adapters/jlceda/eext-intake/README.md)。

2026-12-24 [扩展安装与授权实测](../progress/2026-12-24-M4.1-A-EEXT-INSTALL-OBSERVATION.md)：用户完成操作后，root 在现有隔离窗口实时读到来源摄取扩展 0.1.0、准确 UUID、已启用及“允许外部交互”勾选，安装与授权未知已解除。后续窗口最小化及用户输入检测阻止继续接管；尚未执行本次摄取，准备请求已通过现有解析器，输出与回执仍为空。保留原窗口和单次请求，不另起实例或盲重试；下面历史记录中的“待安装/授权”描述其当时状态。M4.1 与 A1 仍未完成。

2026-12-24 [原始双器件候选与查询恢复](../progress/2026-12-24-M4.1-A-SOURCE-CANDIDATE-REPLAY.md)推进 M4.1-A：原始 OpenBattery 的 R1/LED1 候选有 2 器件、4 脚、1 内部网和 2 边界网，24 个外部引脚引用保留；历史 ENET 和一个缺名 WIRE 的两个引脚成员均未被升级为同修订工程事实。与 native E5 的 U1/H2 子图一起复用现有不可变候选库，实际查询及最小三记录备份恢复通过，临时副本已清理；本节点新增业务代码为 0。源闭包、物理 pin-pad、DRC 和 A1 仍未完成。具体命令与恢复范围见 [消费说明](../eda/real-module-candidate-replay-v1.md)。

当前 M4.1 接续入口是 [自有来源扩展与隔离 UI 反馈](../progress/2026-12-24-M4.1-N1B-4E-EEXT-INTAKE-UI.md)：已构建 [6141 字节候选包](../../distributions/eda-source-intake/README.md)，真实打开 4.1.128 隔离扩展管理器；安装和外部交互授权待用户手动完成，尚无导入成功声明。[前序 E5 逐记录与端点回读](../progress/2026-12-24-M4.1-N1B-4E-E5-RECORD-ENDPOINT.md) 得到 69 条脚网声明一致，全部 83 个外部端点引用保留，其中 1 个身份冲突；占位、坐标和历史差异没有被归一化通过。工程门禁仍 blocked，不能进入目标迁移。前序实际独立 writer→保存态封存→新 reader 见 [生产生命周期反馈](../progress/2026-12-24-M4.1-N1B-4E-E5-PRODUCTION-LIFECYCLE.md)。完整页面、修订权威、物理 pin-pad 与 DRC 继续待补。异机操作见 [继承与清理说明](../development/m41-recovery-and-cleanup.md)，Gateway V2 文章见 [评估](../development/run-api-gateway-v2-assessment.md)。以下为历史实施记录。

2026-12-12 [标签模板来源](../eda/source-label-claims-v1.md)补正前次仅查实例：真实64个实例模板有非空Global Net Name，均与所接WIRE名称相等。实例null不覆盖，继承/作用域未验证，见[SOURCE-LABELS](../progress/2026-12-12-SOURCE-LABELS.md)。

2026-12-12 [WIRE几何v4](../eda/source-wire-geometry-v4.md)正式C++计算组内分量和跨组交叉；真实176组单分量、30内部交叉，不合并电气网络。见[SOURCE-WIRE-GEOMETRY](../progress/2026-12-12-SOURCE-WIRE-GEOMETRY.md)。

2026-12-12 [PIN-WIRE接触候选](../eda/source-wire-contacts-v1.md)新增按来源组聚合，真实302条关联、176WIRE、48同名组集合不合并；NET未知/空/冲突和NC并存保留。未证明连续性/电气网络，见[SOURCE-CONTACTS](../progress/2026-12-12-SOURCE-CONTACTS.md)。

2026-12-12 [点状候选v3](../eda/source-point-carriers-v3.md)将17个零长度LINE单独表示，真实新增28同点命中，302/312PIN有几何命中，其余10带NC。没有电气网络或宿主验收，见[SOURCE-POINTS](../progress/2026-12-12-SOURCE-POINTS.md)。

2026-12-12 [实例PIN属性](../eda/source-pin-attributes-v1.md)细化为精确目标：NO_CONNECT声明不改变几何；真实312脚全部进入支持计算，278命中、10 NC脚无命中。电气/宿主仍未验证，见[SOURCE-PIN-ATTRS](../progress/2026-12-12-SOURCE-PIN-ATTRS.md)。

2026-12-12 [来源绑定端点计算](../eda/source-endpoints-v2.md)进行中：C++轴归一和直角旋转接入当前解析链；真实215/312脚、295/312线段进入计算，192几何命中。PIN原点及电气连通未验证，97脚实例属性待解释。见[SOURCE-ENDPOINTS反馈](../progress/2026-12-12-SOURCE-ENDPOINTS.md)。

2026-12-12 [DEVICE/实例来源核查](../eda/source-device-observation-v1.md)新增devices分析：库属性、实例覆盖、号码与交换字段分离。真实192实例保留4项Symbol声明差异及缺测，无pin-map或宿主验收。[EPRU读取](../eda/source-bundle-observation-v1.md)与[归档恢复](../progress/2026-12-12-EPRU-ARCHIVE.md)已另行推进，不关闭自动设计。

2026-12-12 [原生字段与入库读取分配修正](../progress/2026-12-12-EVIDENCE-READ-PATHS.md)进行中：原生候选预算读取和基座导入采用64KiB块；实际14步模块证据备份恢复通过，仍不证明设计能力或所有内存故障已解决。

2026-12-12 [证据小块读取与宿主现状复核](../progress/2026-12-12-EVIDENCE-BOUNDED-READ.md)进行中：修复小文件按32MiB预算发起单次读取的问题；4.1.128安装包签名有效，但当前4.1.117宿主仍使用C盘数据目录，项目D盘宿主尚未建立。

2026-12-12 新增[原理图与PCB身份、模板引脚焊盘候选](../eda/source-correspondence-v1.md)：真实历史样例4身份与11号码候选，空实例封装仍unknown；无器件映射、网络连续性、模块迁移及宿主验收，见[进行中反馈](../progress/2026-12-12-EDA-SOURCE-CORRESPONDENCE.md)。

2026-12-12 新增[EPRJ3文件夹工程绑定](../eda/source-project-observation-v1.md)：清单与原理图配置/图页/PCB/面板UUID及全文件库存核对。真实历史夹具6文件、4主文档通过支持子集观察，尚无引脚焊盘映射或宿主验收，见[进行中反馈](../progress/2026-12-12-EDA-PROJECT-BINDING.md)。

2026-12-12 新增[专业版源记录与局部关联观察](../eda/source-snapshot-observation-v1.md)：真实历史原理图/PCB读取、删除记录保留及实例/库/焊盘网络声明区分。仍无完整有效工程、宿主回读或模块迁移验收，见[进行中反馈](../progress/2026-12-12-EDA-SOURCE-OBSERVATION.md)。

2026-12-12 M2 模型运行链研发中：[CLI、不可变归档与离线重建](../knowledge/model-candidate-runs-v1.md)已增加真实 loopback 固定响应实验和恢复核验，不创建可检索正式字段，也不调用 EDA 写入。实际模型服务及独立准确率继续待验，见[进行中反馈](../progress/2026-12-12-M2-MODEL-RUNS.md)。

2026-12-12 M2 模型候选接口研发中：新增[数据手册模型候选与证据约束](../knowledge/model-datasheet-candidates-v1.md)，按额定类别和工况分组，保留冲突主张、请求内引用及运行指纹；provider 实际传递输出 Schema。当前验证仅合成文档与模拟模型传输，无真实模型准确率、图像拓扑抽取、EDA 生成或四层电源闭环；见[进行中反馈](../progress/2026-12-12-M2-MODEL-CANDIDATES.md)。

2026-12-09 EDA-R18 新增 [JSON 数值评估与实验包恢复](../knowledge/spice-evaluation-evidence-v1.md)：39 条 CLI 复用五份 R17 运行，120 条记录/228 个权威文件恢复相等，指标从原始波形重算一致；777 个资料检索单元不变。原生失败和采样间隔未知继续返回 unknown，改值报告 fail。阈值基于已见开发数据，不证明模型/器件适用性；S09/E12、宿主和四层闭环仍进行中，见 [反馈](../progress/2026-12-09-EDA-R18.md)。R17 精确提交 CI 全步骤成功见 [回执](../development/evidence/eda-r17-publication.json)。

2026-12-09 EDA-R17 新增 [来源绑定的 JSON 模型仿真入口](../knowledge/spice-model-simulation-v1.md)：受限模型编译与共享执行器完成五次真实数值实验、两次运行前拒绝及完整归档恢复。模型适用性和物理端口仍未验证，真实宿主及四层电源闭环继续进行中，见 [反馈](../progress/2026-12-09-EDA-R17.md)。R16 精确提交 CI 全部返回步骤成功，见 [回执](../development/evidence/eda-r16-publication.json)。

2026-12-09 EDA-R16 新增 [原厂模型清单与手册证据关联](../knowledge/spice-model-evidence-v1.md)：版本化 JSON 保留模型端口、精确器件身份、工况与全部原文依赖，真实源归档恢复及固定模型探索分别留证。当前模型适用性、物理映射和工程状态未验证；生产通用模型执行器、真实宿主及四层电源闭环仍待完成，见 [反馈](../progress/2026-12-09-EDA-R16.md)。R15 精确提交 CI 已成功，见 [回执](../development/evidence/eda-r15-publication.json)。

2026-12-09 EDA-R15 增加 [JSON 理想电路本地仿真后端](../knowledge/spice-simulation-v1.md)：三次真实 ngspice 调用、固定解析对照与改值失败识别、40 命令/28 记录的隔离归档恢复已执行。数值观察、工程验收和宿主验证分别记录；S09/E12 仍只覆盖理想 R/C/独立电压源，芯片模型与真实四层电源闭环未完成，见 [进行中反馈](../progress/2026-12-09-EDA-R15.md)。R14 精确提交 CI 已确认成功，见 [发布回执](../development/evidence/eda-r14-publication.json)。

2026-12-09 EDA-R14 新增[严格源码预检适配](../eda/source-preflight-adapter.md)：两种官方工具的固定参数、原始诊断及输入/Node/依赖前后指纹。真实八次调用保留五份带告警通过与三份严格失败；新旧规则冲突不消解为工程真值。隔离JSON归档恢复通过，真实宿主生成、保存重开及四层案例仍未完成，见[进行中反馈](../progress/2026-12-09-EDA-R14.md)。

2026-12-09 EDA-R13 正在进行真实工程接入：[源码预检](../eda/source-format-preflight-v4117.md)实跑四次严格校验与一次宽松对照，保留历史双层样本 PCB 的五项严格错误。完整八文件快照及十三份诊断记录完成隔离 JSON 归档和恢复字节对比；独立 AI 审查五次重放、77项一致性核对通过。尚无真实宿主读取、生成模块、保存重开、DRC或用户四层电源验收，见[进行中反馈](../progress/2026-12-09-EDA-R13.md)。

2026-12-09 EDA-R12 增加 [单源多负载组件端口预算](../knowledge/power-rails-v1.md)，当前实施与验证状态见 [阶段反馈](../progress/2026-12-09-EDA-R12.md)。扩展为显式 1..256 负载实例的精确总预算与全依赖重算，要求单组件端口和覆盖声明；仍无多组件完整需求推导、通用供电图、真实宿主连接或仿真。以下 R11 描述为其历史范围。

2026-12-09 EDA-R11 新增 [电源端口证据与单对连接](../knowledge/power-connections-v1.md)：将导出引脚/网络、字段数量角色、调用者适用声明与 C++ 非负 DC 数值关系分开归档，保留两侧完整依赖并从原证据重算。只支持两个隔离实例的连接提案，尚无自动功能识别、多负载总预算、真实 EDA 连接、仿真或四层电源验收。

2026-12-09 EDA-R10 已补 [需求修订与整项锁](../knowledge/requirement-changes-v1.md)，验证/发布证据见 [阶段反馈](../progress/2026-12-09-EDA-R10.md)。R9 下述锁定约束未完成是历史范围；R10 仅实现结构化需求整项锁，物理原工程保锁仍待验证。

2026-12-09 EDA-R9 新增 [本地候选发现与需求初筛](../knowledge/component-screen-v1.md)：结构化 JSON 需求、当前 R7 包枚举、逐组件证据绑定、实际 C++ 检查、临时候选短名单与冻结重算。调用者无需在需求内指定芯片，候选仍限本地已归档资料；不认证候选完备性，最终选型、成本/结构、锁定约束、在线发现、仿真与真实四层案例均未完成。验证与发布状态见 [阶段反馈](../progress/2026-12-09-EDA-R9.md)。

EDA-R9 实现 `88ce24666c93442d34b06c702a8c41f90fe1dc06` 已核对远端 main；Actions `48111031308`、job `147635782422` 及每个返回步骤均 completed/success，见 [发布回执](../development/evidence/eda-r9-publication.json)。本地 267 项 Python 与实际 18 命令恢复链通过；这些结果仅覆盖合成工程合同，不证明真实识别、选型或设计正确性。

2026-12-09 EDA-R8 新增 [参数区间检查](../knowledge/range-constraints-v1.md)：S03/S05 的最小证据消费者与 C++20 精确十进制内核已有实际 JSON 进程链、不可变归档和恢复入口。数值 covered、字段资格与工程验证独立；没有自动选型、工况推理、仿真或真实四层案例验收。具体验证与发布状态见 [阶段反馈](../progress/2026-12-09-EDA-R8.md)。

快照日期：2026-12-08。T00 将现有 Python 基座最小代码闭包、三份 JSON Schema、合成测试和复现入口纳入本检出；实际检查见 [T00 基线](../development/t00-baseline.md)。原件、私有对象/记录和历史运行材料仍仅保留本地。JSON 优先决定见 [ADR-003](json-foundation.md)。

## 本地已有基础

存在不可变对象/记录、PDF页面/区域/表检测、候选字段合同、词法检索与原文回链、开发评测、完整工程快照和备份恢复入口。代码入口包括 scripts/kb.py、scripts/evidence_base.py、scripts/evidence_server.py、标注校验与评分脚本，已迁入 Git 开发工作树。

T00 全新环境 51 项测试通过且远端 CI 成功；T01 新增字段 JSON v2 和完整支持集合消费链，全套 63 项测试通过，跨页合成 CLI 恢复验证通过。具体范围分别见 [T00 反馈](../progress/2026-12-08-T00.md) 和 [T01 反馈](../progress/2026-12-08-T01.md)。测试数量不代表 AI 准确率或工业认证。

T01 的 [v2 合同](../knowledge/field-contract-v2.md) 支持 known/unknown/nc、主辅证据、精确来源身份一致性、未认证审核声明；旧 v1 不改写。损坏的 v2 缓存单元会被不可变来源重建比较拦截。v2 多支持关系由候选提供，不是自动识别表头/条件的模型。

T01 代码提交 `32154aaade95d13a2bfe931a259292e9bc2a85c1` 已推送远端 main，GitHub Actions 运行 `48043211997` 已完成且成功；行为测试（含合成 CLI 恢复及脚本化 DOM）与阶段反馈检查均通过。具体观测见 [发布证据](../development/evidence/t01-publication.json)。此结果不包括真实模型准确率、真实浏览器视觉或 EDA 工程验收。

T02 代码提交 `f301574a14f0bdccabe653f6beb93715514c960a` 已推送远端 main，运行 `48046087216` 已完成且成功，包含完整行为回归、T00/T01 兼容合成链、T02 原生 PDF/CLI/恢复及脚本化 DOM；见 [T02 发布证据](../development/evidence/t02-publication.json)。真实厂商语义识别、模型准确率和 EDA 仍未验收。

T03 本地最终 88 项行为测试通过（20.056 秒），20 步原生 PDF/CLI（6 次预期失败、14 次成功）及备份恢复通过，独立 AI 只读审查 14 项专项通过。详见 [T03 反馈](../progress/2026-12-08-T03.md)；代码提交 `24d21173818b7ceeb8df702975aa252830ce9d3e` 已核对远端 main；GitHub Actions `48049410983` 已完成且成功，行为回归及阶段反馈检查通过，见 [T03 发布证据](../development/evidence/t03-publication.json)。该范围是有限规则与合成绑定验证。

T04 本地最终106项行为回归通过（28.264秒）；实际32步CLI（8次预期失败、24次成功）及重建/恢复后快照、排序和指标一致。独立AI审查18专项及两条缓存绕过复验通过，见 [T04反馈](../progress/2026-12-08-T04.md)。代码提交 `3870421d2ab30664a6717cb1f2563676d26ae6b0` 已核对远端main；GitHub Actions `48052276475` 已完成且成功，含行为回归、T00–T04 CLI/恢复及阶段反馈检查，见 [T04发布证据](../development/evidence/t04-publication.json)。这些结果不代表真实检索准确率。

## 已确认的主要缺口

- SHTC3字段样例的数值、引脚与引用位置来自硬编码，不能算通用自动识别。
- T03 已增加 [字段语义 v3](../knowledge/field-semantics-v3.md)：显式表格绑定检查值/列/单位/类别/条件等，明确矛盾拒绝；旧 v1/v2 数值缺证显示 contradicted，未知/无绑定/无法理解保留复查。有限规则支持不代表通用语义理解、隐含工况完整性或工程验证。
- M2-A 已接入本地量化多语言 CPU 语义编码器，以及 search/context/evaluate 的 v2 身份验证。hybrid 无查询向量仍为两路词法；携带查询向量为三路融合。多模态、重排、独立标签准确率和生成回答仍待验证，见 [语义合同](../knowledge/semantic-retrieval-v2.md)。
- T02 已替换 PDF 任意切片：完整文本块/表行组携带表头、单位、行坐标和未分类页上下文；跨页仅候选，不证明条件/脚注语义关联。74 项回归和合成原生长表恢复通过，见 [T02](../progress/2026-12-08-T02.md)。字符预算仍不是 token 验证。
- T04 已实现 [评测 v2](../knowledge/evaluation-v2.md) 的语料/单元/完整内容/配置绑定和家族计划校验，标签/报告后代隔离。开发qrels仍未构成独立盲测，家族真实性与补标需外部核对。
- 自动方案发现、主动选型、统一设计内核、完整PCB生成、原工程保锁改版和制造闭环均为待建能力。

本地详细材料：docs/knowledge/paper-implementation-audit-20261208.md、docs/knowledge/validation.md，以及 research/experiments/paper-implementation-audit-20261208/。路径用于定位，不表示材料已在公开仓库。

## 如何使用本仓库

从 [核心架构](README.md) 进入；按 [研发任务](development-plan.md) 建设。论文方法与项目证据严格分开，方法边界见 [研究与验证矩阵](research-and-validation.md)。后续代码发布须独立检查依赖、许可、数据与测试材料范围，并将可复现验收与实际提交绑定。

M2-A 实现提交 `c84572ee5bf92cee73f02ce14065b3cb420ab17c` 已核对远端 main，Actions `48064026950` completed/success。141项本地行为测试、1191单元真实CPU编码及18步重建/恢复消费链通过，见 [M2-A反馈](../progress/2026-12-08-M2-A.md) 和 [发布回执](../development/evidence/m2a-publication.json)。开发目标对照未显示语义收益，不能将模型执行成功当准确率验收；完整M2仍待完成。

M2-B1 新增 [多通道评审工具](../knowledge/retrieval-pool-v1.md)：冻结并集、移除通道/排名/旧标签的展示包、至少双审声明与分歧裁决、未判不转0及v2新修订导出。151项行为回归与20步合成CLI/恢复通过；真实6题四通道top10合并129个候选全部pending。只完成评审准备，未完成独立标注或准确率验收，见 [阶段反馈](../progress/2026-12-08-M2-B1.md)。

M2-B1 实现提交 `de3fe4388b3d10dc356d8accb0275fc2f3fd3870` 已核对远端 main；Actions `48068314307` completed/success，包含新增合成评审/恢复入口。见 [发布回执](../development/evidence/m2b-publication.json)。

EDA-R1 新增 [TypeScript原生只读适配器](../../adapters/jlceda/README.md)，固定八项CLI查询、版本化JSON报告、失败停止与独立Python合同/摘要一致性检查。161项Python回归和13项Node测试通过；本机4.1.117.3627a1cf真实查询完成，但connected=false、无会话，工程读取/保存重载/电气验证均not-run。只关闭诊断适配子包，完整T06和工程消费者未完成，见 [阶段反馈](../progress/2026-12-08-EDA-R1.md)。

EDA-R1实现提交 `eb2f17690ff1c9171630e2468f7d10f0b91e33a5` 已核对远端main，Actions `48072790669` completed/success，包含新增TS合成传输及JSON独立校验。见 [发布回执](../development/evidence/eda-r1-publication.json)。

EDA-R2新增 [固定工程树读取合同](../eda/project-tree-observation-v1.md)：明确会话/工程/版本、新鲜预检、固定一次invoke、两次树采样及JSON独立校验，复用现有基座归档与恢复。成功路径目前仅模拟验证；真实断连时拒绝且不发invoke，不能宣称现场工程读取通过。172项Python和22项Node测试通过；两类诊断报告的恢复保留字节/来源/状态且不入检索。完整T06、引脚网络/层叠、保存与电气验证仍待完成，见 [阶段反馈](../progress/2026-12-08-EDA-R2.md)。

EDA-R2实现提交 `080076627b3deb0e0e2f29351f51849b8d6ad1a8` 已核对远端main；Actions `48076953271` completed/success，含新增工程树JSON校验与诊断恢复。见 [发布回执](../development/evidence/eda-r2-publication.json)。

EDA-R3新增 [PCB叠层只读观测](../eda/stackup-observation-v1.md)：明确PCB/工程/会话/版本，R2预检与四项方法文档后固定采样，核对当前焦点、工程树身份、启用/隐藏/停用铜层及物理叠层。成功路径仍仅模拟；真实最终断连报告无invoke，归档恢复保持incomplete。材料、厚度求和、电气、保存/重载与四层案例尚未验收。详见 [阶段反馈](../progress/2026-12-08-EDA-R3.md)。

EDA-R3实现提交 `28ea0814a626688b0e21ee7125778c7d3ac85e1b` 已核对远端main；Actions `48083920261` completed/success，含新增叠层JSON独立校验与诊断恢复。见 [发布回执](../development/evidence/eda-r3-publication.json)。现场成功读取和四层电源工程验收仍未完成。

EDA-R4新增 [当前原理图器件与引脚观测](../eda/schematic-observation-v1.md)：固定当前图页普通器件和关联符号引脚getter、18项本机方法文档核对、网表原文与双采样身份/就绪围栏；预期/未观测图页及未知NC分别保留。193项Python与42项Node回归通过，独立序列化边界/VM和诊断恢复通过；成功仅模拟，真实断连无invoke。未完成逐脚网络映射、全工程/物理脚覆盖、模块理解或现场四层电源验收，见 [阶段反馈](../progress/2026-12-08-EDA-R4.md)。

EDA-R4实现提交 `f6ce6124683045b4aa76c9c3ac0b478d431be5d2` 已核对远端main；Actions `48087548874` completed/success，含新增器件/引脚JSON独立校验与诊断恢复。见 [发布回执](../development/evidence/eda-r4-publication.json)。当前页成功仅模拟，实际宿主读取、全工程/物理脚与网络完整性仍未验收。

EDA-R5新增 [明确格式的网表JSON规范化](../eda/enet-normalization-v1.md)：按固定官方.enet 2.0.0对象映射配置建立组件/引脚/网络与来源指针，TS生产、Python独立重建；API数组描述不自动兼容。198项Python及53项Node通过，实际序列化与四态原字节/状态归档恢复通过，双doctor、0检索单元。仅完成离线配置子包，真实工程/API网表形态、图页/物理脚映射、电气与工业验收仍未完成，见 [阶段反馈](../progress/2026-12-08-EDA-R5.md)。

EDA-R5实现提交23b51a1的首次CI48091406715失败于旧同刻导入测试；修正见 [EDA-R5-F1](../progress/2026-12-08-EDA-R5-F1.md)。最终修正提交1fbd8df8a97b2c5843b646c829bd266bfdc270bc已核对远端main，Actions48092519793 completed/success，见 [发布回执](../development/evidence/eda-r5-publication.json)。本地最终198项Python通过47.648秒；离线范围不变。

EDA-R6 新增 [模块候选证据 JSON](../knowledge/enet-module-candidate-v1.md)：本地220项Python及53项Node通过，实际14命令恢复链含3次预期拒绝、双doctor及查询一致。仅完成离线显式子图子包；自动模块识别、泛语义图检索、真实四层工程及整体Agent未完成。非事务导入失败可能使旧候选暂时仅能历史访问。

EDA-R6实现提交13086353d806b4798772d674e583f177918d894f已核对远端main；Actions48096954923运行及job报告completed/success，但API步骤详情未一致收敛，各远端步骤逐项状态尚未确认，见 [发布回执](../development/evidence/eda-r6-publication.json)。本地220项Python、53项Node与实际CLI恢复证据独立保留。

EDA-R7 新增 [模块/手册字段证据包](../knowledge/module-evidence-v1.md)：显式组件/引脚关联v2/v3字段，多来源完整依赖、逐项有效性和许可、原文/工况/语义保留，冲突与未知分开。最终235项Python及实际16命令/3预期拒绝CLI恢复通过。仅完成合成显式关联；自动发现、工况兼容、真实四层工程与整体Agent未完成。

EDA-R7实现1cd9a669d0cd2cad996ad67f1527b47316baebf6已核对远端main；Actions48100557996运行/job报告completed/success，API步骤详情仍有未收敛状态，见 [发布回执](../development/evidence/eda-r7-publication.json)。本地235项Python及16步实际CLI结果独立保留；汇总状态不替代逐步骤确认。

EDA-R12实现6dd7171bd6e2910619a31190f8c2ced7a38bbb6a已核对远端main；Actions48129983398/job147703238078及全部返回步骤completed/success，见 [发布回执](../development/evidence/eda-r12-publication.json)。本机新鲜只读预检仍无可连接宿主会话；真实工程读取/复制、保存重开与四层电源案例尚未验收。
