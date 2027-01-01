# M4.1-B：库依赖覆盖合同 v1

状态：`contract-draft`，用于约束后续实现与审查；不是现有解析器能力声明，也不代表 M4.1-B 已完成。

## 当前可证实范围

现有 `observeLibraryDependencies(binding, rootIds)` 从选定模块保留的直接库文档出发，检查活动 DEVICE META 中已知的 `Symbol` 与 `Footprint` 引用，按源文件 UUID 和文档类型观察依赖边。结果保留源哈希、文档 UUID、行号、atom ID、字段路径和原始引用值，并区分已观察引用、目标文档缺失、类型错误、空/非法引用及元数据问题。OpenBattery U5/e770 是源字段观察的真实开发对照，不是目标库迁移或四层电源验收。

这一遍历只覆盖已知的两个 DEVICE META 字段。`closure=not-verified`、`inheritance=not-applied`、`pin_mapping=not-verified` 是现有明确状态。当前代码和证据没有建立 model3d/model 二进制依赖、完整库目录、继承规则、目标库新鲜度或修订权威、native pin-to-pad 映射、真实宿主保存与新进程回读。因此，“已枚举观察到的边”不能写成“依赖闭包完整”。

模块提取结果的 `library_dependency_projection` 还保留入选 DEVICE 的活动 META 中准确命名为 `3D Model` 的字段。每条声明附原值和 `/attributes/3D Model` 原始定位。空串、JSON null 和缺字段分别处理，多条活动声明逐条保留。新增行的 `resolution.state` 为 `unsupported`，不建立目标身份或缺失结论。单次最多保留 8,192 条模型声明，超过上限停止并报告错误。`library_dependencies` 继续表示 Symbol/Footprint 遍历。该来源声明可按 GitHub 的 `M4.1-B-SOURCE-MODEL-DECLARATIONS` 查询固定样本及复核范围。

## 后续依赖观察的最小合同

每条依赖观察应能回答“谁引用了什么、在哪个不可变来源中看到、解析到了哪个对象、覆盖到哪里、结论由什么证据支持”。字段至少包括：

- 稳定的观察 ID、合同版本，以及被观察的 source snapshot 身份（snapshot ID、根摘要、来源修订声明）。
- `owner`：发出引用的对象身份和类型，例如器件 UUID；身份不唯一时保留候选和歧义。
- `dependency_kind` 与 `relation`：依赖种类及关系（例如 DEVICE 的 Symbol 引用）；不支持的类型不得塞入相近类别。
- `raw_reference`：来源中的原值，包括空值或缺失键的区别；不得用默认值补齐。
- `source_locator`：来源文件/工程相对路径、文件摘要、文档 UUID/类型、atom 或块 ID、行/页/坐标（可用项）及字段路径。定位字段缺失应显式记录。
- `resolution`：状态、零个或多个目标身份、目标类型与目标 locator；同时保留用来解析的依据和冲突。目标库事实必须带目标工程/库身份，不能只凭名称或相同 UUID 指定目标。
- `coverage`：解析器/适配器及版本、声明覆盖的来源集合和依赖种类、成功与失败范围、未检查范围、上限截断情况。该字段描述枚举边界，不把一次成功解析扩大成全量覆盖。
- `verification`：候选、已审查、工程验证等状态及其证据引用。自动解析或测试通过不得伪装成人工审查或工程验证。

上述是推荐合同字段，不是当前 JSON Schema，也不是已实现的数据模型。跨来源格式应先由来源适配器保留原始结构与 locator，再映射到公共依赖字段；若来源无法提供某项语义，公共层保留 unknown/unsupported，不能推断填充。

## 状态及失败关闭规则

`observation_id` 的身份材料必须区分缺失 `raw_reference` 键与任何显式 JSON 值，包括 `{ "missing": true }`；缺键不得用调用方可提供的值代替。缺键时身份材料省略该字段，显式值保持既有编码，重复编译仍须稳定。此修正会改变旧实现中缺键观察的 ID，显式引用值的 ID 保持不变；不会迁移或改写既有观察记录，使用旧缺键 ID 的调用方须从原输入重新编译并核对关联。输出仍以 `observation_state=missing-reference`、`raw_reference=null` 表示缺键，显式 null 仍为 `invalid-reference`，不因此改变解析或验证状态。

