# 实例与符号模板的网络名称来源 v1

日期：2026-12-12。SOURCE-LABELS，M2/M4进行中。

## 发现与修正

前次标签预查只覆盖SCH_PAGE实例ATTR，125个Name为121 null/4空，64个Global Net Name均null。因此不能据该预查声称整个工程没有非空标签来源。进一步检查SYMBOL，发现64个实例所选模板部件包含非空Global Net Name。本包补足模板来源观察，不改实例值，不默认继承模板。

当前observeCorrespondence为每实例增加labels：Name、Global Net Name、_NETLABEL_分别读取实例独立ATTR及内嵌attrs，保留所有claims与原文JSON指针，重复/未知/冲突遵从现有claim合同。实例null仍unknown，不能用模板静默补成explicit。

模板仅收集存活ATTR，保留key/value/源符号文档/行/atom_id。target分为selected-part（parentId指向所选部件）、legacy-selected-part-root（parentId为空/$$root且partId精确指向所选部件）、unscoped-root（根属性无partId）、other-or-unresolved-target。parentId指所选部件而partId明确不同则conflicting-target。分类只记录来源身份，不证明运行时继承优先级。不存在所选部件时不推断。

source-endpoints和source-contacts继续传递这些来源，后者为每个实例关联逐PIN命中的WIRE身份。inheritance=not-applied、effective_name=not-resolved、scope=not-verified；标签application=not-applied。不会仅凭Name键、部件名或网络名文字认定网络标志，更不按同名合并WIRE。

## 真实结果

同固定openbattery-hub源/页，身份见source-endpoints-v2.md。125实例的展开模板声明共64条，全部legacy-selected-part-root：GND42、+3V3 17、VBUS3、+5V2。64条模板声明经各实例引脚几何关联到WIRE后，其单条非空NET来源均与模板名称相等。这里是复用模板在不同实例中的展开数，不是64个独立库文档。

报告.runtime/same-project-analysis-20261212/labels-v1.json，开发对照label-template-wire-research.json；原件不改，新报告尚未入库。64项名称相等不能证明继承/全局作用域、宿主行为或电气正确，也不是独立标签评测。

## 测试与限制

测试同时覆盖实例null、模板现代/旧根部件定位、其他部件、无作用域根、冲突定位；全部模板声明保留，不推定有效名。既有模型/几何/引用合同继续验证。没有标签传播、跨页网络归并、模块自动提取、宿主生成保存重开、ERC/DRC或四层制造验收。无有效独立AI复审或人审。

DocEDA/Hardware Descriptions启发结构与来源分离，模板与实例取值策略是工程决定，不是论文已证明的效果。MuaLLM/BEIR/Lost in the Middle检索与上下文实验另验。

下一步用有明确端口/标签类型及多页作用域的真实工程和宿主导出验证语义，结合已有WIRE分量与引脚关联建立模块边界。与此同时可推进已有网表候选模块的几何保留提取，不能把标签名等同模块功能。
