# 工程证据基座 v1 使用手册

R152将[自动参考电路候选](reference-circuit-hypotheses-v1.md)接入现有来源锁定生成/归档worker，真实AMS消费与恢复重放通过。锁证明来源消费连续性，不证明候选电气正确；本轮没有新增宿主、完整识别或四层板验收。

R151新增[自动子电路网络假设](reference-circuit-hypotheses-v1.md)，保留全部端口、脚号和值观察与冲突；独立方法接现有TS生成CLI，真实嘉立创三组件七端口保存重开匹配，图面仍失败。显式选择/符号/几何与未知物理映射不升级为完整自动识别或设计授权。

R150新增[联合端口—像素区域图](reference-port-graph-v1.md)，将同源矩形/R/C观察组合，保留共享区域、缺失、多重命中和mask冲突；仍非电气网络或设计授权。

R149新增[电容极板候选](reference-capacitor-bodies-v1.md)，横/竖相向引线接现有路径观察；AMS最终两候选，仍不赋予容量/极性或电气拓扑。

R148新增[OCR框相交冲突观察](reference-passive-bodies-v3.md)，已见AMS页保留RF1/RF2两候选，归档恢复重放一致；完整电气拓扑和嘉立创工程仍未验收。

R146新增[竖向锯齿本体与屏蔽试验](reference-passive-bodies-v1.md)，OCR位号邻近候选直接消费R145像素算法。AMS检出RF2、漏检RF1，屏蔽后命中区域从5变6，仍无完整拓扑或设计授权。

R145新增[符号框外像素路径候选](reference-raster-paths-v1.md)，消费已有栅格/OCR引线。AMS六引线命中五个像素区域，ST五引线命中五个区域，TI无框；像素连续可经过电阻图形，仍不是电气网络。

R144新增[符号引线与原生PDF线段关联](reference-lead-vectors-v1.md)，消费现有栅格/OCR与R143几何。合成PDF有正向关联，三个真实已见页无可用匹配；电气拓扑与设计授权均未建立。

EDA-R143 新增[来源绑定的 PDF 原生线段几何关系候选](reference-vector-relations-v1.md)：消费R142当前实现重放结果，对描边线段计算端点/内部交会、共线重合等精确十进制有理数候选，保存精确分数与PDF坐标并固定电气关系unknown、拓扑未提取、设计未授权。TI TPS62160与ST L7985此前已见物理第4页在D盘隔离库完成R142→R143派生/resolve、索引重建与doctor；无独立标签，不代表拓扑准确率或嘉立创设计。

EDA-R142 增加[来源绑定的 PDF 原生矢量图元观察](reference-vector-primitives-v1.md)：保留 line/cubic/rectangle/quad、样式及 clip/group 层级，未知命令失败关闭。TI TPS62160 与 ST L7985 两个已见开发页完成重放和 doctor，但无独立拓扑标签；不是连接判断、准确率或嘉立创设计授权。

EDA-R141 新增 [参考电路局部交叉形态观察](reference-junction-morphology-v1.md)：对来源绑定的接触候选记录横竖线宽与5×5中心窗口残差。无轴向基线时残差为空，没有采样时测量和坐标均为空。合成对照通过，真实页9个无标签候选残差仍不证明区分力；不得把残差解释为结点、电气连接或原理图授权。

EDA-R140 新增 [接触点局部像素证据筛查](reference-junction-screen-v1.md)：从原始PDF重渲染并观察几何接触点附近有限像素区域。真实已见页9/9候选均出现深色像素，证明这个简单观测没有区分力；深色像素不等于结点标记、真实连接或开路，拓扑仍未提取、设计仍未授权。

EDA-R139 新增 [参考引线接触候选](reference-lead-contacts-v1.md)：把同源 `reference-symbols-v2` 的引线与 `reference-strokes-v1` 的线段包围框接触关联，输出端点/内部交叉等几何类别，但始终保留 `electrical_connection=unknown`、`topology=not-extracted` 和 `design_use=not-authorized`。它是参考电路拓扑恢复的前置观察，不是嘉立创原理图坐标或可直接绘制的网络。

EDA-R124 新增 [PDF 图形区域候选](pdf-graphic-regions-v1.md)：将矢量/图像图元按几何邻近分组并回链页坐标与附近原文；两份已见电源手册的开发样本显示可定位部分引脚图，但也会聚合表格/页眉。它是未审候选，不提取脚位或拓扑，不授权 EDA 设计使用；没有独立标签或准确率结论。

