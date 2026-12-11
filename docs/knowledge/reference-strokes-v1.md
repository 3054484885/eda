# 参考图栅格线段观察 v1

EDA-R136 进行中。该前端为自动参考识别提供源页图形观察，不输出器件、引脚或电气网络。它没有接入嘉立创原理图生成器。

`scripts/reference_strokes.py` 接收当前原始PDF记录、物理页号和显式PDF裁图框。以2倍灰度渲染、阈值224、至少12像素的水平/竖直连续游程形成边界框；相邻行的重叠游程聚合，断线不补齐。横竖框相交只产生 `electrical_connection: unknown`，并非真实像素连通或结点识别。文字、符号边框、电容极板可能进入结果。

结果保留源记录/哈希、PDF裁图、渲染像素哈希和整数原点、像素与PDF坐标、实现/Schema/依赖版本。沿既有不可变对象和记录保存；重放重算并比较规范字节。当前来源替换、评测隔离依赖、篡改、错误角色或不兼容实现会拒绝。候选保持未审和不授权设计。没有跨版本迁移承诺。

输入限制为16MiB PDF、256页、未旋转页、4Mi像素；2048条线段、4096处框接触、每方向65536游程。预算约束不能替代PDF解析进程隔离。仅D盘写入；resolve输出独占创建且必须位于权威基座之外。

```powershell
. ./scripts/project-env.ps1
python scripts/reference_strokes.py --root D:/path/store derive --source RECORD_ID --page 1 --bbox 10 20 200 300
python scripts/reference_strokes.py --root D:/path/store resolve --record DERIVED_ID --out D:/path/observations.json
```

真实已见AMS1117手册裁图产生43条线段、38处未知接触。阈值160漏掉浅灰导线，224在该页恢复这些线，但原图叠加仍显示文字和轮廓误检。同页既有CPU OCR选中15条文字候选，其中端口圆圈混入 `VINO`/`OVOUT`，`C1+`混入极性。未将这些字符串清洗为网络或器件身份；没有识别准确率结论。

线段原库两记录恢复重放一致；补结构/OCR后六记录、181检索单元，原库与恢复库doctor通过。PDF、原始OCR、叠加图、模型及备份只保留D盘私有运行目录，公开摘要见[阶段反馈](../progress/2026-12-11-EDA-R136.md)。

DocEDA启发图像与拓扑分层；本实现并非其GAM-YOLOv8或拓扑恢复复现。下一步需结合OCR、器件检测、脚号及连接语义，采用独立的新自动候选方法标识，不能把自动输出标为既有显式视觉转录。真实物理库、可读原理图、PCB、仿真及保锁改版继续未验收。