观察身份材料中的数值（包括嵌套对象和数组内的数值）必须有限；JavaScript 内存输入中的 `NaN`、正 `Infinity` 和负 `Infinity` 必须抛出既有 JSON 可序列化输入错误，不得由 JSON 编码静默替换成 null 后返回观察记录。合法 JSON 数值和显式 null 保持既有编码、观察及解析状态；不迁移或改写历史记录。这是身份材料的数值边界，不是完整 JSON Schema 校验，也不改变候选 `evidence` 未知条目的合同。

观察身份材料中的数组（包括嵌套对象/数组内的数组）从索引 0 到 length−1 必须具有自身槽位；缺槽必须抛出既有 JSON 可序列化输入错误，不得跳过后返回观察记录或把单空洞数组编码成空数组。空数组、稠密数组及显式 null 元素保持原编码；不填补空洞、不迁移历史观察，也不扩展候选 `evidence` 未知条目或完整运行时 schema 的边界。JSON 数组不能直接表达 JavaScript 数组空洞。

观察身份材料中的非数组对象必须为原型等于当前 realm 的 `Object.prototype` 或 null 的记录对象；Date、Map、Set、RegExp、包装原始值及自定义原型/类实例必须抛出既有 JSON 可序列化输入错误，不得仅枚举自身键后返回观察记录。嵌套对象和数组内的对象适用同一规则，普通记录和 null 原型记录沿用既有编码；不自动转成字符串或记录，不迁移历史观察，不扩展未参与身份编码的候选 `evidence` 未知条目合同。这不构成 Proxy、getter、toJSON 或完整运行时 schema 防护，也不支持跨 realm 原型兼容。

`reference_mode` 省略或为 JavaScript `undefined` 时兼容为 `target_id`；显式值只接受 `target_id` 或 `source_id_mapping`，`null`、其他类型和未知字符串必须抛出引用模式错误，不得默认成直接目标 ID 查询。仅 `target_id` 可在完整 inventory 下产生 `absent`；`source_id_mapping` 未命中仍为 `unknown`，不能用目标 ID 查询代替映射。

`target_candidates` 省略或为 JavaScript `undefined` 时兼容为空数组；显式提供时必须为数组，`null` 和其他非数组值必须抛出候选输入错误，不得转换成空清单后产生 `absent` 或其他观察记录。显式空数组仍受既有 namespace、inventory 身份和完整覆盖门禁约束，不独立证明目标不存在。

JavaScript 内存调用中，`target_candidates` 从索引 0 到 length−1 的每一项都必须存在并满足既有候选身份要求；稀疏数组的空洞必须抛出同一候选输入错误，不得跳过后推导 `absent`、`resolved` 或其他观察记录。该规则不改变稠密数组及省略/undefined 的兼容行为，也不声称 JSON 数组可编码空洞或已实现完整运行时 schema 校验。

每个传入候选的 `evidence` 省略或为 JavaScript `undefined` 时兼容为无附带证据；显式提供时必须为数组，包括允许空数组。`null` 和其他非数组值必须抛出证据集合输入错误，不得默认为无证据或包装成一条证据；未匹配当前引用的候选也须接受同一检查。数组条目仍为 `unknown`，本规则仅检查集合形状，不新增条目字段要求、不认证证据内容或权威，也不单凭空数组建立解析或缺失结论。

JavaScript 内存调用中，每个候选 `evidence` 数组从索引 0 到 length−1 必须具有自身槽位；任一顶层空洞必须在解析状态推导前抛出证据槽位输入错误，包括未匹配当前引用的候选，不得由展平操作删除后继续返回观察。空数组和稠密数组的显式 `undefined`、null 及其他未知条目保持既有行为；不递归检查作为条目保存的嵌套数组，不新增证据内容 schema，也不声称 JSON 数组能编码空洞。

