# 来源绑定的原理图端点计算 v2

日期：2026-12-12。M2/M4进行中。服务于开源模块连接还原，不构成自动模块识别、生成或工程验收。

## 输入与计算

TypeScript复用BoundProject、sourceBindings与现有实例/符号关联，调用者必须显式选择唯一SCH_PAGE UUID。`source-endpoints-cli.js --input` 可接收单文件EPRU或完整EPRJ3文件夹：文件夹要求根目录恰有一个manifest，经既有有界、拒绝符号链接的inventory后调用同一 `observeProject`、端点准备、C++内核及模块消费者；处理后复查全目录文件集合和字节。输出不得位于输入工程内。不会按文档顺序选择图页，也不另建源解析器。

当输入是完整EPRJ3文件夹时，可同时提供 `--knowledge-root`、`--intake` 和 `--binding`。CLI 会在调用C++内核前启动 `scripts/bind_project_observation.py` 的验证模式，重新核对不可变 record、归档 inventory、intake 文件清单、binding 来源报告以及当前目录逐文件字节；任一不一致都会拒绝且不创建输出。验证成功只把 `snapshot_provenance` 写入报告，仍不认证观察语义、模块电气闭包或宿主工程正确性。旧EPRU入口仍可不带这些参数运行。

C++20内核v1保持整数平移；v2先独立归一实例原点、符号局部点和导线的Y轴，再在Y向上坐标系对局部点执行0/90/180/270度逆时针旋转，最后平移。原始坐标单位为sch-raw-0.01inch。精确比较端点与水平/垂直线段内部，二者分开。

格式依据为项目本地easyeda-format技能的REFERENCE/ty-axis-direction、SCH_PAGE/component及SYMBOL/pin文档：缺失轴标记按down，旋转不随轴转换改值。原始字段、默认依据及来源行保留。符号PIN原点是否就是宿主电气连接位置仍为candidate-unverified，尚无真实宿主对照，不能从命中数证明此解释正确。

基础内核从另一分支固定提交13962174e90b57edd4b0177c048893e0ef726ac7的core/endpoint及v1合同/测试选择性移入；没有合并旧来源解析器。v2变换和当前来源适配在本工作包实现。

## 支持边界与拒绝

支持显式非镜像、整数坐标绝对值不超过10000000、四种直角旋转、已解析符号part，以及属于存活WIRE的非零水平/垂直LINE。未知轴、镜像、分数、其他旋转、实例引脚属性均保留观察和原因，不进入支持集合。实例属性当前按组件ID加连字符前缀观察，可能保守阻断，尚未解释其实际语义。其他part和孤立PIN保留。

每次最多4096引脚及4096线段，输入4MiB、深度24、ID512字节、总命中65536。超出整体失败，不截断。C++拒绝重复JSON键和重复ID。CLI限制输入及内核各16MiB、运行15秒、输出16MiB，所有可控路径在D盘，源与内核调用前后核对，输出wx拒绝覆盖且不能位于输入目录。报告包含内核SHA256。调用显式指定的本地可执行文件，哈希不是可信软件签名。

返回合同验证精确键、完整唯一引脚ID、坐标范围、线段/组引用和跨命中类别去重；不会在TS重复实现几何算法。几何值正确性依靠原生内核及黑盒对照，传输校验不等于独立几何重算。

## 真实实验与验收范围

固定swingstate/openbattery-hub提交318d573ba75edd138b06d12b327720457bddc678，EPRU SHA256为61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab，图页e187997236cb4f72b65467e1c5f6316f。125实例、312引脚中215进入计算，312线段中295进入计算，176个WIRE组。97引脚被未解释实例属性阻断，17线段为零长度。188引脚行有命中，共192个端点命中，0个内部命中。仅为当前支持子集的几何观察。

私有输入、报告与日志位于.runtime/same-project-research-20261212、.runtime/same-project-analysis-20261212/endpoints-v2-final.json以及.runtime/source-endpoints-*-tests.txt，不随公开代码发布，新报告尚未入证据库。

不证明同WIRE连续性、交叉/结点语义、全局标签网络、PIN电气位置、引脚焊盘映射、PCB铜连通、模块适用、保存重开、ERC/DRC或制造可用。独立AI复审正文被网关隐藏，本包没有取得有效独立复审结论。

## 复现入口

在仓库根无profile PowerShell中加载scripts/project-env.ps1，运行core/endpoint/build.ps1。在adapters/jlceda目录构建后，执行node build/source-endpoints-cli.js --input D:/.../source.epru --page 精确图页UUID --kernel D:/.../eda_endpoint_cli.exe --output D:/.../new-report.json。输出目录须预先存在。

Python黑盒覆盖严格JSON、随机整数平移、轴/旋转、端点/内部及命中膨胀拒绝；Node覆盖来源、原件不变、覆盖拒绝和异常返回。测试不是AI准确率或工业认证。

## 论文与下一步

本包是确定性几何与来源接入工程。DocEDA、Hardware Descriptions对结构/来源分离的启发不证明上述变换语义；MuaLLM检索、BEIR评测及Lost in the Middle上下文实验不由本包验证。下一步解释实例属性，核查结点/标签和网络连续性，再建立模块边界及宿主生成/保存重开验证。
