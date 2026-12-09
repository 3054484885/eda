# M2-C：扫描页 OCR 候选与检索合同

EDA-R22 将 OCR 作为独立候选来源接入 JSON 证据基座。原 PDF 和旧结构记录保持不变；新候选记录直接关联来源 PDF、结构修订、模型资产及准确的页面图像。实现位于 [ocr_candidates.py](../../scripts/ocr_candidates.py)，唯一交换合同为 [ocr-candidates-v1.schema.json](../../knowledge/schemas/ocr-candidates-v1.schema.json)，固定资产清单为 [rapidocr-v1.json](../../knowledge/config/rapidocr-v1.json)。

## 数据和状态

- 只默认处理结构记录标记为 `OCR_REQUIRED` 的扫描页；也可显式指定 1-based 页码。每页保存原始 PDF 点坐标、OCR 像素多边形、识别分数、DPI、页面像素大小、图片字节记录、来源 SHA-256 和模型资产哈希。入库时按页创建独立版本记录；后续批次只替代同一结构修订下的同一页，因此分批处理不会让此前页面退出活动索引。
- OCR 文本以 `ocr_candidate` 类型加入重建索引。search/context 明确显示 `candidate-unreviewed`；模型分数没有校准，不改变字段审核、器件身份、单位或工程状态。候选可帮助定位原文，不能直接作为参数断言或电气计算输入。
- 检索解析时从不可变候选 JSON、原始 PDF、结构记录和本次确切渲染图重建单元。任一父记录被替代或页面/图像身份不符，候选停止进入当前索引。SQLite 仍是可重建缓存。
- `--root` 与 OCR 临时 PNG/JSON 均由实现强制限定在 D 盘项目目录的 `.runtime/tmp`；即使调用进程的 TEMP 指向其他盘，也不会把本项目临时资料写到 C 盘。
- 检测到的框仅表示文字区域。当前不识别表格行列、图中引脚、参考电路拓扑、脚注适用关系或电气语义。OCR 空结果和页级错误分别保留，不补造文字。

## 本地部署

在 D 盘仓库根目录的无 profile PowerShell 中运行。项目环境会将临时目录、PIP 缓存、Python 缓存和模型缓存定向到 D 盘：

```powershell
. .\scripts\project-env.ps1
& .\.venv\Scripts\python.exe -m venv .runtime\ocr-venv
& .\.runtime\ocr-venv\Scripts\python.exe -m pip install -r requirements-ocr.constraints.txt
New-Item -ItemType Directory -Force .runtime\ocr | Out-Null
& .\.runtime\ocr-venv\Scripts\rapidocr.exe config --save_cfg_file .runtime\ocr\config.yaml
```

将 `.runtime/ocr/config.yaml` 中 `Global.model_root_dir` 设为仓库内 `.runtime/ocr/models` 的绝对 D 盘路径，之后显式执行：

```powershell
& .\.runtime\ocr-venv\Scripts\rapidocr.exe download_models --config .runtime\ocr\config.yaml
```

`knowledge/config/rapidocr-v1.json` 中锁定 RapidOCR 3.10.1、ONNX Runtime 1.32.0、中文/多语种 PP-OCRv6 small 检测与识别、PP-OCRv4 方向分类、CPU provider、逐文件 SHA-256/字节长度。运行器在推理前后都校验模型文件；推理阶段不下载、不访问网络，也不执行模型仓库脚本。软件和该模型仓库当前声明 Apache-2.0；分发模型文件时仍应携带相应上游归属和许可声明。

## 运行

已先用 `evidence_base.py parse-pdf <pdf_record_id>` 创建结构记录。若结构中存在 `OCR_REQUIRED` 页，执行：

```powershell
& .\.runtime\ocr-venv\Scripts\python.exe scripts/ocr_candidates.py --root knowledge run `
  --structure-id <structure_record_id> `
  --model-dir .runtime/ocr/models --dpi 180
& .\.venv\Scripts\python.exe scripts/evidence_base.py --root knowledge index
& .\.venv\Scripts\python.exe scripts/evidence_base.py --root knowledge doctor
& .\.venv\Scripts\python.exe scripts/evidence_base.py --root knowledge search "输入电压" --filter kind=ocr_candidate
```

CLI 返回 `record_ids`，每个 ID 对应一个页级候选修订。重跑某页会替代该结构修订下同一页的旧候选，其他页保留活动状态。验证索引后回到结果给出的 `preview_record_id` 原页图检查识别框和原图。`context` 输出会把 OCR 来源标记为未复核候选。更换结构记录、模型、参数或识别代码都需生成新候选并重建索引；旧对象不会被覆盖。

## 研究依据与本轮实证边界

DocEDA 对文档版面、图像和结构化证据分离的做法支持保存文字框与原页的对应关系；MuaLLM 的回原图/原文思路对应候选回看入口；Lost in the Middle 支持在模型证据包中把候选状态显式呈现。这些论文不证明 PP-OCRv6 在器件手册上的识别效果。文件格式、哈希门禁、CPU限制和候选状态是本项目合同选择。

已用实际本地模型对一张人工生成、英文、光栅化的两行扫描页完成运行；得到两条文本框，测试检索、上下文状态、原件解析、对象归档、备份恢复、重建与doctor，恢复前后候选排名一致。这只是接线和数据完整性实验，不是字符准确率测量、真实手册评测、中文/表格/脚注验收或工程师审核。真实电源项目输入到位后，另建家族隔离的标注集评估字符/区域准确性和参数语义支持。
