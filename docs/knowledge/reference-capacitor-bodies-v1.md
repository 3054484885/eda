# 相向引线与电容极板候选 v1

R149 推进参考电路理解的多类边界识别。实现为 `scripts/reference_capacitor_bodies.py`，权威合同为 `knowledge/schemas/reference-capacitor-bodies-v1.schema.json`。输入为同源、有效修订的栅格线段和 OCR；从原 PDF 重渲染并核对样本哈希，没有预填元件框、容量、极性或正确网络。

算法在 C 开头完整位号附近寻找两段相向且近轴的引线，检查两端连续横向极板和中间空白间隙。竖向直接处理，横向转置处理后回投原图。文字高度采用原 OCR 高度，不随转置改变。末尾 `+`/`-` 仅作为可能混入位号的字符保留，不能用来赋予极性。

每条极板必须是跨过引线轴的连续墨迹；两个断开的文字片段不能凑成一条极板。仅用两条极板的连续段确定横向边界，避免附近独立文字扩大掩膜。仍然可能误检其它符号或文字，连续墨迹也不证明是电容。

本实现采用固定尺度2、文字高10–24像素、引线间隙2–14像素、引线轴偏差不超过2像素等开发阈值；源线段至少12像素。支持域有限，并未解决任意缩放、斜向符号、无位号、OCR漏字或所有弧形极板。200,000次显式操作预算、32个候选和32Mi累计试验像素限制不代表操作系统内存隔离或严格运行时限。

`support_stroke_ids` 保留两段源引线；`bbox_pixel` 为原render局部半开框，`bbox_pdf` 和 `port_observations` 为PDF points。相交观察沿用R148语义。每个候选独立交给现有路径消费者，保留源符号框；没有在生产实现中自动联合采用所有mask。

容量、极性和电气身份仍为 unknown，拓扑为 not-extracted，设计使用为 not-authorized。不能将两端口自动命名为正/负，不能将像素共同区域认定为电气网络。

## 来源与验证

使用既有不可变对象/记录、写锁、OCR依赖、许可、修订及评测隔离。报告保留本实现、Schema、被动元件mask消费者和路径实现指纹。resolve重建并逐字节核对；来源失效、伪造支撑线段、极板间距或极性不能通过重放。仅Schema校验不证明识别正确。

10项专项测试覆盖横/竖方向、平板/弧形极板、非零原点和平移、断线/单极板/桥接/断开文字反例、位号竞争、预算、PDF归档恢复、伪造、来源更新及失败CLI不留下空输出。全仓启动时新版为9项，最终CLI调整和第10项另跑专项，范围见阶段报告。

真实AMS已见开发页最终保留固定输出图的C1+/C2两候选；可调图右侧C2未通过连续极板条件，另一电容位号未完整识别。早期宽松规则曾保留3个候选，不能用早期结果替代最终实现。TI/ST两页无适用C位号候选，不能称跨文档成功。三库索引/doctor与AMS恢复重放结果见阶段证据。

另有私有开发诊断将两个电容假设联合mask，观察到三个固定输出图区域分别涉及输入端、输出端和共同返回端；这只是像素共同区域观察，未有独立拓扑标签、器件身份/容量/极性或物理脚映射，未作为生产电气候选归档或送往嘉立创。

DocEDA物理第4页的检测/二值连通分层提供动机，未复现GAM-YOLO或论文准确率。MuaLLM回源在原PDF重放中体现，BEIR独立标签及Lost in the Middle实验未新增。扫描阈值、JSON合同与语言边界属于工程决定。

下一消费者是边界、端口、值和完整pin-net候选的组装，经真实库映射接既有嘉立创TypeScript生成/回读链。尚无新增宿主绘图、可读图面、四层PCB、仿真、制造或保锁验收。

## 命令

在项目根目录的无profile PowerShell中：

```powershell
. .\scripts\project-env.ps1
python scripts/reference_capacitor_bodies.py --root D:/path/to/store derive --strokes <record-id> --ocr <record-id>
python scripts/reference_capacitor_bodies.py --root D:/path/to/store resolve --record <record-id> --out D:/path/to/new-report.json
python scripts/evidence_base.py --root D:/path/to/store index
python scripts/evidence_base.py --root D:/path/to/store doctor
```

输出新建于权威库之外；私有PDF、OCR、运行库、模型及备份只留D盘。
