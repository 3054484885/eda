# 专业版原理图文件夹候选

EDA-R71新增[显式模块装配入口](schematic-composition-v1.md)：可把完整模板按明确平移/位号/跨网路径展开，再复用本三文件输出及生成子集回读。旧v1入口保持；父配置folder规则差异、真实宿主与PCB/BOM验收仍未解决。

EDA-R56，进行中。复用R55显式JSON输入生成三份文件：`GeneratedSchematic.eprj3`、`sch/Schematic1/Schematic1.ecfg`、`sch/Schematic1/P1.esch2`。本轮补父原理图和板子/profile关系；没有PCB、BOM、制造文件或宿主验收。仅适用于当前生成器的单板、单原理图、单图页子集。

## 本机读取依据

对本机4.1.117安装内pro-mgr目录4.1.76.b513290e的project-worker.js做只读检查：W3将SCH导出到同名ecfg、图页到父目录esch2；xh使用空owner和folder清单；openFolderProject先从profile.boards重建板子，再扫描ecfg/esch2解析。目录版本号与应用版本分别保留，不能称其为4.1.76应用。原文件不修改，不公开其完整源码。

输出使用固定安全目录名；原输入标题存manifest content，图页名规范为P1。空owner不冒充用户，default_sheet保持空，不把图页UUID当作图框器件。manifest最后独占写入；中途失败保留新目录供检查，不自动覆盖、清理或重试。最后还独立读取磁盘三文件，检查profile、DOCHEAD、META引用和目录标题。此检查不重建网表、不检查电气类型或宿主语义，不替代正式格式工具。

## 运行

使用无profile PowerShell，输出父目录已存在，GeneratedSchematic目录必须不存在：

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
node adapters/jlceda/build/schematic-project-cli.js --input "D:/gptwork/eda-core/eda/examples/jlceda/schematic-source-v1.json" --output-dir "D:/your-existing-parent/GeneratedSchematic"
```

实际输出为candidate、host_verification=not-run、format_validation=not-run。生成器自身不运行格式工具。目录读回一致只是本地文件检查，不是嘉立创宿主回读。

## 已知严格校验冲突

安装内严格工具对父ecfg通过，单文件仍提示板子在文件外；图页提示父原理图在文件外。把manifest板子显式投影为BOARD记录，与父ecfg和图页拼接成临时校验视图后，安装内工具为0错误/0告警/0信息。该视图仅作引用检查，不作为第四份工程文件，不证明manifest解析或宿主导入。

固定技能全文校验器对父ecfg报SCHEMA_REQUIRED(folder)，对临时组合视图报SCH和BOARD两项folder缺失；同技能图元schema/文档与安装工具却不要求这个字段。原失败保留，没有猜值补字段、宽松模式或修改校验器。故双严格交付门槛未过，不能将这份候选宣传为已验证工程。原技能的逐图元SCH META校验通过也不覆盖全文失败。

生成三文件已用现有snapshot-project归档、备份恢复并逐字节比对；两个doctor通过，诊断未进入检索正文。它证明字节保存能力，不证明工程正确性。原始文件及日志保留D盘私有runtime，公开仅合成输入、实现、报告和指纹。

## 下一验收

先查清folder规则版本差异，并按本机正式读取语义处理；再在满足D盘约束的正常专业版环境打开、保存、重开、读取器件/引脚/网络逐项对账。真实四层电源、主动选型和原工程保锁改版继续未完成。DocEDA与Hardware Descriptions仅提供表示分层和精确身份的启发，本轮不是论文算法复现或AI准确率实验。
