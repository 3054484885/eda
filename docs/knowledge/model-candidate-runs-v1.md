# 数据手册模型运行、归档与恢复 v1

日期：2026-12-12。M2 研发中。入口为 `scripts/model_candidate_runs.py`；依赖上一工作包的[候选合同](model-datasheet-candidates-v1.md)。面向后续手册评审与选型，不直接生成原理图、PCB 或可用计算参数。

## 运行方式

在无 profile 的 PowerShell 中，从本检出目录执行：

```powershell
. ./scripts/project-env.ps1
python scripts/model_candidate_runs.py --root 'D:/eda agent/knowledge' generate <structure_record_id> --endpoint http://127.0.0.1:11434/v1 --model <model_name>
python scripts/model_candidate_runs.py --root 'D:/eda agent/knowledge' show <run_record_id> --summary
```

示例端口不代表本机已部署服务；必须使用实际可用的模型名与地址。远端 HTTPS 还需要 `--allow-remote`。密钥只从进程环境 `EDA_MODEL_API_KEY` 读取，可用 `--key-env` 指定其他环境变量名；没有密钥命令行参数。生成命令只输出记录 ID、状态和数量，不自动打印手册内容。`show` 默认包含私有原文和模型输入输出；仅查看状态时用 `--summary`。

根目录及解析后的项目路径必须在 Windows D 盘。运行前加载环境脚本，将临时文件、缓存和 Python 输出放在 D 盘；不更改全局 home。CLI 不提供外部 JSON 自动导入或覆盖文件选项。

## 数据边界和恢复

运行包包含版本化提案、模型请求消息及输出 Schema、解析后的模型响应，以及执行入口标记。兼容服务标记只说明代码调用路径，不认证远端服务身份或模型权重。注入 provider 单独标记用于测试。HTTP 头、endpoint 与 API key 不写入运行包；服务返回的正文仍是不可信数据，可能包含私有信息。

归档复用既有单写锁与内容寻址导入机制。记录种类为 `pipeline-run`，父记录为 document-structure，许可从父记录继承；不创建 field-assertions，不改变候选审核状态。相同字节包重复归档取得相同记录 ID。每次模型调用不保证相同输出或相同用量，因此不是模型级幂等。

`show` 验证对象/记录字节、记录类别、父关系和许可；从原始不可变结构重新装包请求，使用已归档响应重放候选检查，逐字节比较重建提案。过程不调用模型。实现版本变化会拒绝重建，不自动用新版本解释旧结果。此处“重建”不是再次推理或工程正确性验证。

默认拒绝已被修订替代的来源或运行。`--allow-historical` 仅允许历史读取，不允许将评测标签及其后代重新作为手册证据。生成前和归档前均核验来源状态。模型调用期间不持有基座写锁，归档时重新核验；失败结果不会作为成功运行入库。

pipeline-run 已由两套现有索引排除，也不改变资料 corpus 身份；模型输入输出不被自动当成下一轮检索证据。完整备份恢复继续使用 `evidence_base.py backup/restore`，恢复后重建索引并运行 doctor。存储字节完整不等于可信服务签名或有身份认证的审核。

## 已执行的验证

`tests/test_model_candidate_runs.py` 覆盖固定响应、真实 loopback HTTP 传输、运行归档、重复导入、篡改及重新计算哈希后的拒绝、错误父关系/许可、旧来源显式历史读取、评测后代拒绝、服务失败不入库以及备份恢复。

加载项目环境后可运行：

```powershell
python scripts/verify_model_candidate_runs.py --run-dir .runtime/model-run-cli-new
```

本机实验实际执行 12 条 CLI、2 次固定响应 HTTP 调用（一个可接受候选、一个 999 V 拒绝），两次 doctor 成功；恢复后运行包与所有 objects/records 字节一致。输入是合成 PDF、输出由实验夹具编写，不是模型识别成绩。逐命令回执、备份与汇总仅保存在本地 D 盘 `.runtime/model-run-cli-20261212/`，不自动公开。

## 与论文、赛题的关系

本工作包为 DocEDA/Hardware Descriptions 所需的候选与来源分层提供可执行记录，为后续选型和参考电路理解保留证据。BEIR 的标签隔离对应评测后代拒绝；没有实施独立标注实验。MuaLLM 多模态检索与 Lost in the Middle 位置效应仍未复现。运行归档是工程治理选择，不是论文性能结论。

真实模型服务、独立手册家族评测、图像电路及拓扑、正式字段复核、嘉立创宿主写入/保存重开和完整四层电源工程仍未完成。8 MiB 运行包上限不是进程内存或 PDF 原生解析的隔离限制。
