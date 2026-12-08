# 许愿式硬件开发 · EDA Agent

面向嘉立创 EDA AI 生态赛道：从产品构想主动规划方案与器件，生成可编辑工程及制造资料，并在原工程上保留锁定约束、增量改版与复验。

当前仓库包含核心架构、JSON证据基座、CPU语义检索、多通道评审工具及TypeScript原生EDA只读探测适配器。各工作包的具体范围见当前状态与阶段反馈；端到端Agent尚未完成。设计基线于2026-12-08经项目发起人确认纳入版本控制。

新增 [单源多负载组件端口预算](docs/knowledge/power-rails-v1.md)：在 [单对连接](docs/knowledge/power-connections-v1.md) 基础上，用版本化 JSON 表达独立实例及覆盖声明，C++ 精确求和并保留未知总量，按全部负载依赖归档和恢复重算。实施与验证见 [R12 阶段反馈](docs/progress/2026-12-09-EDA-R12.md)；尚无多组件完整需求证明、自动模块功能识别、真实宿主写入或工程仿真验收。

新增 [需求修订、整项锁定与候选复验](docs/knowledge/requirement-changes-v1.md)：JSON 不可变版本链、C++20 需求差异与锁冲突检查、候选全量参数复验、幂等提交和历史重算。候选发现沿用 [本地初筛](docs/knowledge/component-screen-v1.md)。当前尚无在线社区发现、完整主动选型、原工程增量改版或仿真验收。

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
