# 实例引脚属性与几何观察 v1

日期：2026-12-12。SOURCE-PIN-ATTRS，整体M2/M4进行中。

## 具体改进

上版按组件ID加连字符前缀发现任一实例引脚属性后，阻断整颗组件的所有引脚。现在在当前来源链已解析的符号PIN集合中建立精确派生身份 `${component.id}-${pin.id}`，分别保留所选part、其他part和孤立PIN；不按引脚号码猜关联。前缀只用于发现候选，找不到唯一PIN的属性仍列unresolved并阻断组件，避免静默丢失覆盖。派生规则依据项目本地easyeda-format的SCH_PAGE/attr.md，本包未取得宿主回读证明。

精确关联到所选PIN的未知键仅阻断该PIN。NO_CONNECT为不连接来源声明，不作为坐标覆盖，不阻断几何，也不删除引脚或线段。全部值和重复声明原样保留，不将yes/null/false或模板与实例声明自动合并为已验证NC。没有NO_CONNECT也不表示应连接、已连接或NC。

报告在每个PIN加入instance_pin_attributes和no_connect，分别保留instance_claims/template_claims及来源图页/符号文档、行和atom_id；模板和实例没有推定优先级。不增加几何算法，仍调用来源绑定C++内核。现有返回报告新增字段，不改不可变历史报告。

## 实验

沿用SOURCE-ENDPOINTS固定源与图页，未改原件。真实125实例、312PIN全部可进入支持集合；295/312线段，17条零长度仍排除。10条实例NO_CONNECT均有唯一目标，没有未解析目标。274个PIN有几何命中、38个无命中，共278次端点/内部命中；10个带NC声明PIN均无命中。仅观察当前支持线段，不是NC/网络正确性的验证。

私有证据.runtime/same-project-analysis-20261212/endpoints-pin-attrs-v1.json与pin-attrs-research.json；没有入库或公开原工程。输入身份见source-endpoints-v2.md。另有161个WIRE含NET属性，其中含一条空名，名字重复不能直接当全局电气等价；网络作用域与组连续性留待后续核查。

## 验证与边界

失败测试覆盖未知键仅阻断目标脚、未知目标阻断组件、重复及null NC不被折叠、缺失不转NC、模板false与实例分开、其他part属性不阻断所选part。实际CLI仍保持源/内核前后哈希、输出不覆盖及D盘边界。

这是确定性来源接入改进，不是数据手册识别或AI准确率成果。DocEDA/Hardware Descriptions的结构来源分离为方法启发，MuaLLM、BEIR、Lost in the Middle实验不由该包证明。没有人审、宿主验证、全局网络、模块迁移、ERC/DRC或四层制造验收。下一步核查WIRE连续性、标签作用域与源网表对照，随后建立模块边界。

后续研究发现：38个无命中PIN中28个与17条被排除的零长度LINE精确同点，其余10个带实例NC声明。零长度组上实际含GND/+3V3等NET声明。这不是电气证明，但说明不能将零长度记录无条件丢弃；后续需单独表示点状候选并核验宿主语义。私有证据zero-line-research.json。

补充开发对照：同仓库历史网表的236个唯一号码候选中，180个非空NET来源声明相等，28个缺失/多声明，28个无几何命中，未观察到不同非空声明。这里要求恰好一条NET声明，多个相同声明仍保留为多声明，不自动折叠。旧导出与源码不保证同次保存，不能作为独立真值或现场验证。私有证据pin-wire-export-research.json。
