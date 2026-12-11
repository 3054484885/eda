# 双方向锯齿本体候选与路径试验 v2

R147 为 P1 自动参考电路理解的前置实验，尚未完成 P1/P2。实现见 `scripts/reference_passive_bodies_v2.py`，权威合同为 `knowledge/schemas/reference-passive-bodies-v2.schema.json`。v1 实现及合同保留，不将历史记录升级为新版解释。

输入仍为同源、有效修订的栅格观察与 OCR 记录。程序从原 PDF 重渲染并核对像素哈希，不接受预填正确元件框、器件目录或期望网络。它仅围绕 R 开头完整位号，在原始文字高度 10–24 像素范围内寻找有直引线支撑的竖向和横向锯齿。矩形电阻、电容、二极管、斜向本体、漏掉或没有位号的器件尚不支持。

横向扫描使用图像转置，但保持**原 OCR 文字高度**作为尺度和搜索半径，不把转置后的文字宽度解释成文字高度。不做插值、放大或旋转纠正，因此没有消除固定像素阈值的尺度限制。双方向和全部位号共用 2,000,000 次显式扫描操作预算；32 个位号、32 个候选和累计 32 Mi 像素试验上限不因方向翻倍。该操作计数不是全部 CPU 指令或严格运行时间上限。

`bbox_pixel` 是原 render 的局部半开像素框，横向观察已回投；`bbox_pdf` 与 `port_observations` 为加上原 render 原点后除以尺度的 PDF points。`baseline_pixel` 在竖向本体表示局部 x，在横向本体表示局部 y。`text_height_pixel` 始终为转置前 OCR 框高。`missing_scanlines`、`sampled_scanlines` 以扫描方向计，不能统一叫图像行数。

每个候选分别交给 R145 `observe_array`，竖向使用上下边端口，横向使用左右边端口。原有 IC 符号框、基线路径和单候选试验都保留；不联合采用所有掩膜。多个位号可指向同一图形，保留每个来源候选，不以距离强行消除歧义。端口是几何假设，像素分离不证明器件真实存在，像素连通不证明电气连接。

所有结果继续为 `candidate-unreviewed`、`electrical_identity=unknown`、`topology=not-extracted`、`design_use=not-authorized`。本轮没有嘉立创工程消费者，因为尚未恢复足够可信的完整 pin-net；后续经器件身份/库映射和网络核对接已有 TypeScript 官方宿主适配器，不能把这些坐标直接作为 EDA 设计坐标。

## 来源、重放与运行

沿用原基座锁、不可变归档、原料许可、OCR 依赖及评测隔离；实现指纹包含本实现、Schema 和 R145 路径实现。来源更新或指纹改变时原报告不能冒充当前重放成功，需要从原输入生成新记录。不要直接编辑已归档对象。

```powershell
. .\scripts\project-env.ps1
python scripts/reference_passive_bodies_v2.py --root D:/path/to/store derive --strokes <record-id> --ocr <record-id>
python scripts/reference_passive_bodies_v2.py --root D:/path/to/store resolve --record <derived-id> --out D:/path/to/new-report.json
python scripts/evidence_base.py --root D:/path/to/store index
python scripts/evidence_base.py --root D:/path/to/store doctor
```

在无 profile PowerShell 中执行。输出文件必须全新且在权威库目录之外。私有 PDF、OCR、图像、证据库和备份仅留 D 盘，不自动公开。

## 研究与验收边界

DocEDA 物理第 4 页分离元件检测与二值连通区域分析，支持研究这种组件边界与路径分层。本实现没有复现 GAM-YOLO、多类检测或作者图转电路准确率；扫描阈值、坐标策略、JSON 和版本管理属于本项目工程决定。MuaLLM 的回源思路体现在复查原页；BEIR 独立标签、Lost in the Middle 上下文实验并未在本轮实现。

合成验证覆盖双方向、原文字宽高不同、非方形图、非零原点、平移、混合方向与位号竞争、直导线反例、共享预算、PDF 归档/恢复和篡改/来源失效。它们不能替代未见文档上的独立标签。真实 AMS 开发页仍仅 RF2 检出、RF1 漏检，TI/ST 无适用位号；完整网络与嘉立创可编辑原理图验收保持未完成。
