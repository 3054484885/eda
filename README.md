# 许愿式硬件开发 · EDA Agent

面向嘉立创 EDA AI 生态赛道：从产品构想主动规划方案与器件，生成可编辑工程及制造资料，并在原工程上保留锁定约束、增量改版与复验。

当前仓库发布的是核心架构与阶段研发计划，尚未发布本地基座代码，也未完成端到端Agent。设计基线于2026-12-08经项目发起人确认纳入版本控制。

| 入口 | 内容 |
| --- | --- |
| [核心架构](docs/architecture/README.md) | 十个业务子系统、证据/案例/模块基座、EDA适配与三个闭环 |
| [系统组成](docs/architecture/components.md) | 组件职责、输入输出、失败与验收 |
| [数据与合同](docs/architecture/data-and-contracts.md) | 身份、版本、证据、设计、观测、锁定与变更 |
| [论文与验证](docs/architecture/research-and-validation.md) | 五篇核心论文、三项补充研究、十二组实验及证明边界 |
| [部署与路线](docs/architecture/delivery-roadmap.md) | 本地优先、可选远端推理、M0–M6建设顺序 |
| [阶段研发任务](docs/architecture/development-plan.md) | 首批T00–T06、依赖与退出证据 |
| [ADR-001](docs/architecture/baseline-decision.md) | 已接受的架构决定与后续变更规则 |
| [当前状态](docs/architecture/current-status.md) | 本地已有基础、缺口与本次公开范围 |

首个支持域为四层电源产品，具体开源工程由项目发起人选择。所有项目可控写入保留D盘。原论文、原数据手册、私有工程、权威对象/记录、模型、缓存和备份不随本次架构发布。

论文链接用于定位原始出版物；本地审读不等于算法复现。历史测试、设计确认、仿真结果和实测验收分别声明，不能互相替代。