EDA-R83推进[真实 ENET v2 模块消费](enet-module-observed-v2.md)：显式选择新版本，继承缺失引脚属性和全部边界连接，复用原有对象/记录、查询、模块证据包和恢复入口。真实研发输入仅验证导出子图，不证明完整功能模块；v1原理图生成仍显式拒绝v2，宿主和工程验收未完成。

EDA-R74新增[基座来源消费与回执重放](../eda/evidence-schematic-consumption-v1.md)：复用现有对象/记录与OS锁，向TS专业版生成器提供当前native/ENET并归档固定产物。公开只读resolve不持续持锁；生产worker持锁到归档，历史重放保持eval隔离。来源身份、宿主及工业验收仍未完成。

EDA-R69将来源绑定派生需求接入[改版检查点v3](requirement-changes-wish-v3.md)：显式绑定稳定需求ID与当前主张，整项锁包含类型化条款及诊断条件；完整原话守卫继续未审。v3使用独立新链，不隐式迁移旧根声明；完整累计愿望仍由调用方提供，尚无对话增量自动合并或嘉立创物理保锁验收。

EDA-R68推进[带审查血缘的派生需求与筛查](wish-requirements-v1.md)：逐项绑定原始模型主张及显式修正，保留完整原话守卫；诊断工况是额外假设，不能冒充原话事实。通过专用入口消费派生需求，旧v1根声明及改版检查点保持原语义。模型语义接纳、主动选型和真实嘉立创工程继续待验收。

EDA-R67新增[模型需求运行归档与检查重放](wish-candidate-store-v1.md)，复用既有不可变对象/记录保存原始运行材料和多输入依赖，显式转换与候选检查分别留痕。模型语义接纳、派生需求业务消费者和嘉立创真实工程仍待验收；实现验证结果见对应阶段报告。

EDA-R66新增[类型化模型需求候选](wish-candidates-v1.md)：唯一原文跨度/残余、关系/单位诊断及现有需求投影。完整原话required守卫保持未审；实际模型仍有语义错误。普通typed报告尚无专用不可变入库/重放，不把输出目录当新基座。

EDA-R64新增[显式电源条款需求入口](wish-intake-v1.md)，输出既有需求JSON并复用基座导入/模块筛查。未支持的成本、层数和其他条款作为required缺口保留；不是通用意图理解或选型完成。

EDA-R54将原生引脚待审证据接入[需求改版检查点v2](requirement-changes-native-v2.md)：显式v1→v2升级、禁止降级、保留整项锁及复验来源；真实EDA原工程保锁改版尚未验收。

EDA-R53 增加[原生引脚证据筛查v2](component-screen-native-v2.md)：显式消费模块v4，分别报告数值结论与图框待审项，范围覆盖也不掩盖适用性未解；旧v1保持范围预筛入口。

本轮回归还触发Windows恢复目录发布拒绝访问，已增加[有界发布重试](restore-publication-retry.md)与失败测试；不覆盖目标、不跳过校验，历次失败记录保留，最终653项回归通过。

EDA-R52 增加[模块证据消费原生引脚图 v4](module-native-pinout-consumption-v4.md)：完整重放图框报告、保留普通脚/裸焊盘及依赖，呈现导出编号/名称和型号标签的字面差异；不据此证明订货适用或物理映射。

EDA-R51 补充[DDM 引脚图真实开发实验](ddm-pinout-development-experiment.md)：复用现有入口，保留 FB/VOUT 与固定输出型号标签差异，公开可重复请求和恢复摘要；原生图框到模块消费者的接入仍待实现。

EDA-R50 增加[原厂机械图纸来源与图号回链](mechanical-drawing-v1.md)：归档目录明确链接的实际PDF，按原生图号和修订回查手册原页；图号匹配不证明几何、电气引脚或EDA资产适用性。

EDA-R49 增加[原厂产品页订货号与封装资源候选](catalog-packages-v1.md)：隔离归档静态 HTML，完整订货号跨来源精确关联，保留原始表格行和链接；不推断电气引脚图适用性或 CAD 资产有效性。

EDA-R48 新增[脚位图标签与裸焊盘候选](pinout-scope-v1.md)：核对同框原文与原生词元，分别保存普通脚/裸焊盘和编号序列状态；不证明精确订货适用性或设计授权。

EDA-R47 新增[精确表头订货候选](ordering-candidates-v1.md)：保留精确订货号、封装描述、整行原文与跨页匹配表；无后缀猜测或自动pinout适用性推断，候选不授权设计。

