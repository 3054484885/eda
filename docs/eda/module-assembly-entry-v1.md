# 专业版模块组装正式 JSON 入口 v1

日期：2026-12-14。状态：M4 进行中；这是执行入口，不是完整自动设计产品。

## 输入与执行

在无 profile PowerShell 中加载 `scripts/project-env.ps1`，构建 `adapters/jlceda` 后执行：

```powershell
node adapters/jlceda/build/owned-assembly-launch.js SOURCE.eprj3 REQUEST.json RUNTIME_ROOT FRESH_OUTPUT_ROOT
```

四个路径均须使用 D 盘绝对路径，输出目录不得存在。源工程须包含 eprj3 清单及全部兄弟设计目录。运行时必须是已核对引擎哈希与固定引导文件的隔离专业版，不能指向用户常用安装目录。入口不会安装或修改引导文件。

请求为 `schema_version:1`、`kind:owned-source-module-assembly-request`，包括 `page` 和 `module`；module 为 `context/placements/candidate/routes`，以及可选的 `boundaryBindings`（最多 128 项，见[边界合同](module-boundary-plan-v1.md)）。完整结构与预检沿用 module-source-assembly-v1。请求最大 1 MiB，最多 128 个放置、2048 条路线；不接受调用者代码。源项目身份是源目录字符串的 SHA256，复制后仅重绑定目录派生的 projectId，页、器件、库及引脚身份不变。

输入不是自然语言选型结果的自动可信证明。模板身份、完整业务属性、引脚及路线仍须满足现有组装合同。当前模板来自目标工程。已有目标网的显式引脚接线已通过单案例持久化和独立回读；跨工程缺库、层级端口和整页 DRC 尚未验收。

## 生命周期与业务结果

复制完整工程、校验复制内容、记录编译文件及执行文件身份后才启动宿主。所有日志、缓存、临时文件及工程副本位于新输出目录。spawn 后同步安装 error/close 监听，再写启动记录；后续异常进入 finally，只终止本次仍活跃的 owned 子进程树。父进程已有 exitCode/signalCode 时不再向其 PID 终止，继续等待 close。未确认退出保留 unknown，禁止重放。

默认 supervisor 截止 110 秒，终止命令自身最多 10 秒，随后退出确认最多 10 秒；操作不具备原子回滚。IPC 同时核对 renderer/session/invocation，结果早到仍须等确认，ack 单独不能构成成功。调用超时不取消已发出的设计操作。

成功要求保存 true、关闭 true、重开页及工程身份匹配、整个模块逐脚网络与全部导线匹配，且宿主释放与窗口销毁证据齐全。输出保留 source/output 文件清单；失败快照若进程退出未确认则标不稳定。源内容变化使报告失败。

CLI 退出码：0=持久化匹配且 DRC clean；2=持久化匹配但 DRC findings；1=不完整或异常。退出码 2 不能视为电气通过。`engineering_verified` 始终 false。

## 验证范围

真实隔离专业版 4.1.128、SDK 0.3.101.420b48f4；正式入口 RC 模块完成保存关闭重开，保留 DRC false。故障注入以 fake child 验证记录写入失败、spawn error、超时、终止失败与延迟 close；没有通过填满磁盘制造真实故障。进程 close 证明本次父句柄及 stdio 已结束，不是 Windows Job Object 对所有脱离后代的穷尽证明。

这是 DocEDA/MuaLLM 相关结构化拓扑与证据回查之后的执行工程工作，不是复现论文模型或证明识别准确率。后续仍须真实功能模块跨工程复用、边界、四层 PCB、仿真与增量改版验证。
