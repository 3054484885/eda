# PDF 原图到模型输入 v1

2026-12-12，M2 研发工作包 VISUAL-INPUT。该接口填补原模型接口只能输入文字的缺口，供后续引脚图、参考电路与参数表识别使用；完整识别与嘉立创绘图目标继续保留。

`scripts/visual_evidence.py::build_visual_messages(pdf_bytes, pages, task=..., dpi=120)` 返回模型 messages 和不含图片字节的 manifest。输入为调用者明确提供的 PDF 字节和物理页号，不接受来源文本中的文件路径或 URL。每次 1–8 个不重复物理页，页号从 1 开始；全部渲染成功才返回。源 PDF 上限 64 MiB，72–200 DPI，每图不超过 600 万像素或 4 MiB PNG。

清单包含 PDF SHA-256、PyMuPDF 版本、物理页号、原旋转、未旋转 PDF points 页边界、像素大小、DPI 和 PNG SHA-256。程序去旋转后渲染完整页，以覆盖 PDF 矢量电路图；不会把 PDF 内嵌位图库存当作完整电路图片。清单仅描述此次输入，未验证来源记录当前有效性、身份或许可证，不是可导入的字段记录；调用者仍须从基座核对来源资格。

`scripts/llm_provider.py` 在原文字消息之外接受 user 多模态 parts：text 和 image_url。图片只允许内联 base64 PNG，detail 为 auto/low/high；拒绝远程图片、本地文件 URL、未知 part、非法类型、不可解码 PNG、超限图片与超过 12 MiB 的整体请求。PNG 先检查尺寸预算，再实际解码核对尺寸。此客户端保持一次请求、不重试、固定证据系统规则及返回 JSON Schema 验证；兼容服务是否支持视觉输入、图像清晰度、上下文容量和推理正确性需分别实测。

清单进入文字 part，每张图片前有本次页引用 P0006 等。这不是图中元件/引脚/导线的空间标注，也不能证明模型响应中的引用支持其主张。当前不做 OCR、自动选页、图注配对、裁图、拓扑识别、字段导入、索引修改、EDA 写入或工程状态升级。

本次修改改变了 provider 实现哈希。旧模型运行依原有完整指纹规则须使用原实现重建，不重写旧归档或宣称跨版本无差别重放。旧文字请求的形状仍受回归测试覆盖；新增整体请求大小上限是明确的新限制。

## 验证与后续

加载 `scripts/project-env.ps1` 后，可运行：

```powershell
python -m unittest tests.test_visual_evidence tests.test_llm_provider -v
python scripts/verify_visual_evidence.py --pdf D:/inputs/datasheet.pdf --pages 6 --run-dir .runtime/new-visual-experiment
```

第二条命令只在新的 checkout `.runtime` 目录保存 PNG、清单和回执，使用本机 HTTP 固定响应服务检查实际传输，不运行模型。实际 SHTC3 Rev4 PDF 第 3、7 页及另一次第 6 页的 PNG 接收哈希与源渲染一致；第 6 页目视检查含引脚表及 Figure 6 参考电路。保留私有运行材料，不发布厂商 PDF/页面图片。该资料是开发传输样本，不是用户选定的四层电源案例。

DocEDA 的图像/结构分层与 MuaLLM 的回到原图动机在此落实为源页到模型的输入桥接；尚无论文模型复现、识别准确率、重排或电路抽取结果。BEIR 独立标签、Lost in the Middle 位置实验及 Hardware Descriptions 厂商解析仍属其他待验环节。下一步需实际视觉模型运行、参考电路候选拓扑和逐项证据核对，再接入已有嘉立创连接输入；不能从图片传输通过推断能画电路。
