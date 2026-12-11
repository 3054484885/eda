# 参考电路符号框外像素路径候选 v1

R145针对嵌入图像电路无法由PDF原生直线覆盖的问题，消费现有 `reference-strokes-v1` 与 `reference-symbols-v2`。唯一输出合同为 `knowledge/schemas/reference-raster-paths-v1.schema.json`，入口 `scripts/reference_raster_paths.py`。这是PDF图像证据处理，不是另建Python设计计算内核。

实现按原始PDF字节重新渲染同一区域，逐项核对已有渲染摘要。对所有已观察符号框（包括withheld）屏蔽外扩两像素的区域，避免元件外框把引线误连。对剩余灰度小于224的像素做四邻接行程连通分析，不膨胀、不修补间隙、不连接仅对角接触。每条引线从框边向外偏移五像素，采样3×3窗口，保留零、单一或多个像素区域。参数为固定开发启发式，并非电气规则。

JSON保存原始来源和栅格/OCR依赖、帧掩膜、引线探针、命中区域包围框、像素数、行程数及区域内引线成员。像素区域身份按几何排序，不依赖并查集根；未被引线命中的区域仅计数，不全文输出。最多四百万像素、二十万行程、二百万次显式扫描操作、8192条引线及8MiB报告；这不等同操作系统内存/时间隔离。

同一像素区域可能经过电阻、二极管、文字、交叉导线或其他符号，**不能解释为同一电气网络**。仅已发现矩形框被屏蔽；漏检和非矩形元件仍在图像中。输出固定 `electrical_connection=unknown`、`topology=not-extracted`、`design_use=not-authorized`。无命中不表示开路、NC或没有引线；withheld不升级。

```powershell
. .\scripts\project-env.ps1
python scripts/reference_raster_paths.py --root D:/path/to/store derive --strokes STROKE_ID --ocr OCR_ID
python scripts/reference_raster_paths.py --root D:/path/to/store resolve --record RESULT_ID --out D:/path/to/new-report.json
```

derive在单一写锁下验证依赖并归档，关系沿用不可变对象/记录；resolve从源PDF重渲染并重算，不把旧算法结果升级。全部运行/临时文件仅D盘；OCR为既有归档观察，本轮未运行新模型。

AMS1117已见开发页的六条引线命中五个像素区域，一组含两条引线；这只证明路径候选可被观测。没有独立拓扑标签，不报告准确率。下一消费者需要识别并切断非导线元件图形，联合端口/脚号及连接标记生成可审阅pin-net候选，再交给既有嘉立创原理图消费者。当前未生成任何SCH/PCB或制造文件。

DocEDA提供图像/拓扑分层研究动机，MuaLLM提供回原页证据方向；固定阈值、掩膜、探针和四邻接为本项目工程实验，不宣称论文复现。BEIR独立标签、Lost in the Middle位置实验与跨厂商识别准确性本轮未验收。
