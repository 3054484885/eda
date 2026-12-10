# EPRJ3 完整快照成员来源 v1

指定完整 `eda-project-bundle` 记录和清单中的精确相对路径，生成 `pipeline-run/unverified` 成员来源记录。成员字节保留不变，父记录绑定完整快照，继承许可，metadata 保留成员路径、清单哈希与 `byte-source-only`。不把源码当成可检索自然语言或工程批准。

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe scripts/evidence_base.py --root 'D:\eda agent\knowledge' import-project-member <snapshot_record_id> sch/Schematic1/P1.esch2
```

入口先核验快照记录、对象哈希、ZIP 完整成员集合、逐成员长度/哈希和唯一根 EPRJ3；再按精确路径取字节，不向文件系统解压源路径。非法路径、缺失成员、未选中的兄弟文件损坏也拒绝，不生成成员记录。展开上限128 MiB、单成员16 MiB、10000 ZIP成员；这是有界支持范围，不是容量验收。下游原生读取器仍有独立预算和格式支持限制。

重复同父快照与成员导入得到同一记录；改变工作目录原件不影响已归档字节。后续原生观测应以成员记录为父来源，保留原生页/行/字节定位。该入口不推断导线、网络、封装物理映射，也不验证宿主打开保存重开、ERC/DRC、仿真或制造。

R96 在历史双层 SHTC3 快照上实际导入 SCH 205088字节及 PCB 132313字节。现有 TS 构建成功；SCH 库存为13文档、5实例、11实例引脚、网络归属unknown。旧PCB解析器因不支持的原生记录拒绝，失败原文不删改。原始文件、完整观测和失败结果只留D盘私有基座及runtime；这不是四层电源案例验收。

论文关系：DocEDA/Hardware Descriptions启发原始字节与派生表示分离；ZIP校验、版本与失败策略是工程决定。没有复现论文抽取算法或测量AI准确性。
