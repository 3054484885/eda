# 模型驱动的数据手册候选接口 v1

日期：2026-12-12。M2 仍在研发。本接口服务于手册理解、选型和模块设计前的证据准备，不直接导入权威字段或修改嘉立创工程。

## 输入与输出

Python 入口 `scripts/model_datasheet_candidates.py::propose(root, structure_id, endpoint=..., model=...)` 读取现有不可变结构记录及来源。默认通过 `llm_provider.complete_json` 调用 OpenAI 兼容服务；本机 HTTP 可用，远端 HTTPS 需显式 `allow_remote=True`。测试可以注入 provider；注入的函数由调用者管理，不具有生产传输验证证据。

系统按页提供完整文本块和表格，每块分配本次请求内 E 引用。默认最多 128 块、24000 个来源引文字符，不截断块；预算不含提示词、JSON、Schema 和 token 开销。超预算块的引用列入 omissions。这是顺序装包，尚无面向问题的检索选择或位置实验。

模型输出参数名、类别、值、单位、条件和 E 引用。页码、原文、块 ID、来源身份由程序补回；MPN、封装和修订来自来源元数据，缺失为 null。输出合同为 `knowledge/schemas/model-datasheet-proposal-v1.schema.json`，不是可直接导入的 field-assertions。

## 检查及状态

- 同一参数仅在类别和条件完全相同时分组；不同条件/类别不合并。同组不同主张保留 conflict、全部 alternatives 和引用，不自动选择值。
- 数值和单位必须按区分大小写的字面边界出现在所引块中，拒绝 3.6 匹配 13.6、V 匹配 VDD。单位只接受当前规则词汇或空字符串。
- 条件当前只接受来源显式存在的 `key: value` 文本；不推导工况。unknown 不携带证据，不由遗漏推断 absent 或 NC；NC 候选需要明确来源措辞。
- 有限语义规则判定 contradicted 时拒绝；其余候选仍为 extracted / requires-review，不能自动升级为 reviewed / validated。
- 即使引文内存在值和单位，也不能证明参数名、表格列、额定类别与值对应正确。测试中同源不同表行产生冲突的例子只验证保留行为，不证明模型理解正确。

## 运行溯源

run 保留请求/返回模型名、请求 ID、用量、字符预算、超时、远端开关，以及消息、证据、模型输出 Schema、响应和随仓库实现文件的 SHA-256。实现指纹覆盖候选器、内置 provider、语义规则和提案 Schema。注入 provider 的代码不在这些指纹中；这些记录不是模型权重、服务部署或第三方实现的认证。提案 ID 绑定 run 与候选结果。

提案不保存 API key 或 endpoint；字段与引文本身仍可能包含私有原文，运行提案不可默认公开。接口只返回内存对象，不落盘、不改索引、不自动写字段或 EDA；后续归档应复用现有不可变导入入口。

## 理论与实际范围

DocEDA 对应文档结构和候选分层，Hardware Descriptions 对应来源身份、公共字段和冲突保留；当前只实现文本候选边界，没有复现电路抽取。MuaLLM 的多模态检索、原图理解和重排仍待实现。BEIR 的独立标注与 Lost in the Middle 的证据位置实验尚未执行。上述关联是工程选择，不是论文效果复现。

测试入口：加载 `scripts/project-env.ps1` 后运行 `python -m unittest tests.test_model_datasheet_candidates tests.test_llm_provider -v`。目前覆盖合成文档与模拟 HTTP 响应；没有真实模型、OCR、图像电路识别、通用拓扑抽取、EDA 写入、独立准确率或工业验收。完整目标继续见 `docs/architecture/development-plan.md`。
