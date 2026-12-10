# 嘉立创专业版宿主连接与格式只读诊断（EDA-R88）

日期：2026-12-10。范围仅为本机嘉立创 EDA 专业版连接诊断、当前工程只读查询和一个合成原理图源的官方格式校验。没有创建、打开、编辑或保存任何工程。

## 观测结果

- 安装版与 CLI 均报告 `4.1.117.3627a1cf`；官方 `doctor` 返回 `connected=true`、`versionMatch=true`。
- 会话列表为一个存活的可见桌面会话，路径字段为 `null`。经官方 `invoke` 只读调用 `eda.dmt_Project.getCurrentProjectInfo()`，业务返回值为 `null`，因此当前没有可用的活动工程作为读写/保存重载测试对象。
- 官方 `doc format --search eprj3` 返回 `TYAxisDirection` 格式说明：本地 EPRJ3 源采用 Y 向上语义；说明限定原理图族参与坐标翻转，PCB、DEVICE、FOOTPRINT、BLOB 段不按该规则翻转。该输出是指定安装版本的格式文档，不是对任意版本工程的普遍证明，也未由本轮实际保存重载验证。
- 从既有合成计划生成的 `.esch2` 使用 D 盘路径，包含 38 条记录。安装版官方 `format validate --file` 返回 `ok=true`、0 errors、0 warnings、1 info：`REF_UNVERIFIABLE`，因为该源片段指向未包含在文件内的父文档。CLI 生成器自身仍报告 `host_verification=not-run`、`electrical_verification=not-run`。
- 诊断输出经既有 Python 校验器检查一致。私有原始响应、会话标识、终端日志和合成输出保存在 D 盘 `.runtime/r88/`，均不纳入公开 Git；公开证据只包含脱敏摘要与私有报告 SHA-256。

## 复现与边界

在 D 盘仓库根目录的无 profile PowerShell 中先执行 `. ./scripts/project-env.ps1`，然后复用现有命令：

```powershell
node adapters/jlceda/build/cli.js --cli "D:/Program Files/lceda-pro/lceda-pro.exe" --output "D:/gptwork/eda-core/eda/.runtime/<new-run>/probe.json"
node adapters/jlceda/build/schematic-source-cli.js --input "D:/gptwork/eda-core/eda/examples/jlceda/schematic-source-v1.json" --output "D:/gptwork/eda-core/eda/.runtime/<new-run>/synthetic.esch2"
lceda-pro format validate --file "D:/gptwork/eda-core/eda/.runtime/<new-run>/synthetic.esch2"
```

实际命令输出存于 D 盘私有 `.runtime/r88/`。首次生成尝试因传入相对输入路径而被 CLI 拒绝；绝对 D 盘输入路径后生成成功。官方 CLI 子进程 stderr 另出现 Chromium cache creation 拒绝信息，但命令退出码为0，且格式校验 JSON 明确给出 `ok=true`；这些 stderr 不被解释为校验通过的依据。不要重定向到已有文件。

本工作包只证明该安装版本响应了健康检查、公开只读查询和格式校验。`REF_UNVERIFIABLE` 仍是父工程关系缺口；格式通过不等于工程可编辑、坐标往返正确、宿主持久化、电气/PCB/制造合格。没有进行 D 盘正常宿主隔离部署审计，也没有调用任何写 API。M0–M6、正式四层电源案例和赛题交付仍未验收。