EDA-R46 新增[同源脚位与功能段落关联](pin-function-links-v1.md)：完整重放两个父报告、逐脚精确名称链接、重复名称及缺失说明保留；同源同名不证明型号/封装适用性，不授权设计。

EDA-R45 新增[原生脚位图显式区域候选](native-pinout-v1.md)：完整原页/词元、来源与人工范围参数绑定，双向唯一配对和未知扣留，支持不可变归档/查询/重放；裸焊盘、适用性及工程授权仍未解决。

EDA-R44 记录[原生脚位图空间配对开发实验](native-pinout-development-experiment.md)：真实 ADI 三个显式区域共36条侧边几何候选，裸焊盘与订货适用性未解决；尚未接入生产识别或EDA设计。

EDA-R43 新增[引脚功能段落候选](pin-function-paragraph-v1.md)：显式标题/页范围，保留全部原页文本和限定语；真实 ADI 开发页得到12个名称候选，无物理脚号、适用性解释或设计授权。

EDA-R42 新增[库采集到手册编号对照的受控投影](library-capture-projection-v1.md)：完整采集重放、跨库身份、显式子部件选择及逐行扣留，接入 R38 原文来源；成功路径仍为合成验证，真实库/物理对应/四层工程未验收。

EDA-R38 新增[手册来源绑定的库资产对照](library-source-correspondence-v1.md)，保留完整报告重放、字段引用和未知行，当前仅外部诊断且不授权设计。

EDA-R35 新增[封装列报告的模块消费](module-package-pin-consumption-v3.md)：module v3按完整报告重放与完整字段集核对，传递选中封装表逐行状态；依旧not-proven/not-authorized，且仅用合成模块验证消费链。

EDA-R34 新增[精确封装列引脚候选](package-pin-candidates-v1.md)：ST L7985 HSOP 列得到8条可回链候选；VFDFPN列因复合脚号1-2/9-10整表扣留。标签只是表头文本，不证明订货封装适用性；真实开发样本不是准确率评测。

EDA-R33 将[引脚逐行报告接入模块证据v2](module-pin-consumption-v2.md)：完整重放报告与字段集，传递未解决行/完整性和身份不足；关联包不授权设计，v1保持原行为。

EDA-R32 新增[双行表头引脚候选消费](interpreted-pin-candidates-v1.md)：重放核对解释并保存逐行状态，未编号焊盘保持未解决；字段仍为待审候选，完整性not-proven。

EDA-R31 新增 [两层引脚表头解释](pin-header-interpretation-v1.md)：独立不可变 JSON 记录原始行列映射，不改旧结构、不生成引脚字段。TI已见样本得到1表候选，未编号焊盘保留；字段消费仍待后续实现。

EDA-R30 完成 [三家电源手册固定规则失败基线](pin-cross-vendor-baseline-v1.md)：TI/ST/ADI共116页，R29规则均未生成引脚候选；两层表头、多封装列与段落说明需要后续识别能力。隔离备份恢复/重放通过不代表提取准确；详见阶段反馈。

EDA-R29 新增 [原生引脚表候选](pin-candidates-v1.md)：`propose-pins` 复用字段 v2 JSON，保留精确脚号、原行/表头/上下文及 unknown；字面 NC 不变成连接指令。有限明确表格规则与隔离开发验证不构成通用识别准确率；实际状态见 [阶段反馈](../progress/2026-12-09-EDA-R29.md)。

EDA-R28 消除[活跃记录筛选](active-record-filter-v1.md)中重复构建整库评测隔离集合的成本，保持来源/完整单元校验与每次调用重算。519 项整仓测试及537记录/5930单元全量恢复核验通过；同流程单次本机耗时1723.246秒与115.241秒，不是严格性能基准或AI准确率。见[阶段反馈](../progress/2026-12-09-EDA-R28.md)。

EDA-R27 将 R26 严格解析下沉至 `kb.py` 的共用入口，并用于历史元数据 CLI、权威记录读取/verify/幂等核对及备份恢复清单；原始 JSON 文档仍可按原字节归档。见[一致性合同与边界](strict-json-storage-v1.md)，不据此宣称所有跨语言消费者已统一。

EDA-R26 为 `evidence_base` 文件与归档 JSON 入口加入[歧义拒绝规则](strict-json-input-v1.md)：任意层级重复键、非有限常量及浮点溢出会明确失败。EPRJ3 快照入口遇到重复键现在在入库前拒绝，不再等派生观察时拒绝。此规则不代表全部历史解析路径或跨语言消费者已统一。

