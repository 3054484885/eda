# EDA-R3：当前 PCB 的只读叠层观测

日期：2026-12-08。这是 A01 原生适配、T06 案例能力探测与 S07 输入准备。TypeScript 生产者和 Python 独立消费者共同使用版本化 JSON；成功路径目前仅模拟验证，真实宿主仅完成断连拒绝，不等于四层电源工程现场验收。

## 调用边界

调用者明确指定会话、工程 UUID、PCB UUID 与精确安装版本。适配器先执行 R2 新鲜工程树预检，再依次查询四个只读方法的本机文档：`DMT_Pcb.getCurrentPcbInfo`、`DMT_EditorControl.getDocumentReadyState`、`PCB_Layer.getAllLayers`、`PCB_Layer.getStackup`。命令、返回类型和异步标记须符合跟踪合同。文档中的示例是数据，不执行示例里的创建、修改和删除。

预检/文档失败后停止；只有这些条件全部通过，才发送一次固定叠层 invoke。重新比较 CLI 二进制哈希，不重试。只读取当前聚焦 PCB，不打开、激活、保存、重载、修改或导出文档。未聚焦、不存在或未就绪时保持 incomplete；空白/缺测不补成四层板。不得直接使用下面的占位身份：

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix adapters/jlceda run build
node adapters/jlceda/build/stackup-cli.js --cli "D:/Program Files/lceda-pro/lceda-pro.exe" --output "D:/gptwork/eda-core/eda/.runtime/new-stackup.json" --session "实际sessionId" --project-uuid "实际工程UUID" --pcb-uuid "实际PCB的UUID" --cli-version "实际精确版本"
./.venv/Scripts/python.exe -O scripts/verify_jlceda_stackup.py --report .runtime/new-stackup.json
```

所有可控输出必须位于 D 盘，实际父目录不能通过联接指向 C 盘。输出独占创建，已有文件不覆盖。超时选项 `--timeout-ms` 的每项预算为100–30000毫秒，默认15000；整个串行过程有多项查询，不能把单项预算当总预算。断连预检失败返回 exit1，但符合合同的 incomplete 报告可由独立校验器返回 exit0；后者只说明报告一致。

## 固定宿主采样

每份样本依次读取工程树、工程 ready、当前 PCB、文档 ready、全部逻辑层、物理叠层；之后再次读取当前 PCB、工程树、文档 ready 和工程 ready。每次立刻复制 JSON，避免宿主复用可变对象改变早先采样。身份围栏按对象键无关、数组顺序相关比较，拒绝中途焦点/工程/就绪变化。完整过程采样两次，两份结果必须一致。

这仍是分次调用的采样一致性，不能检测所有短暂切换或 A→B→A，不提供原子快照、持久化屏障或后续写入授权。R2 初始预检与叠层采样之间也不是同一事务；每份叠层样本自行重新核对完整工程树和 PCB 成员身份。

## JSON 合同和解释规则

- [外层报告 Schema](../../knowledge/schemas/jlceda-stackup-observation-v1.schema.json)包含请求、完整 R2 报告、四项文档调用、一次叠层调用、固定模板哈希、二进制哈希、结果与失败。
- [采样载荷 Schema](../../knowledge/schemas/jlceda-stackup-payload-v1.schema.json)规定两份工程/PCB/逻辑层/物理层载荷；[固定模板](../../knowledge/config/jlceda-stackup-template-v1.json)绑定编译宿主源码、文档命令及返回类型。Python 将捕获源码视为数据，不执行。
- 工程树和当前 PCB 必须在 `itemType/uuid/name/parentProjectUuid` 上一致；两边均提供 `parentBoardName` 时必须一致，单边缺失保持未采集，不能据此补字段。
- 逻辑层保留全量数据，ID 唯一。`SIGNAL` 和 `PLANE` 的状态1/2均计入启用铜层；状态0停用。隐藏铜层不会因不可见而退出层数，停用内层不会被误算为铜层。
- 物理层按严格递增、唯一的 zIndex 保留原顺序。铜层 ID 必须与启用铜层集合一致且不重复，同 ID 类型必须一致；非铜条目不能冒用启用铜层 ID。
- 总厚度、各层厚度、介电常数、损耗、材料名称和单位保留宿主原值。数值要求有限且非负；零值不升级为已知材料测量。单位仅排除 ECMAScript trim 意义上的空白串，原字符串不改写、不换算，亦不宣称为已识别计量单位。
- 未验证材料/工艺适用性、厚度总和与误差公差、介质/铜实际顺序可制造性、阻抗、回流、载流、温升或制造能力。`material_properties=unverified`，电气与保存验证均为 not-run。结构观测成功不代表这些指标通过。

## 独立消费与恢复

TypeScript 运行时检查器和 Python 独立校验器验证同一份真实序列化报告；Node 回归还将实际编译函数与模板逐字核对。测试拒绝伪摘要、未知/重复/停用铜层、跨源冲突、缺就绪、焦点切换、伪解析值、错误命令/身份/预算、JSON 类型和跨语言空白差异。两端输出的一致性不是报告发布者认证。

```powershell
./.venv/Scripts/python.exe -O scripts/verify_jlceda_stackup_roundtrip.py --report .runtime/new-stackup.json --run-dir .runtime/new-stackup-restore
```

复用现有不可变 objects/records 和 `pipeline-run`，模板与报告通过 derived_from 关联，不另建权威存储。R2/R3共享同一恢复操作，仍分别使用固定校验器和模板。原始报告内嵌 R2 来源；归档后重建索引，报告和模板均不可检索，恢复后检查字节、来源关联、观测状态与双 doctor。诊断恢复不等于完整工程恢复。原始运行报告、对象记录、日志和备份留 D 盘私有，不自动公开 Git。

本包是工程合同与接入验证，不复现五篇论文的识别/检索算法。它提供 E06/E10 后续工程理解与实际回读的数据入口，尚不满足引脚网络、模块复用、保存重载或四层电源验收。另一本机文档限制：原理图 `getAll(..., true)` 不主动加载未打开图页；未来实现不得将局部器件集合称为完整原理图。