`compileLibraryDependencyObservation` 返回的 `resolution.evidence` 必须深复制匹配引用候选的证据，保持原有顺序与嵌套内容。编译后修改调用方证据不得改写观察结果，修改返回证据也不得改写调用方输入或同一结果中的 `target`/`candidates` 证据。此处要求对象引用分离，不保证返回对象不可修改，也不认证证据权威。

`compileLibraryDependencyObservation` 的输入判别字段若出现，必须严格为数字 `schema_version=1` 和字符串 `kind=jlceda-library-dependency-observation-input`。未知版本、错误类型或显式 null 必须抛出错误，不能按 v1 解释并返回观察记录。为兼容已有调用，两个字段各自省略时仍按当前 v1 合同处理；这不授予未来版本兼容性。

JavaScript 内存调用中，自身 `schema_version` 和 `kind` 判别字段必须为数据属性。无论是否可枚举，访问器都必须在判别值读取前抛出既有 JSON 可序列化输入错误，getter/setter 不得执行。普通数据属性继续沿用既有判别值校验；继承字段仍按自身字段省略处理，不读取继承 getter。此项不改变 v1 观察身份、解析状态或验证级别，也不是完整运行时 schema 校验。

- `observed`：在 locator 处实际看见引用或声明。它证明该观察存在，不证明枚举完整、目标存在或可迁移。
- `resolved`：单个候选须与声明的目标命名空间、快照、修订、根摘要及类型相符；目标清单还必须具有显式非空字符串 `inventory_id`、覆盖当前 `dependency_kind`，并同时满足 `enumeration_status=complete`、`complete=true`、`parser_status=success`、`truncated=false`。部分枚举（即使其中出现精确匹配）只能保留候选行与证据，状态为 `unknown`，`resolution.target` 为 `null`，不得提供 `resolved`。器件、符号和封装的文档定位须给出与候选一致的 `document_id` 和 `document_type`。定位缺失、解析未成功、枚举失败或截断返回 `unknown`，显式定位矛盾返回 `conflict`。各类候选行与证据均保留。内容等价、器件适用与工程验证另行核对。
- `ambiguous`：有多个可行目标或身份/优先级冲突；必须停止自动选择和迁移。
- `absent`：只有当指定 namespace 的清单/枚举被证明完整、解析成功、相关 kind 在覆盖范围内，且查询针对正确版本时，才能声称“未发现目标”。否则应为 `unknown`，不能把未返回结果、无权限或空字段当作不存在。
- `unsupported`：格式或依赖语义不在当前解析器覆盖范围，例如尚未解析的 3D/model 关系或继承行为；不得静默忽略后宣称闭包。
- `unknown`：证据缺失、解析失败、来源/目标身份不绑定、覆盖不完整或观测过期，无法判定存在与否。
- `conflict`：来源声明、目标观察或修订/摘要证据相互矛盾；保留每项证据并阻断准入。

缺失引用、空引用、非法引用、缺失目标、目标类型不匹配、重复 META、身份重复、解析器失败、快照不一致、revision 不可验证、被截断的 inventory 和未支持依赖类型，均不得转换为成功状态。已知边为零条，仅说明当前观测中没有边；除非覆盖证明成立，不能推导依赖为零。

## 论文原则与本工作包适用边界

- **DocEDA**：来源 locator 与结构化证据节点应分开保存，并能回链原始工程位置。本工作包仅将此作为证据表示原则；没有复现 DocEDA 的版面识别或图转电路方法。
- **Hardware Descriptions**：厂商/工程格式适配器与公共依赖模型分层，保留来源结构、版本和冲突。本工作包没有证明通用格式适配或修订推断能力。
- **MuaLLM**：候选解析与后续验证分离；召回或名称匹配只能产生候选，不能成为目标映射认证。本工作包没有实施或评测多模态检索模型。
- **BEIR** 与 **Lost in the Middle**：本工作包没有运行检索基准、标注 qrels、上下文长度或证据位置实验，故不把这两篇论文记作本合同的实证依据。

论文提供设计启发，不证明本合同、compiler 或迁移正确。

## M4.1-B 尚未达到的准入门槛

