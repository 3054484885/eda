# 专业研发子代理配置与协作

日期：2026-12-08。用户允许使用agency-agents-zh及子代理协助研发。配置在 [.agents/team.json](../../.agents/team.json)，项目指令在 [.agents/roles](../../.agents/roles/architecture.md)。这是项目派工清单，不冒充Codex自动加载配置或已安装插件。

来源：[agency-agents-zh](https://github.com/jnMetaCode/agency-agents-zh)，固定提交2994192a4a95bfafcd3239c72b8d170bf1ceb762。选取六类上游角色，适配为七个项目职责；本地保留上游checkout，不执行其全局安装器或记忆工具。原始角色路径与SHA-256见 [来源记录](../../third_party/agency-agents-zh/provenance.json)，保留 [MIT许可](../../third_party/agency-agents-zh/LICENSE)。仓库角色是流程参考，不是专业能力认证。

| 项目角色 | 职责 | 派工基础角色 |
| --- | --- | --- |
| architecture | 系统边界、ADR、跨语言合同与迁移 | engineering-software-architect |
| kernel | C++20设计/图/几何/约束与增量计算 | engineering-software-architect |
| eda | TS到JS构建、原生CLI、身份/保存/回读 | engineering-pc-host-engineer |
| evidence | Python基座、结构/字段支持与版本 | engineering-data-engineer |
| ai_retrieval | 模型/混合检索/上下文与资源 | engineering-ai-engineer |
| qa | 反例、评测隔离、实际验证证据 | testing-evidence-collector |
| reviewer | 集成差异与合同破坏只读审查 | engineering-code-reviewer |

## 实际派工方式

主代理先读取team.json与对应角色文件，再在派工消息明确任务、可写文件清单、输入版本、合同、验收、D盘限制和协作规则。运行时使用当前可用的同名agent_type；若不可用，使用通用worker并显式附项目角色全文，不假装注册成功。角色文件不会自动创建/唤醒代理。

按实际槽位调度：主代理负责集成与发布，实施者在不相交文件内工作，审查者优先只读。同一EDA窗口写入串行；资料解析可在资源预算内独立执行。角色数不是并发数，不为凑团队同时运行全部角色。

每项任务返回：改动、问题/原因、解决与残留、验证范围/原始日志、下一目标和文件清单。主代理核对实际文件及测试后提交阶段反馈；子代理不自行push、不删除他人改动、不自动联系外部人员。

AI审查不能伪装独立人工金标准；同一模型团队的复核不自动形成盲测。论文页码/来源、实现证据与推测分别记录。上游Qt/湖仓/截图或性能偏好仅在本项目适用时参考，不作为强制架构。

本轮已经进行了独立语言审查和EDA边界审查；项目配置加载后的复核记录由阶段报告列出。角色定义的存在不证明各模块已开发。
