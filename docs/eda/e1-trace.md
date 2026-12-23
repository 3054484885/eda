# E1 原始跟踪与单页采集

适用范围为 D 盘的 64 位 Windows、PowerShell 7.4 以上、Node 22 以上和具有相应 ETW 权限的会话。使用无配置文件的新进程，避免复用已加载的旧类型。私有 ETL 包含系统范围内的进程和文件事件，只在 D 盘保存。校准和真实运行各用独立会话。

## 复跑合成校准

从仓库根目录执行。校准仅使用 Node 哨兵，不需要启动嘉立创。

~~~powershell
. ./scripts/project-env.ps1
$result = & ./scripts/run-e1-trace.ps1 -Canary | ConvertFrom-Json
$dir = Join-Path 'D:\' $result.run
python scripts/e1_verify_canary_trace.py --etl "$dir/source.etl" --receipt "$dir/receipt.json" --canary "$dir/canary.json"
if ($LASTEXITCODE) { throw 'E1 calibration failed' }
~~~

验证器要求原始 ETL 摘要、文件头、STOP 统计、同次 D 盘映射、三层父子进程和三组文件操作一致。合成样本上限 128 MiB。控制器以 1024 MiB 为文件上限，达到上限、丢事件或记录不完整时不能以已采到的片段放行。

## 单页真实运行

先确认已有办公实例退出，逐文件核对专用运行时及适配器，使用完整来源副本。由操作方在内存中构造 $capture 参数表，传入 run-scoped-host-export.ps1 所需的 RunName、SourceRoot、InventoryReceipt、ReferenceReport、RuntimeRoot、ExecutableSha256、EngineSha256、AcquisitionRevision、ManifestName、BoardUuid、PageUuid，并将 ArchiveOnly、CapturePageSource、CaptureEnet 设为真。只从冻结输入和已审查的本地配置取值。不得将工程内容直接展开为参数表。

~~~powershell
. ./scripts/project-env.ps1
$preview = & ./scripts/run-scoped-host-export.ps1 @capture -PreflightOnly | ConvertFrom-Json
if ($preview.concurrent_host_count -ne 0) { throw 'EDA active' }
$planned = $capture.Clone()
$planned.ExpectedCaptureProjectUuid = $preview.expected_project_uuid
& ./scripts/run-e1-trace.ps1 -ScopedParameters $planned -Verbose
~~~

已冻结预检回执时先比对原有身份，运行名和路径变化会改变预期 UUID。控制器再做一次预检，实际启动器仍保留并发检查。独立保存跟踪目录和工作树 .runtime/scoped-host-<运行名> 下的 launch.json、lifecycle-observation.json、原始工程清单、运行时摘要、阶段日志和原始工件。用控制器 PID、宿主 PID、父子进程、运行名和时间窗交叉核对。必须另行核对所有卷上的写入、代写归属及运行后残留。合成验证器只接受哨兵，不能验证真实宿主。

## 异常处理

任何失败先看本次 receipt.json 及进程状态。若 STOP 非零或会话异常中断，用 logman query -ets 对照本次唯一会话名、目录和启动记录，确认本次会话仍活动才按原名称停止它。不要停用其他会话。保留原始失败回执，外部补停不能将失败改记为成功。超时或残留进程未解释前禁止自动重试。

ETW 字段和停录调用参考 [EVENT_TRACE_PROPERTIES](https://learn.microsoft.com/en-us/windows/win32/api/evntrace/ns-evntrace-event_trace_properties) 和 [ControlTraceW](https://learn.microsoft.com/en-us/windows/win32/api/evntrace/nf-evntrace-controltracew)。后续按 [E1–E6 计划](../architecture/m4.1-n1b-4e-execution-plan.md) 验收。