按 [M4.1 规划](../architecture/m4.1-cross-project-module-readback.md)，仍需对真实来源与目标工程逐器件闭合 device、symbol、footprint、3D/model、pin、pad、pin-pad、revision 及 source/target mapping。缺依赖、同名多候选或物理脚无法核对时必须拒绝迁移。当前缺少可认证的目标端依赖与 revision 证据、native pin-pad 验证和宿主 fresh readback；合同与单元测试只能验证软件拒绝路径。没有这些真实证据，不得把状态升级为 `validated`、`engineering_verified` 或 `save_authorized`，也不得宣称 M4.1-B/M4.1 完成。

## 事实来源

- [M4.1 跨工程模块回读规划](../architecture/m4.1-cross-project-module-readback.md)：目标依赖字段、拒绝规则和阶段退出证据。
- [已知库依赖观察 v1](source-library-dependencies-v1.md)：当前 DEVICE META → Symbol/Footprint 遍历范围、locator、限制和开发对照。
- [目标库与依赖闭包 v1](module-library-closure-v1.md)：compiler 当前候选门禁、witness 范围和未解决能力。

JavaScript 内存输入中，`source_snapshot` 的 `namespace_id`、`snapshot_id`、`revision` 和 `root_sha256` 必须可枚举。不可枚举的自身属性在取值前抛出既有 JSON 可序列化输入错误。合法 JSON 输入继续沿用 v1 身份编码；缺失字段沿用来源身份校验。

JavaScript 内存输入中，`source_locator` 的 `source_path`、`source_sha256`、`document_id`、`document_type` 和 `field_path` 必须可枚举。不可枚举的自身属性在取值前抛出既有 JSON 可序列化输入错误。合法 JSON 定位器沿用 v1 身份编码，缺失字段沿用来源身份校验。

JavaScript 内存输入中，`owner.id` 和 `owner.kind` 必须可枚举。不可枚举的自身属性在取值前抛出既有 JSON 可序列化输入错误。普通 JSON owner 沿用 v1 身份编码，缺失字段沿用来源身份校验。
coverage identity fields are required to be enumerable before any read, preserving the JSON identity boundary for inventory binding.

身份预检遍历到的数组槽位必须为自有、可枚举的数据属性。这包括 raw_reference 中的嵌套数组和覆盖声明的依赖种类数组，避免身份编码使用输出复制会丢弃的槽位。 身份数组不得带有额外的自有、可枚举字符串键，因为身份编码只表示索引槽位。 身份预检遍历到的数组必须直接使用当前 realm 的 Array.prototype，自定义原型、null 原型和跨 realm 数组使用既有 JSON 可序列化输入错误拒绝。

读取依赖归属字段前，owner 必须使用 Object.prototype 或 null 原型，id 和 kind 必须为自有、可枚举的数据属性。继承字段和自定义原型使用既有 JSON 可序列化输入错误拒绝。

读取来源定位字段前，source_locator 必须使用 Object.prototype 或 null 原型。source_path、source_sha256、document_id、document_type 和 field_path 必须为自有、可枚举的数据属性。继承字段和自定义原型使用既有 JSON 可序列化输入错误拒绝。

读取源快照身份字段前，source_snapshot 必须使用 Object.prototype 或 null 原型。namespace_id、snapshot_id、revision 和 root_sha256 必须为自有、可枚举的数据属性。继承字段和自定义原型使用既有 JSON 可序列化输入错误拒绝。

读取目标命名空间字段前，非空的 target_namespace 记录必须使用 Object.prototype 或 null 原型。已声明的 namespace_id、snapshot_id、revision 和 root_sha256 必须为自有、可枚举的数据属性。继承字段和自定义原型使用既有 JSON 可序列化输入错误拒绝。

读取清单字段前，coverage 必须是普通记录或 null 原型记录。已声明的清单字段必须为自有、可枚举的数据属性，继承字段和自定义原型使用既有 JSON 可序列化输入错误拒绝。缺失字段继续沿用原有保守处理。

