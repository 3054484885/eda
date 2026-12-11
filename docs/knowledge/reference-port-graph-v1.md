# 多类本体与端口的像素关系图 v1

R150 将既有矩形符号、R148锯齿本体和R149极板本体放入同一次像素路径观察，形成可回查的端口—区域二部图。实现为 `scripts/reference_port_graph.py`，权威合同为 `knowledge/schemas/reference-port-graph-v1.schema.json`。仍不是电气网络或可制造设计。

输入是同源、同页、同区域、同OCR与线段记录的两种本体派生记录。程序先重放两记录，再从原PDF渲染，复用既有符号与四连通像素消费者。不同输入身份、修订失效、评测污染、许可或依赖不符均拒绝。无需手填正确电路框、器件目录、网络或端口映射。

## 图与歧义

所有矩形符号框继续屏蔽，包括withheld框。被动元件框本轮作为**联合反事实掩膜**加入，不代表采用其器件身份。每个组件分配带类别前缀的观察ID；每个端口ID为组件ID和来源引线ID组成的JSON二元组，避免字符串分隔符碰撞。

`components`保留来源框、类别假设和OCR观察。完整OCR字段先投影为id/text/bbox，原记录仍保留完整响应与置信度；首次真实运行发现此处字段形状漂移，已补专门测试。

`ports`保留方向、PDF位置、脚号文字观察、探针状态和全部命中区域。脚号文字不是已确认物理脚，`electrical_pin`仍为unknown。没有命中时保留空数组及missing计数，不转换为NC；多个命中逐一保留，incidence标记ambiguous-regions。`shared_regions`是多端口共享像素区域，不叫net。

同一图形被多个位号观察到时不合并器件；body-mask-overlap显式保留。OCR框与本体相交也保留冲突。联合mask可能切除真实线路或漏掉未知元件，唯一探针命中不证明线路语义正确。交叉无连接、远程标签、隐藏脚、漏检和值/极性仍未解决。

## 实验边界

专项覆盖联合关系、缺失/多重探针、同体竞争标签、完整OCR字段投影、归档恢复、伪造覆盖数、错角色、评测依赖和来源修订。合成正例经真实PDF渲染入库，不能用空白夹具声称正向识别。实现不新增模型推理，消费已有OCR。

真实AMS已见页得到6个组件观察、14端口，14端口均命中一个像素区域；5组多端口共享区域，3处OCR重叠观察。包括两个矩形符号、两个锯齿和两个极板假设。固定输出图三组像素关系具有后续拓扑组装价值；可调图仍缺少电容和脚号，不生成完整电气候选。TI/ST结果与doctor、恢复、全仓实测见阶段报告，不能由开发页推断独立准确率。

所有状态保持candidate-unreviewed、topology=not-extracted、design_use=not-authorized，电气覆盖not-established。报告与实现/Schema/符号/路径指纹绑定，通过既有不可变对象和记录入库，不手改旧版本；索引重建后doctor，备份恢复再重放。

DocEDA的元件检测/连通分析分层是研究动机，没有复现作者检测器或准确率。MuaLLM回源用于原图重放；BEIR独立标签及Lost in the Middle实验未新增。JSON、联合反事实与冲突策略是工程决定。

下一消费者须确认组件身份、脚号和值并处理未覆盖图形，建立完整候选网络及独立核对，再通过新方法合同接已有嘉立创生成/回读链。不得冒充现有explicit-visual-transcription输入。本轮无新增宿主写入、可编辑原理图、四层PCB、仿真制造或保锁验收。

## 运行

在无profile PowerShell的项目根目录：

```powershell
. .\scripts\project-env.ps1
python scripts/reference_port_graph.py --root D:/path/to/store derive --resistors <record-id> --capacitors <record-id>
python scripts/reference_port_graph.py --root D:/path/to/store resolve --record <record-id> --out D:/path/to/new-graph.json
python scripts/evidence_base.py --root D:/path/to/store index
python scripts/evidence_base.py --root D:/path/to/store doctor
```

结果新建于权威库之外；原PDF、OCR、库、详细图和备份仅留D盘，公开代码只附脱敏摘要。