EDA-R25 增加 [EPRJ3 profile 身份关系候选图](eprj3-profile-identity-graph-v1.md)：并列保留顶层/profile 板视图，仅按显式字段名和精确 UUID 生成候选边；重复、空、缺失、类型错误和键/UUID不一致分别报告，不赋予电气语义。四份历史隔离样本只用于开发适配。见 [阶段反馈](../progress/2026-12-09-EDA-R25.json)。

EDA-R24 增加 [EPRJ3 manifest 结构观察](eprj3-manifest-observation-v1.md)：从已校验的完整工程快照导出版本化 JSON 派生记录，逐路径保留原始 manifest 的类型和值，并绑定父快照/清单/manifest 哈希。仅表示结构，不推断设计关系或电气语义；真实开源电源工程仍待选定。见 [阶段反馈](../progress/2026-12-09-EDA-R24.md)。

EDA-R22 新增[扫描页 OCR 候选](ocr-candidates-v1.md)：固定本地 CPU OCR、版本化候选 JSON、页坐标/图像/模型来源绑定，并加入候选检索。分批页候选独立版本化，D 盘知识库与临时文件路径由实现约束。合成英文扫描页完成真实模型运行、跨批次检索和恢复；488 项整仓测试通过，未测真实手册准确率或工程参数正确性。见 [反馈](../progress/2026-12-09-EDA-R22.md)。

EDA-R23 新增[开源 EPRJ3 来源声明](eprj3-source-attestation-v1.md)：可选版本化 JSON 绑定仓库/精确提交/工程路径、manifest 与许可证证据字节；校验 Git 远端、干净工作区和完整跟踪文件后随全工程快照归档。来源和许可证声明仍为未复核候选，不代表许可证解释或电路正确性。见 [反馈](../progress/2026-12-09-EDA-R23.md)。

EDA-R20 研发中：[原生统计候选与字段绑定](native-field-bindings-v1.md)，显式计划驱动、可重算报告和字段v3候选导出，保留requires-review及未知。旧普通字段接口不自动核验原生祖先，需显式消费守卫；实际范围见 [反馈](../progress/2026-12-09-EDA-R20.md)。

EDA-R19B 新增 [可选原生统计列候选](native-stat-candidates-v1.md)：完整原表/原词/坐标、MIN/TYP 冲突拒绝、不可变 JSON 报告和原 PDF 恢复重算。当前仅结构几何，未产出语义字段；真实开发样本 27 个推断候选均需复核。见 [反馈](../progress/2026-12-09-EDA-R19B.md)。

EDA-R19 进行中：[真实手册统计列实验与接入门槛](native-stat-recovery-design.md) 已记录合并格缺口及 MIN/TYP 误归列反例。当前仅研发设计，未接入生产解析或语义字段；候选数量不构成识别准确率。见 [反馈](../progress/2026-12-09-EDA-R19.md)。

EDA-R18 新增 [JSON 数值评估计划](spice-numerical-evaluation-v1.md) 与 [不可变实验包归档/重算](spice-evaluation-evidence-v1.md)：复用 R17 原始波形，验证运行包、来源与实现身份，按显式阈值返回 pass/fail/unknown。归档恢复后重算一致，评估内容不进入资料检索；这是已见开发数据上的数值比较，模型适用性与真实工程验收仍未完成，见 [反馈](../progress/2026-12-09-EDA-R18.md)。

EDA-R17 新增 [来源绑定的 JSON 模型仿真](spice-model-simulation-v1.md)：消费不可变来源关联、生成受限模型网表、执行与恢复完整产物；真实数值实验、局限与进行中状态见 [反馈](../progress/2026-12-09-EDA-R17.md)。下述 R16 为历史关联阶段范围。

EDA-R16 新增 [原厂模型清单及证据关联](spice-model-evidence-v1.md)：复用不可变 JSON 基座保存端口、器件身份、修订、工况与未知状态；来源实验和固定模型探索已分别归档恢复。具体范围见 [反馈](../progress/2026-12-09-EDA-R16.md)。不包含生产通用模型执行器或工程验收。

EDA-R15 新增 [受限理想电路本地仿真](spice-simulation-v1.md)：版本化 JSON 请求驱动真实 ngspice 工作点/瞬态计算，保留输入、网表、波形、日志、实现身份与未知状态。独立解析对照及隔离归档恢复见 [研发反馈](../progress/2026-12-09-EDA-R15.md)。当前仅理想 R/C/独立电压源，不包含芯片模型、宿主工程或 PCB 验收。

