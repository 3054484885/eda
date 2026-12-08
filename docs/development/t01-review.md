# T01 AI 审查与反例修复

日期：2026-12-08。项目授权 AI 审查员只读复查，不代表独立人类标注、工程审核或工业认证。

初审发现两项阻塞，均用合成临时库实际复现：

1. 修改 SQLite 字段缓存的 text、identity_status 或 review_authentication，保留 field/supports，原 resolve 与 doctor 仍通过，伪造文本进入 context。此项与 T03 的原文语义识别不同，是缓存取得事实权威的问题。
2. category=pin、value_state=known 的字段缺少 entity.pin 仍通过 Schema，违反引脚身份合同。

根代理修复：由同一 make_field_unit_v2 从不可变主张/结构/来源构建索引及消费核对；checked_cached_unit 校验核心哈希及完整 v2 单元，并要求 parent 绑定正确。检索、密集入口、fields、conflicts、context、resolve、export 与 doctor 均检查缓存。字段比较用规范 JSON 字节，保留 0/false 差异。Schema 要求所有 pin 类别有引脚号。回归增加缓存文本/身份/审核/版本篡改、旧 v1 不改写、恢复及旧评分合同拒绝等用例。

审查员复查报告：原两项阻塞关闭，未发现新阻塞；在 D 盘虚拟环境独立运行 63 项全套测试通过，17.792 秒，退出 0。这是审查员所报运行，公开集成原始日志 t01-unittest.txt 对应根代理另一轮 17.774 秒运行，两次分别说明。

审查员只读检查了跨页 CLI 脚本的显式失败与输出目录约束，但未独立执行该脚本；根代理已实际执行并保留 t01-synthetic-chain.json。UI 源码和脚本化 DOM 消费检查覆盖全部支持位置、unknown 与源文本不执行，不含真实浏览器视觉验收。

保留限制：身份一致性仅对来源元数据核对，不等于厂家/真人认证；审核身份字符串未认证；NC 仅检查显式文本而非通用语义理解；T02 通用结构切块、T03 值/工况语义、真实模型和 EDA 工程验证仍未完成。