JavaScript 内存输入中，`coverage` 容器、其普通记录对象上的可枚举字段及嵌套数组槽位必须为自身数据属性。访问器必须在任何 coverage 取值或完整性判断前抛出既有 JSON 可序列化输入错误，getter 不得执行；继承的 coverage 容器同样拒绝。沿用既有数据属性递归预检，不改变普通 JSON 覆盖声明、观察 ID 或解析状态，也不认证清单完整性。候选 evidence 未知条目、自定义原型内部字段、Proxy 和完整运行时 schema 校验不在此项范围。

`compileLibraryDependencyObservation` 在检查输入形状、反射或读取属性前，以同一 JSON 可序列化输入错误拒绝根输入 Proxy（包括已撤销 Proxy）。该门禁仅适用于函数的根参数。

既有输入数据属性预检遍历到 Proxy 时，也以同一错误拒绝，并在对该值进行数组检查或反射之前退出。此规则涵盖预检已遍历的直接值、普通记录的可枚举自有字段和数组槽位。

预检既有顶层字段的继承情况时，如果查找经过原型链上的 Proxy（包括已撤销 Proxy），应在反射该原型前以同一错误拒绝输入。

覆盖清单的依赖类型匹配使用 `supported_dependency_kinds` 数组的槽位。解析状态和缺失授权的计算均不读取或调用该数组自带或继承的 `includes` 属性。

`supported_dependency_kinds` 的自有数组槽位须可枚举。存在不可枚举槽位时，在解析状态和缺失授权计算前抛出既有 JSON 可序列化输入错误。

Identity arrays must also reject own symbol keys, which cannot be represented as JSON array slots.

Identity preflight rejects own symbol keys on plain records, including null-prototype records, because JSON cannot represent them.

When supplied, raw_reference must be an own enumerable data property. Omission continues to mean a missing reference.

When supplied, reference_mode must be an own enumerable data property. Omission continues to select target_id.

The top-level dependency_kind must be an own enumerable data property.

The top-level relation must be an own enumerable data property.

The top-level source_snapshot must be an own enumerable data property.

The top-level owner must be an own enumerable data property.

The top-level source_locator must be an own enumerable data property.

When supplied, the top-level target_namespace must be an own enumerable data property.

The top-level coverage must be an own enumerable data property.

The top-level input must not contain own Symbol keys, regardless of enumerability.

The root input must not define an own toJSON property. The compiler rejects it before reading or invoking it.

The root input must not inherit a toJSON property. The compiler checks prototype descriptors without reading or invoking the property.

Records traversed under target_candidates must not contain own Symbol keys, regardless of enumerability.

Records traversed under target_candidates must not define an own toJSON property. The compiler rejects it without reading or invoking it.

Arrays traversed under target_candidates may only carry length and enumerable own element keys within the array length. Numeric-looking named keys outside that range are rejected.

When supplied, source_locator.atom_id must be an own enumerable data property. Omission remains supported.

When supplied, source_locator.line must be an own enumerable data property. Omission remains supported.

When supplied, source_locator.page must be an own enumerable data property. Omission remains supported.

When supplied, source_locator.coordinates must be an own enumerable data property. Omission remains supported.

When supplied, target_namespace.identity_scope must be an own enumerable data property. Omission remains supported.

When supplied, source_snapshot.identity_scope must be an own enumerable data property. Omission remains supported.

An explicit null source_locator.coordinates is preserved in the observation and participates in its identity. Omitting coordinates leaves the field absent and yields a different observation ID.

The observation compiler preserves an explicit zero source_locator.line and includes it in the observation identity. Omitting line leaves the field absent and yields a different observation ID. This is a representation contract for the observation and does not establish a source format's line-number convention.

An explicit null source_locator.line is preserved as a supplied unknown value, including after a JSON round trip. Its observation ID differs from both omitted line and numeric zero. This representation contract applies to ordinary and null-prototype locator records; it neither supplies a line number nor verifies the source location or changes verification status.

An explicit numeric zero source_locator.page is preserved, including after a JSON round trip, and participates in the observation identity. Omitting page leaves it absent and yields a different observation ID. This representation contract applies to ordinary and null-prototype locator records; it does not establish a source format's page-number convention, verify a source location, or change verification status.
