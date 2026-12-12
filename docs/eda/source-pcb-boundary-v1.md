# PCB 源走线区域裁剪候选 v1

承接源模块和焊盘中心工作，新增 C++20 `eda_pcb_boundary_cli`，按调用者声明的矩形对 LINE 中心线作精确有理数裁剪。用于观察线路跨出候选区域的位置，尚不是功能模块自动边界、铜归属或迁移计划。

## 输入、输出与范围

`preparePcbBoundary(project, pcbUuid, componentIds, region)` 先提取显式源模块，传输所触及非空网络的 LINE。region 恰好含四个字段：

```json
{"schema_version":1,"unit":"mil","bounds":[[1200,650],[1500,1000]],"evidence":"说明选择区域的依据，不能据此认证功能归属"}
```

源坐标及线宽必须精确表示为 0.0001 mil 整数，绝对值最多 10000 mil；矩形须正面积，最多8192条线段。未知几何不舍入，非LINE对象保留在 `unsupported` 及完整源模块中。

内核 stdin 接收 schema_version/unit/bounds/segments；每条 segment 包含 id/net/layer/width/start/end。输出 relation 分别为 outside、contained、clipped、point-touch，保留原线宽/层/网络、闭区间参数、裁剪中心线及边界边名。分数用 numerator/denominator 十进制字符串编码，避免 JS Number 丢失精度。反向线段保持原方向，角点相切只报告一个位置。边界重合线段的边界点只报告裁剪端点，不表示整段边界已离散化。

线宽仅保留，未计算扫掠铜区域；中心线在矩形外不证明铜在矩形外。焊盘、过孔、圆弧、铺铜、间距、电气连通均未求解。边界点不能自动升级为电气端口。不同层的结果分别保留，但没有层间连通分析。

## 实际调用

```powershell
. ./scripts/project-env.ps1
./core/pcb-transform/build.ps1
node adapters/jlceda/build/source-pcb-boundary-cli.js --input D:/inputs/source.epru --pcb PCB_UUID --components '["PCB_COMPONENT_ID"]' --region D:/inputs/region.json --kernel D:/tools/eda_pcb_boundary_cli.exe --output D:/outputs/fresh-boundary.json
```

运行前须已构建 TS。CLI 检查D盘路径、输入前后字节、内核退出和结构化返回、结果身份；新输出以wx创建，拒绝覆盖。运行报告记录内核/区域/请求/响应哈希。结果检查是传输与结构检查，不独立证明裁剪数学；数学由独立Python Fraction基准对照。CLI不写宿主、不授权Apply。

真实开发实验：固定源包SHA256 `61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab`，U5/e58，开发者选择上述矩形。197条同网LINE中184条outside、8条clipped、5条contained，8个边界位置；609个非LINE同网对象未裁剪。原始材料在 `.runtime/pcb-boundary-real-20261212/`，不公开。报告SHA256 `9251547e8b813a912205dd5d83750356cfb70296361074f70a3a6469720c2594`。该区域是开发实验输入，没有认证模块归属。

## 验证与后续

Python独立基准枚举线段参数候选后用Fraction比较，覆盖900条种子正反向线段、穿越、贴边、相切、分数交点和极端坐标。TS覆盖原始线宽/网络/层保持、非LINE保留、精度拒绝、真实内核和返回篡改拒绝。测试不等于宿主几何、DRC或制造验收。

DocEDA启发源表示与拓扑分层；矩形裁剪、定点传输和合同为工程实现，不宣称复现论文模块识别。后续仍须功能归属、实体铜与层间连接、目标网格/网络/层映射以及真实宿主保存重载验证。不得直接把裁剪结果写回原工程，亦不得自动把分数交点舍入后作为可制造路线。
