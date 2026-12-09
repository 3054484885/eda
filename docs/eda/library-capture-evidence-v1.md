# 库采集报告独立校验与恢复

EDA-R41。复用既有不可变对象/记录、诊断归档工具与索引隔离。输入合同为`knowledge/schemas/jlceda-library-capture-v1.schema.json`，固定JS模板及五项文档调用保存在`knowledge/config/jlceda-library-template-v1.json`。Node测试核对实际构建模板与该文件一致。

Python校验器不运行捕获的代码。它独立解释成功trace，核对操作顺序、参数、身份、跨库关联、子部件清单、前后器件/工程与基本坐标，再重算summary。外层复用工程树校验器，核对完整预检、文档调用顺序、原始stdout与解析值、固定invoke及二进制指纹。任意自填summary不能替代重算。

成功报告须逐行校验。失败报告保留incomplete；其部分资产不成为成功提案。Schema约束外层形状，payload和summary的关系由独立代码检查，不能只跑Schema便声称通过。当前失败trace内部尚未逐步重演失败原因；只能诊断归档，不得消费部分行进行设计。

无profile PowerShell，在仓库根目录：

```powershell
. ./scripts/project-env.ps1
python scripts/verify_jlceda_library.py --report D:/exchange/report.json
python scripts/verify_jlceda_library_roundtrip.py --report D:/exchange/report.json --run-dir .runtime/new-library-roundtrip
```

run-dir必须是当前检出.runtime之下不存在的新目录。工具通过已有kb.add归档固定模板与原报告，派生关系绑定模板；备份恢复后核对原字节、状态、doctor及零检索单元。pipeline-run只作为诊断，不当资料字段索引。不覆盖已有权威记录，也不升级为工程验证。

本轮用Node产生的跨库双部件合成成功报告，以及本机官方CLI实际断连报告，分别执行Python独立校验和新建归档恢复；成功/失败状态分别保留。真实库资产、物理pin-pad、识别准确率、DRC与用户四层工程均未验证。

早期R40断连文件的tree_report.request带额外库标识，本轮独立合同拒绝它；最终R40源码已限定工程树请求三字段。本轮重采而不改旧文件。一次专项Node测试从错误目录加载环境脚本失败，导致临时夹具使用默认路径；该次测试不作通过证据，夹具由finally清理，修正相对路径后D盘专项通过。后续命令继续先核对环境脚本加载成功。
