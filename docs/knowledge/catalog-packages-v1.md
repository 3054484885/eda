# 原厂产品页订货号与封装资源候选 v1

EDA-R49 属于 M2/E02 的跨来源身份关联。消费已归档 ADI 静态 HTML 和完整重放的 R47 订货表报告，按完整订货号逐字关联原厂表格行中的封装图纸入口。该结果不能授权电气设计，也不推断某张电气脚位图适用于该订货号。

## 输入与归档

HTML 必须是独立根记录，`kind=pipeline-run`、`metadata.role=catalog-page-html-v1`，且来源 URI 为 HTTPS 的 `analog.com` 或 `www.analog.com`。原始 HTML 可能包含脚本、价格或营销文本，因此与派生报告一起隔离在资料检索之外。URI 和角色由导入者提供，不能作为发布者身份或采集时间的独立认证；采集日志另外保留。

原始字节保持不可变。适配器仅解析 UTF-8/UTF-8-BOM，最大 16 MiB；不执行脚本、不访问链接、不下载 CAD。原始 PDF 与订货表父链也必须仍有效。任一来源被替代，旧报告不能继续充当当前有效结果。

## 解析与候选语义

只识别四列完整表头：`Part Model`、`Pin/Package Drawing`、`Documentation`、`CAD Symbols, Footprints, and 3D Models`。保留全部单元格、原始链接、表/行序号、原始行 HTML 和半开区间 `start_char/end_char`。区间定位对象是 UTF-8-BOM 解码后的 Unicode 字符串，不能当作文件字节偏移。

明确单元格、唯一型号和唯一非空 HTTPS 封装链接才能产生 `catalog-link-candidate`。重复型号、跨列/跨行单元格、嵌套表、行内脚本、重复属性、多链接和占位链接均扣留。多个块中的文本以空白分隔，不能拼成虚构型号。CAD 列保留原文入口，不将 `href="#"` 当成可下载资产。

与 R47 只按区分大小写、保留后缀的完整代码关联，返回 `ordering-withheld`、`catalog-missing`、`catalog-ambiguous`、`catalog-withheld` 或 `exact-code-link-candidate`。不使用系列模糊回退，不从后缀解析封装或引脚语义。目录与手册可能有不同修订日期，精确代码相同仍不证明两份内容在所有工程属性上一致。

## 消费与复验

入口为 `scripts/catalog_packages.py`，报告合同为 `knowledge/schemas/catalog-packages-v1.schema.json`。`derive --source ID --ordering ID` 归档新候选，`query --record ID --code 完整订货号 --out D盘路径` 精确查询；`resolve` 从原 HTML 和订货表完整重算。命令均需 `--root D盘库目录`，先加载 `scripts/project-env.ps1`。输出不得覆盖已有文件或直接写进权威库目录。

归档报告绑定来源、父订货报告、两侧依赖以及实现和合同哈希；当前实现变化不静默升级历史报告。Schema 约束解析结构，完整父报告由其原适配器重放，而非另抄一份字段定义。Schema、哈希和重放一致性不能证明工程语义。

## 验证与研究边界

真实已见产品页对照、精确查询、来源隔离、恢复重放和自动测试结果见 [R49 反馈](../progress/2026-12-09-EDA-R49.md) 与 [验证摘要](../development/evidence/eda-r49-validation.json)。原始许可材料及本地运行库不公开。

P1 DocEDA 和 P5 Hardware Descriptions 提供来源结构、解释与厂商适配分层的动机；此处使用有限静态表适配与精确字符串关联，没有复现论文模型。保留原始行供回查符合证据回链的设计方向，不等于完成 MuaLLM 多模态检索。没有独立盲标或准确率实验。

链接关联尚不覆盖机械 PDF 内容核验、焊盘尺寸、符号逐脚映射、实际 CAD 下载验证、电气图框适用性、当前价格/库存/生命周期或四层板工程验收。所有结果保留 `applicability=not-evaluated`、`completeness=not-proven`、`design_use=not-authorized`。
