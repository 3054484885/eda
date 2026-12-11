# 许愿式硬件开发 · EDA Agent

#嘉立创EDA AI生态热身赛

面向嘉立创 EDA AI 生态赛道：从产品构想主动规划方案与器件，生成可编辑工程及制造资料，并在原工程上保留锁定约束、增量改版与复验。

当前仓库包含核心架构、JSON证据基座、CPU语义检索、多通道评审工具及TypeScript原生EDA只读探测适配器。各工作包的具体范围见当前状态与阶段反馈；端到端Agent尚未完成。设计基线于2026-12-08经项目发起人确认纳入版本控制。

最新进展见 [R133反馈](docs/progress/2026-12-11-EDA-R133.md)：C++位置内核已接入TS原理图生成器，同器件位号和值成组；两份限定参考预览在专业版保存重开后七逻辑脚声明匹配，但文字距离过远，图面验收仍失败。自动手册/参考拓扑识别、合格物理库映射、完整Agent与正式四层工程仍未完成。既有[R105识别失败记录](docs/progress/2026-12-10-EDA-R105.md)继续有效，不以生成链路测试替代识别准确率。

新增 [单源多负载组件端口预算](docs/knowledge/power-rails-v1.md)：在 [单对连接](docs/knowledge/power-connections-v1.md) 基础上，用版本化 JSON 表达独立实例及覆盖声明，C++ 精确求和并保留未知总量，按全部负载依赖归档和恢复重算。实施与验证见 [R12 阶段反馈](docs/progress/2026-12-09-EDA-R12.md)；尚无多组件完整需求证明、自动模块功能识别、真实宿主写入或工程仿真验收。

新增 [需求修订、整项锁定与候选复验](docs/knowledge/requirement-changes-v1.md)：JSON 不可变版本链、C++20 需求差异与锁冲突检查、候选全量参数复验、幂等提交和历史重算。参数筛查沿用 [本地初筛](docs/knowledge/component-screen-v1.md)；R76另增在线社区候选发现。完整主动选型、原工程增量改版和工程仿真仍待验收。

| 入口 | 内容 |
| --- | --- |
| [核心架构](docs/architecture/README.md) | 十个业务子系统、证据/案例/模块基座、EDA适配与三个闭环 |
| [系统组成](docs/architecture/components.md) | 组件职责、输入输出、失败与验收 |
| [数据与合同](docs/architecture/data-and-contracts.md) | 身份、版本、证据、设计、观测、锁定与变更 |
| [论文与验证](docs/architecture/research-and-validation.md) | 五篇核心论文、三项补充研究、十二组实验及证明边界 |
| [部署与路线](docs/architecture/delivery-roadmap.md) | 本地优先、可选远端推理、M0–M6建设顺序 |
| [阶段研发任务](docs/architecture/development-plan.md) | 首批T00–T06、依赖与退出证据 |
| [语言栈ADR-002](docs/architecture/language-stack.md) | C++20设计计算、TS宿主适配与应用、Python证据/模型/评测 |
| [研发与阶段反馈](docs/development/governance.md) | 论文/架构追踪、阶段JSON与Markdown、GitHub反馈检查 |
| [专业子代理](docs/development/team.md) | 来源固定、七个项目职责、文件所有权与集成审查 |
| [阶段记录](docs/progress/2026-12-08-RD00.md) | 已完成工作、问题、解决、验证与下一目标 |
| [ADR-001](docs/architecture/baseline-decision.md) | 已接受的架构决定与后续变更规则 |
| [当前状态](docs/architecture/current-status.md) | 本地已有基础、缺口与本次公开范围 |
| [原生EDA适配器](adapters/jlceda/README.md) | TypeScript只读诊断、固定工程树/PCB叠层/当前原理图器件引脚模板、JSON校验与归档恢复；现场成功读取及工程写入待验证 |

首个支持域为四层电源产品，具体开源工程由项目发起人选择。所有项目可控写入保留D盘。原论文、原数据手册、私有工程、权威对象/记录、模型、缓存和备份不随本次架构发布。

论文链接用于定位原始出版物；本地审读不等于算法复现。历史测试、设计确认、仿真结果和实测验收分别声明，不能互相替代。

## 目标验收与当前边界

赛题来源与本轮对照见 [R105规划/平台/赛题审计](docs/development/audits/eda-r105-alignment.json)。核心平台为嘉立创EDA专业版，JSON是证据和跨语言交换层，原始EPRJ3及兄弟目录仍保存原字节。

| 目标 | 当前证据 | 尚需验收 |
| --- | --- | --- |
| 构想拆解、主动选型、成本和结构约束 | 有结构化需求、本地数值筛查及原生引脚待审消费 | 自然语言产品规划、开放方案发现、完整器件组合与成本/结构求解 |
| 可编辑SCH/四层PCB/BOM/制造文件 | 有官方TS/JS只读适配、ENET和完整工程快照合同 | 真实宿主执行、保存重开、逐项工程对账及完整交付 |
| 原工程保锁增量改版 | 有需求整项锁、C++差异/区间检查、检查点v2与原生证据复验 | 真实器件/网络/几何锁、受影响设计的精确修改与回读 |
| 电气、可制造和关键指标闭环 | 有有限仿真适配与证据归档 | 实际电源工况、ERC/DRC/DFM、样机及异常闭环 |
| AI Agent可复现与演示 | 有CPU语义检索及研发测试；本轮无模型调用 | 同作品版本的Agent模型运行记录、真实硬件业务案例与演示视频 |

## 三个可运行的研发自测案例

以下案例使用合成PDF/网表与真实C++进程，覆盖改版证据链；不等于三块实际硬件设计、真实宿主写入或完整赛题验收。先在D盘检出根目录打开无profile PowerShell。需预装Python、CMake和MSVC x64工具链；安装软件本身不由下面命令代办。已有项目虚拟环境可直接复用。

```powershell
. ./scripts/project-env.ps1
python -m venv .venv
./.venv/Scripts/python.exe -m pip install -r requirements.txt -c requirements-evidence.constraints.txt
./core/range/build.ps1
./core/change/build.ps1
```

安装/构建任一步失败须停止并检查输出；本轮实测复用已有本地工具和依赖，没有重新执行干净环境安装。运行以下三个案例，每条预期为1项测试通过：

```powershell
# 追加需求保留vin锁和原生引脚待审，修改锁定项拒绝且不归档。
./.venv/Scripts/python.exe -m unittest discover -s tests -p test_requirement_changes_native.py -k revision_keeps_native -v
# 显式v1升级v2，原记录历史重放不变，降级拒绝。
./.venv/Scripts/python.exe -m unittest discover -s tests -p test_requirement_changes_native.py -k explicit_upgrade -v
# CLI归档、备份恢复结果一致；原生资料失活后明确拒绝。
./.venv/Scripts/python.exe -m unittest discover -s tests -p test_requirement_changes_native.py -k cli_backup_restore -v
```

每次新PowerShell进程须重新加载project-env；缓存、临时数据和测试产物由该进程配置保留D盘。完整软件回归为 `python -m unittest discover -s tests -v`，全仓测试还需其他既有内核/工具，具体见对应阶段文档。工程写入仍须使用嘉立创专业版官方适配器并单独验证。