EDA-R12 新增 [单源多负载组件端口预算](power-rails-v1.md)：显式独立实例、单组件覆盖声明、C++ 精确需求总和、未知总量与已知部分分开，以及全负载依赖归档重算。实施/验证见阶段反馈；这不证明多组件模块需求完整、真实 EDA 连线或仿真通过。

EDA-R11 新增 [电源端口证据与单对直流连接](power-connections-v1.md)：JSON profile 绑定 R6/R7 引脚、网络与原字段，C++20 核对输出包络和保证供流/最坏需求，单条不可变归档、两侧依赖和恢复重算。端口适用性仍是调用者声明；无实际 EDA 连线、多负载预算或仿真验收。

EDA-R10 新增 [需求修订、整项锁定与候选复验](requirement-changes-v1.md)：单链不可变 checkpoint、C++20 差异/锁检查、R9 候选复验、同锁内前驱核对、历史幂等及恢复重算。支持 JSON 需求整项锁，尚无实际 EDA 原工程保锁、解锁操作或物理影响传播。

EDA-R9 新增 [本地候选发现与需求初筛](component-screen-v1.md)：版本化 JSON 需求声明、自动枚举本地 R7 包、逐组件 R8/C++ 参数检查和冻结集合归档重算。无须用户在需求中给定 MPN；缺证、歧义与未实现硬要求阻止进入短名单。尚无在线社区发现、自然语言需求抽取、最终选型或锁定约束执行。

EDA-R8 新增 [证据驱动参数区间检查](range-constraints-v1.md)：版本化 JSON 将 R7 字段关联交给实际 C++20 内核，以精确十进制比较电压/电流闭区间；资格诊断、数值状态、工况声明与工程审核状态分开，归档可重算。不是自动选型、真实识别准确率或仿真验收。

M2-A 当前实现 **1.7.0**，新增 [本地语义检索](semantic-retrieval-v2.md)。以下 T05-B 描述保留其历史验收范围；T05-B 实现 **1.6.0**，见 [操作内验证复用合同](verification-scope-v1.md)。顶层读取持锁，从权威 JSON/原件重建完整单元并核对缓存，校验后才过滤；本次操作复用成功校验、Schema 字节及实际 validator，结束/异常清除，下次操作重新读取。升级后重建索引并运行 doctor。下文各阶段版本号和历史测量描述当时实现；本轮语义检索验收见 [M2-A 阶段反馈](../progress/2026-12-08-M2-A.md)，此前性能与恢复验收见 [T05-B 阶段反馈](../progress/2026-12-08-T05-B.md)。

公开检出说明：本文含原工作区的历史资料与运行路径，未公开的原件和运行材料链接不随代码迁入。当前安装、合成验证与发布范围见 [T00 基线](../development/t00-baseline.md)；JSON 权威边界见 [ADR-003](../architecture/json-foundation.md)。

整体系统的目标组成、组件/合同、论文落点与实施批次统一见 [系统详细设计](../architecture/README.md)。这些文档包含待建能力；本手册与实施审计描述当前基座实际能力。

当前新增 [T01 字段 JSON v2 合同](field-contract-v2.md)：多区域支持、known/unknown/nc、身份一致性与未认证审核声明贯通导入/索引/上下文/回链。旧 v1 不改写；下述 SHTC3 和原始测量仍为历史 v1 范围。代码升级后须重建索引并运行 doctor；v2 并未解决 T03 的通用字段语义识别。

T02 新增 [结构证据 v2](structure-evidence-v2.md)：PDF 完整文本块、完整表行组与重复表头/单位、行列坐标、未分类页上下文、跨页续表候选。新 parser 产生新结构，不改写旧对象；当前代码 1.2.0，旧索引需重建。74 项合成回归与原生长表 CLI 恢复通过，不等于真实参数识别准确率。

T03 新增 [字段语义 v3](field-semantics-v3.md)：显式表格单元绑定与值/参数/列/单位/类别/条件/身份规则，v3 明确矛盾拒绝导入；旧 v1/v2 保留并显示诊断。semantic_check 随字段输出，支持 `--filter semantic_state=rule-supported` 或 `contradicted`。rule-supported 仅有限规则支持，不能当工程验证。当前代码 1.3.0，须重建索引；原生 PDF/CLI 的 6 次预期失败和 14 次成功已验证，未执行通用模型识别。

