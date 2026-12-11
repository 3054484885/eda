# 自动参考电路候选与嘉立创预览接入

R151消费R150端口—像素区域图，按共享区域分出可能的子电路，关联脚号文字与附近值文字。入口为 `scripts/reference_circuit_hypotheses.py`，JSON权威合同为 `knowledge/schemas/reference-circuit-hypotheses-v1.schema.json`。方法明确为 `automatic-ocr-pixel-circuit-hypotheses`，不更改旧显式视觉转录记录或伪装其方法。

每个原端口保留逻辑身份、来源坐标、脚号原文、全部像素区域候选。单一区域形成网络假设，缺失与多重命中保持null及诊断；不变成NC。歧义区域也参与可能子电路分组，避免静默丢掉不确定的组件。没有引线的组件仍保留。组件实体身份、值、极性、封装始终unknown。

矩形脚号仅接受单一几何候选中的数字原文，保留01与1区别并报告重复号。电阻/电容的top/bottom等为逻辑端，不是物理焊盘或极性。邻近值采用有单位的有限OCR语法与三倍文字高邻域，保留全部候选；共享文字形成冲突，不把最近值当事实。

每个子电路列出所有网络假设、单端口区域、歧义端口、脚号缺口和冲突。像素线路可穿过未检器件、文字或无连接交叉，子电路完整性始终not-established；不会自动挑选“正确电路”。分组是文档候选处理，不是新增Python布局或路由求解器。

归档沿现有不可变对象/记录入口，父为端口图记录，重放整个依赖链及当前来源。旧来源修订、评测后代、伪造内容、许可或角色差异拒绝。索引重建、doctor与备份恢复检查复用既有工具。

## 嘉立创消费者

`adapters/jlceda/src/hypothesis-schematic-source.ts`增加独立 `jlceda-hypothesis-schematic-plan` 入口，接入现有 `schematic-project-cli`。TS读取同一候选JSON Schema，运行时检查其受支持关键词；不支持的关键词拒绝，避免独立重写候选字段形状。网络成员只来自所选候选子电路，绘图routes仅提供线段，不允许供给第二套网络成员。

调用方仍显式选择子电路、符号、绑定及几何。每个所选组件/端口必须完整绑定；单端口网络、歧义、多重命中、重复绑定、源脚号改名、网络分区不一致或线段短接均拒绝。冲突随回执保留，物理映射unverified，工程验证not-run，design_use=not-authorized。直接CLI不认证候选record_id或当前来源；Python重放与直接CLI之间没有连续锁。该缺口须接既有来源锁定worker解决，不能称已实现认证消费。

## 真实开发结果与局限

AMS已见页自动形成两个子电路：固定输出3组件/7端口/3区域，矩形三个脚号有文字观察；可调输出3组件/7端口仍缺一个脚号及外围。TI为空；ST两个独立框。它们不构成独立标签或准确率。

对固定输出子电路进行显式诊断选择及未合格符号绑定，几何复用历史预览夹具；没有复制旧夹具的网络成员。新增CLI生成完整三文件EPRJ3文件夹，离线逐脚比较7端口匹配。嘉立创专业版4.1.117.3627a1cf官方format验证0error/0warning/1info；首次/保存关闭重开两次网表均匹配，saved=true且pendingDocs为空。原生PNG实查仍有长属性穿线、端口文字与位号重叠，图面验收失败。

真实原图、候选、详细记录、完整工程、截图和备份仅留D盘私有runtime。没有真实器件库、TAB物理脚、极性/ESR/工况、ERC、PCB、制造或保锁改版验收。宿主全部内部缓存写D的系统级证明仍缺失。本轮不新增模型推理，使用已归档OCR；跨文档通用能力未验收。

本轮有一次构建在环境脚本相对路径加载失败后仍执行，npm向C盘默认缓存写入日志并触发其历史日志轮转。已确认本轮日志所属、逐字节转存D盘并删除C盘原日志；后续构建均正确加载项目环境。历史轮转不可恢复，本轮全D写入要求记为失败，不能以清理后文件位置代替全过程合规。

DocEDA检测与连通分析分层是动机，未复现其模型或准确率。MuaLLM用于来源回查思路；BEIR独立标注与Lost in the Middle位置实验仍缺失。JSON、子电路身份与TS消费者为工程决定。

```powershell
. .\scripts\project-env.ps1
python scripts/reference_circuit_hypotheses.py --root D:/path/to/store derive --graph <record-id>
python scripts/reference_circuit_hypotheses.py --root D:/path/to/store resolve --record <record-id> --out D:/path/to/new-candidates.json
python scripts/evidence_base.py --root D:/path/to/store index
python scripts/evidence_base.py --root D:/path/to/store doctor
```

## R152 来源锁定消费

`jlceda-evidence-hypothesis-source` 接入既有 `evidence-schematic-cli.js` 和 Python worker。请求只携带 `candidate_record_id`、`island_id` 与显式绘图声明，不接收内联候选。worker 从不可变库重放当前识别依赖，生成 expanded plan；同一个库锁持续到三文件产物及回执归档结束。绘图合同见 `contracts/hypothesis-schematic-source-v1.schema.json`。

外层 `source_freshness=store-lock-held-through-archive` 表示来源读取和归档之间有连续锁；内部直接生成器仍报告 `source_authentication=not-performed`，二者作用域不同。锁不证明 OCR、拓扑、物理映射或电气正确。所有后代依赖仍排除评测内容，许可仅检查声明，不作法律许可判断。

识别重放要求原处理实现及运行库版本一致。来源失效后，当前识别链尚不支持历史重放；即使指定 `require_active=False` 仍拒绝，不能当作已支持历史恢复。备份恢复在来源仍有效且运行环境一致时可重放。

AMS既有候选通过正式入口生成和归档，消费计划与R151完全一致，SCH/ECFG字节一致；清单JSON语义一致但字节不同，不能称整个工程字节一致或本轮宿主已验收。本轮未新增模型推理或宿主操作；R151图面失败与库映射缺口继续保留。

下一步：补完整器件、值/极性/脚号和跨图连接，用未见资料及独立核对；通用绘图与真实库映射后再做合格原理图及四层板。
