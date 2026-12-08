# T00：证据基座代码基线

日期：2026-12-08。开发检出位于 `D:\gptwork\eda-core\eda`。本包迁入现有 Python 基座的最小依赖闭包，不重写存储，不修改 `D:\eda agent\knowledge` 中的权威数据。

发布观测：代码提交 `1786eeff2282fd8fe85eac1bb23aa92983652e01` 已进入远端 main；GitHub Actions 运行 `48039658601` 的行为测试（包含合成链）和阶段反馈检查均成功。机器观测见 [t00-publication.json](evidence/t00-publication.json)。此证据绑定该代码提交，不代表后续提交自动通过。

迁入六份业务脚本、两份只读 UI 文件、三份 JSON Schema、六份原测试、栅格路由原型及一个合成四层夹具、依赖声明。保留既有治理脚本和测试。资料原件、私有运行记录、对象库、索引、模型和备份不发布。路由原型仅为历史算法实验，不代表 C++ 内核、实际四层 PCB、DRC 或制造验收。

从干净 Windows 检出运行，所有项目环境和包缓存均在 D 盘：

```powershell
. .\scripts\project-env.ps1
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt -c requirements-evidence.constraints.txt
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
.\.venv\Scripts\python.exe scripts/verify_public_baseline.py
```

最后一条生成合成 PDF，执行入库、解析、重建、检索、原文定位、JSON 导出、备份及全新目录恢复，并保留 `.runtime/t00/` 材料和公开合成验证摘要。不会访问现有私有库或使用模型。已有输出目录存在时拒绝覆盖，复跑使用 `--run-dir .runtime/t00-repeat`。

依赖 constraints 固定本机直接依赖版本，不是包含哈希的完整传递锁；跨平台兼容性以实际运行结果为准。SQLite 需有 FTS5。PyMuPDF 的 AGPL/商业许可须按最终集成分发方式核对；本包不捆绑该依赖二进制、第三方文档或工程。暂未为整个项目设定统一分发许可证。

`verify_papers.py` 的批处理入口需要调用者自备候选目录，并可能联网查询元数据；其离线单测只验证已有人工核对信息不会被瞬时失败抹去。公开仓库不附真实 inbox 来伪装该批处理开箱即用。

`docs/knowledge` 中迁入的 README、architecture、validation 和实施审计描述原工作区历史范围，其中原论文、运行日志及部分辅助脚本链接仅在原工作区存在。这些历史数值不作为本检出验证证据。当前公开基线验证以 `docs/development/evidence/t00-*` 及 T00 阶段反馈为准。

已知缺口继续进入 T01–T05：真实引文搭配 999V 仍可能通过结构校验、固定切片可能拆表、两路词法不是语义检索、开发 qrels 未构成独立盲测。单测通过不等于 AI 准确率或工业认证。