T04 新增 [冻结评测 v2](evaluation-v2.md)：`evaluation-snapshot` 从权威资料重建完整单元并核对两路词法缓存，四项快照身份绑定语料/单元/完整载荷/配置；标签与报告及后代隔离，明确答案三态和家族划分声明。当前代码1.4.0，升级需重建索引；旧qrels须另建v2修订。

T05-A 新增 [数据手册字段候选入口](datasheet-candidates-v1.md)：`propose-fields` 从明确表头及无跨列歧义的标量单元格提出字段 v3 JSON，保留原行列、表外上下文和未知项。当前代码1.5.0，需重建索引；这是有限规则候选生产者，尚未完成通用模型识别或工业准确性验收。结构化权威采用 JSON，原 PDF/图像/完整工程原件与可重建索引的边界沿用 ADR-003。

交付日期：2026-12-08。根目录：`D:\eda agent\knowledge`。本版是贯穿资料、器件、参考电路和 EDA 工程证据的本地基础设施；不自动运行参赛 Agent 或修改原 PCB。

## 目录与权威数据

```text
knowledge/
  objects/aa/<sha256>        原始/派生文件的不可变字节；权威数据
  records/<record_id>.json   来源、内容哈希、许可、版本与派生关系；权威数据
  annotations/              可读的字段候选及旧版人工 gold；入库版本以 records 为准
  schemas/                  机器可校验的标注合同
  config/seed-sources.json   五篇论文与 SHTC3 的人工确认身份
  index/evidence.sqlite     v1 页/区域/字段索引；可删除重建
  index/kb.sqlite           兼容旧版词法索引；独立重建
  index/vectors.json        可选密集向量缓存；原向量文件亦可入不可变仓库
  .writer.lock              操作系统持有的写锁；进程退出自动释放
research/experiments/evidence-base-v1/
  bootstrap.json            六份文档的 Source/Structure/Run 记录入口
  qrels.json                开发回归问题与相关性标签，不进入索引
  retrieval-*.json           实测排序、各项分数与未标注结果比例
backups/                    本地完整备份，默认不提交 Git
```

原文件、页预览和结构化文档均是独立内容对象。结构文档通过 source_record_id/source_sha256 绑定原文，页对象通过 preview_record_id 绑定原图。记录身份由规范 JSON 的 SHA-256 确定；导入时间不影响身份。相同字节的对象可复用，不覆盖旧记录。

## 立即使用

从项目根目录运行：

```powershell
python scripts/evidence_base.py doctor
python scripts/evidence_server.py --port 8765
```

浏览器打开 `http://127.0.0.1:8765`。输入检索词，可增加完整 MPN 精确过滤；点击结果查看原始 PDF、PDF 物理页码、坐标和红框。物理页码从 1 开始，可能与论文印刷页码不同。服务只监听本机，界面只读；停止服务用 Ctrl+C。

命令行：

```powershell
python scripts/evidence_base.py search "decoupling capacitor close sensor" --filter mpn=SHTC3-TR-2.5KS
python scripts/evidence_base.py search "BEIR annotation selection bias"
python scripts/evidence_base.py fields --filter mpn=SHTC3-TR-2.5KS --filter category=recommended
python scripts/evidence_base.py fields --filter mpn=SHTC3-TR-2.5KS --filter field=pin_name --filter pin=2
python scripts/evidence_base.py conflicts
python scripts/evidence_base.py context "SHTC3 decoupling capacitor" --filter mpn=SHTC3-TR-2.5KS --budget 6000
python scripts/evidence_base.py resolve <chunk_id>
```

`context` 的预算单位是字符，不是 token。按排名选取完整单元，每一支持源页最多两个单元；字段/表格组超预算或任一支持页超限时整组省略并记录 omissions。T02 不再任意截断 PDF 文本块或表行：每个表行组重复完整表头/单位并带页上下文；表头未知时保留整表。页上下文未语义分类，跨页关系是候选，不能声称所有条件都已正确关联。上下文带 E1/E2 引用 ID、原文哈希和位置；资料文本始终视为数据。没有可装包证据时返回 insufficient-evidence；这不是已经校准的智能拒答策略。M2-A 起 context 可通过 --query-vector 与 --mode 接入同一编码器的查询向量，见语义合同。

## 导入新资料

```powershell
python scripts/kb.py ingest path/to/datasheet.pdf --uri "https://manufacturer.example/datasheet.pdf" --kind datasheet --metadata-file path/to/identity.json
python scripts/evidence_base.py parse-pdf <刚返回的record_id>
python scripts/evidence_base.py index
python scripts/evidence_base.py doctor
```

`identity.json` 示例：

```json
{"title":"器件手册","manufacturer":"制造商","mpn":"完整订购料号","package":"确切封装","revision":"手册修订号","language":"en","document_type":"datasheet"}
```

这里的身份由人或独立程序确认，不根据文件名猜测。未知元数据保持缺失，不填写虚构料号。新修订沿用相同 source_uri/kind，或用 `--supersedes <旧record_id>` 显式替换旧别名。新索引排除旧版本及其派生后代，历史记录仍可按 ID 回查。修改入库数据后索引会过期；v1 默认拒绝使用过期索引，须重建。

PDF 解析保留文本行、原始页坐标、图片区域、检测表格行/单元格和每页预览。扫描页没有文本时写 OCR_REQUIRED；表格解析失败保留错误。页预览包含 PDF 的矢量电路图，但不自动理解导线拓扑。正常完成与失败处理均保存 pipeline-run，带版本、配置及错误。

## 字段、引脚与冲突

新字段采用 [field-assertions.schema.json](../../knowledge/schemas/field-assertions.schema.json)，可参考 [SHTC3 页区域字段](../../knowledge/annotations/shtc3-page-fields.json)。每个字段指定完整器件/封装、字段类别、值、单位、条件、来源结构记录、页码、块 ID 与原文短引。

```powershell
python scripts/evidence_base.py import-assertions path/to/fields.json
python scripts/evidence_base.py index
```

导入拒绝不存在的页/块以及不出现在该块里的引文。旧 v1/v2 按原合同归档，T03 新增数值缺证诊断但不改写旧字段；出现数值仍需复查。v3 可按显式绑定检查原表单元、统计列、单位和有限类别/条件；错误拒绝，无法理解则复查。具体边界见字段语义 v3。所有历史 SHTC3 样例仍是 extracted，字段值、引脚名和引用位置来自显式样例，不是通用 AI 识别结果。reviewed/validated 本地声明没有身份认证签名，不能当组织审批系统。

推荐上限 3.6 V 与绝对极限 4 V 分开存储；不同条件不自动合并。相同 entity/field/category/conditions 的不同值进入冲突列表，不根据置信分数自动覆盖。当前冲突只做严格键比较，尚不处理“3.3 V = 3300 mV”与自然语言条件同义；这些情况仍需显式规范化和核对。

旧版人工 gold、拓扑和 pin-pad 标注继续使用：

```powershell
python scripts/validate_annotation.py knowledge/annotations/shtc3-gold.json
python scripts/score_annotation.py knowledge/annotations/shtc3-gold.json path/to/prediction.json --output path/to/score.json
```

## 密集向量接口

默认已运行的是 BM25 + 字符三元组两路词法检索，以 RRF 融合，精确字段在排序前过滤。字符三元组改善拼写/子串候选，不等同预训练语义向量。排序分数不是概率。

本版支持外部编码器导出真实向量，再做独立的余弦召回与 RRF；没有下载模型或调用付费 API。先导出冻结检索单元：

```powershell
python scripts/evidence_base.py export-units --output artifacts/units.json
python scripts/evidence_base.py import-vectors artifacts/vectors.json
python scripts/evidence_base.py search "query" --query-vector artifacts/query-vector.json
```

向量合同：

```json
{"corpus_id":"来自导出索引","units_id":"来自导出索引","model":"实际模型名","model_revision":"冻结模型修订","dimension":768,"vectors":[{"chunk_id":"已存在的检索单元ID","vector":[0.1,0.2]}]}
```

以上仅示意格式，实际数组长度必须等于 dimension。查询向量格式为 `{"model":"同一模型","model_revision":"同一修订","vector":[...]}`。校验维数、有限数、非零范数、重复/未知 chunk_id、语料快照和切块集合；部分向量覆盖率单独报告。向量缓存丢失时从不可变向量记录恢复再 import。当前余弦计算是线性扫描，没有 ANN，不能把它的容量描述成百万级向量服务。

## 工程快照与恢复

```powershell
python scripts/evidence_base.py snapshot-project D:/projects/my-board --uri project://my-board
python scripts/evidence_base.py snapshot-project D:/projects/my-board --uri project://my-board --attestation D:/projects/my-board-source.json
python scripts/evidence_base.py index
python scripts/evidence_base.py backup backups/evidence-20261208.zip
python scripts/evidence_base.py restore backups/evidence-20261208.zip D:/eda-restored
python scripts/evidence_base.py --root D:/eda-restored index
python scripts/evidence_base.py --root D:/eda-restored doctor
```

EPRJ3 快照保存入口文件及全部兄弟目录文件，附逐文件哈希清单；不会只备份 `.eprj3` 清单。该操作证明字节保存，不证明网表/DRC/功能正确。工程应先在 EDA 保存，快照过程中变化会拒绝本次导入。

需要绑定开源仓库来源时，按[来源声明合同](eprj3-source-attestation-v1.md)提供 JSON；仓库、项目、声明文件和知识库根须位于 D 盘。Git 状态/提交/远端和字节哈希校验通过后，声明随完整 ZIP 保存。不能解析/确认的许可证填写 `unknown`；自动检查不将其升级为 reviewed。

备份包括 objects/records/配置/标注/派生说明，排除可重建索引与写锁；ZIP 含逐文件 SHA-256 清单。恢复只写全新目录，校验清单与所有源记录，拒绝重复成员、越界路径与损坏字节。SHA-256 可检测损坏，不提供备份发布者身份认证。生产环境的异机备份和密钥签名仍需部署。

## 运行评测

```powershell
python -m unittest discover -s tests -v
python scripts/evidence_regression.py
python scripts/evidence_base.py evaluate path/to/frozen-qrels.json --k 5 --mode bm25 --output artifacts/bm25.json
python scripts/evidence_base.py evaluate path/to/frozen-qrels.json --k 5 --mode hybrid --output artifacts/hybrid.json
```

分别报告 Recall@k、MRR@k、nDCG@k、Holes@k、每条查询排序与延迟。v2 qrels 必须绑定 corpus_id、units_id、units_content_id、config_id及家族划分；不存在/过滤器排除的ID会拒绝。空标签保持unjudged，声明无答案另计，不伪造Recall分母。开发回归标签不进入检索索引，尚未形成多标注者盲审的测试集。中文跨语言召回、真实手册 OCR 准确率、字段语义、引用支持、电路连通和回答质量必须另行评测。

历史 v1 回归中的“绑定 chunk_id”仅指标签引用的 ID 必须存在，未强制绑定整个 units_id/config_id；当前 T04 v2 已补四项冻结绑定。历史两条负例仅验证不存在的料号/错误封装过滤为空，不代表语义拒答能力。五篇论文的历史实施审计见 [论文实施审计](paper-implementation-audit-20261208.md)，后续增量以各阶段合同与反馈为准。

## 部署边界

本地单用户、单写者、多短读者；操作系统锁覆盖写入与索引构建。大文件原始导入采用流式复制；PDF 渲染/解析与向量文件仍有内存和耗时限制。未做断电设备测试、跨机器并发、网络文件系统锁、海量数据压力或多租户认证验收。可用 [架构要求](architecture.md) 作为后续工业部署的门槛；本版不宣称通过任何工业认证。

M2-B1 新增 [多通道候选池与相关性评审](retrieval-pool-v1.md)。使用独立 retrieval_pool.py CLI，复用当前1.7.0索引和冻结合同；不改索引配置、不要求重新编码。真实待审池是标注准备，未产生新准确率。

EDA-R6 新增 [模块候选证据 JSON](enet-module-candidate-v1.md)：显式器件子图、完整导出边界、不可变归档与精确查询。非事务导入失败及历史恢复规则见合同；自动模块识别与工程验证仍待完成。

EDA-R7 新增 [模块与手册字段证据关联](module-evidence-v1.md)：显式组件/引脚→字段v2/v3，原文支持、工况、语义诊断、未知/冲突及许可保留；默认检查多来源依赖有效性。尚无自动发现、工况兼容判断或工程验收。

EDA-R21 已完成字段血缘消费迁移：[原生血缘字段 v4](native-fields-v4.md) 把来源绑定报告纳入字段父链，贯通标准导入、索引、检索上下文、模块证据与参数资格消费。实测范围和限制见 [阶段反馈](../progress/2026-12-09-EDA-R21.md)。

EDA-R103 新增 [模型字段候选接收合同](model-field-candidates-v1.md)：独立检查任务覆盖、未知状态、原文码点位置与字面值，接入既有 v3 字段索引。结构通过仍为待审候选；本地小模型三项位置任务均未被接收，不代表手册识别已经可用。

EDA-R104 增加 [精确原文片段定位](model-field-quotes-v1.md)，支持模型返回原文片段、程序唯一定位并沿用接收检查。三项真实模型片段输出仍全部未获接收；缺证题值为 null，但保留了不合规的 evidence。没有自动修正换行、符号或省略字段。
