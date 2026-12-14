# 模块端口候选与绘图输入边界 v1

本包推进 M4 的开源工程模块复用。`prepareModulePorts`消费同一进程内`bindSourceModuleNetlist`产生的观察对象；CLI在显式`--components`、`--enet`和`--enet-profile`同时提供时新增`module_ports`。这不是接受任意外部JSON报告的信任边界，也不是宿主compose输入。

## 已实现合同

按导出组件身份和精确脚号联合索引源脚，保留每个导出网络的所选成员、所有外部成员及来源。网络名保持空格/大小写，ID为带命名空间的JSON数组字符串，不跨工程合并。同一导出网存在外部成员时标为`boundary-port-candidate`，否则为`internal-net-candidate`；这是单次导出的成员范围，不证明功能模块或电气闭合。

普通网络脚分别报告唯一候选、歧义、未映射；未连接导出脚另有`mapping_state`和原始候选列表，NC意图保持unknown。源脚未映射清单单列。方向、功能角色均unknown，不根据网名猜测。

生成障碍包括未映射组件/源脚/导出脚、未知NC意图、源与导出网络名或引脚名分歧、库声明冲突、未解释实例控制、未解析封装候选和不支持的源观察。当前始终`generation.state=not-ready`，另保留导出新鲜度、目标宿主库身份、实测几何和模块归属未验证四项基础障碍。障碍清单是当前检查范围，不代表已覆盖所有电路安全或封装适用性条件。

2026-12-14 补充逐脚/焊盘声明覆盖：每件 `number_coverage` 独立于原封装文档候选状态。选中脚和焊盘均非空、号码已知、没有重复/仅脚/仅焊盘、没有其他部件或孤立符号脚时，才标为 `one-to-one-declaration-candidate`；否则列出具体 blockers 并在端口生成障碍中加入 `incomplete-pin-pad-declarations`。这只是保守的号码声明对照，不解析原生 pin-map，不认定换脚、裸露焊盘或多焊盘同脚等特殊封装错误；这些情况保留为待解释。相同号码仍不证明物理映射、封装适用性或电气正确。

## 导入记录支持的封装候选

`--package-witnesses` 只用于显式 `--components`，不可和模块发现同时使用。输入为 `{"schema_version":1,"kind":"jlceda-import-package-witness-inputs","witnesses":[{"request":原始请求,"observation":原始观测}]}`，上限 32 条、16 MiB。CLI 重新执行原始记录校验，并要求页、实例及部件声明一致；序列化的成功摘要不能替代输入。对 `.epru`，继续要求绑定输入与目标导出的 SHA-256 一致。对完整 `.eprj3` 文件夹，要求绑定 `.esch2` 内存在所选的 DEVICE、SYMBOL、FOOTPRINT 三份文档，并逐 ID 核对行内容和文档头；忽略文档头 `client` 和行 `ticket` 的容器差异，其余文档头数据字段和普通行外壳仍对账；不比较 DOCHEAD 行外壳。对于实测符号轴差异，按显式 `up`/`down` 统一 CANVAS、PIN、ATTR、RECT 的受支持表示；换轴时两侧都要符合坐标合同：CANVAS 原点为 (0,0)，旋转缺省或 0/180，ATTR 的 x/y 同为有限数或同为 null；无轴的常规对账不推断几何合法性。隐式轴只接受出现在官方导出侧。遇到缺库、删除记录、未知轴字段组合或内容不一致则拒绝。报告保留授权记录对应的导出哈希、实际绑定的文件哈希以及证据范围。

有效记录可以为所选实例报告 `recorded-import-witness` 封装候选，原始 `Footprint:null` 保留。`reported_project_uuid` 是记录自报值。运行时不会因此认证宿主、工程身份、记录新鲜度或保存状态；证据不会授权保存，也不验证物理引脚映射或模块电气有效性。

## 真实开发对照

固定openbattery-hub提交`318d573ba75edd138b06d12b327720457bddc678`的U5/e770，报告8个边界网络、8个所选引脚、94个外部引脚引用，0个未映射源脚、0个部分映射网络。另从原始历史ENET独立枚举组件/脚号，逐网核对所选及外部成员一致。方向/角色保持unknown，四项基础障碍仍在。该样本不是首个四层电源验收案例。

私有报告`.runtime/same-project-analysis-20261212/module-ports-reviewed-v1.json` SHA256 `a57232e453d6d8dccf276c6a66a0e76ff2ba9f94c2bfa6ca34601012e33df633`；原导出SHA256 `4bc39a18123159f16dfa1cf3c6ffbc26fd80db7d040e5944e3c3ce1d40071ad5`。核对回执`module-ports-integrity-v1.json`与脚本`.runtime/module-ports-integrity.py`仅本地保留，报告未入不可变库。

源码几何外部接触与历史导出边界不一致的已知差异继续保留，端口层不会解决或掩盖它。导出不是本次宿主保存后见证，不能把成员一致升级为当前连接正确。

## 实际绘图工具核对

实际D盘二进制为easyeda-agent v1.18.0，SHA256 `c46fc5475a307eacdeb5d48bc64bf3d489fe1f08b4c7aa1fee3be0967c762492`。已离线调用`sch compose schema`，原始输出`.runtime/compose-schema-20261212.json` SHA256 `3f745fd5cafd05680c18abdcaf0f97b49ac6e12455fab1fb8d2506570fb0f985`。

其connectivity要求完整器件、真实deviceUuid、引脚和连接；composition placement要求bbox、位置、旋转和逐脚位置，导线与标记有独立几何。当前端口候选不填虚构bbox，不把源库UUID直接当目标宿主库身份，也不把未连接脚设为NC。后续需库匹配/实测几何→生成候选→typed apply→明确saved:true→reload→fresh readback，逐脚核对后才能称可编辑模块生成成功。

启动工具另有源码核对：固定v1.18.0 tag解析到`af76cd7ea73cd9789a68782cb4ad18d921fd0074`。普通daemon start会写用户目录PID，后台模式另写用户目录日志。`serve-owned`无共享PID或Skill同步；通过EASYEDA_AUDIT_DIR、EASYEDA_WORKFLOW_DIR及D盘cwd约束项目运行输出，不修改全局HOME/CODEX_HOME。一次真实受管进程在60832健康检查通过，windows=[]；关闭stdin后退出0。回执位于`.runtime/owned-daemon-probe-2e44585d-d019-4605-b67d-280ee7e777c8/receipt.json`。这只验证进程生命周期；没有编辑器连接、没有OS级全盘写追踪，也没有工程写入/保存验收。进程已退出。

## 验证与论文边界

Node最终159项通过，16252.4871毫秒；Python548项运行、547通过、1跳过，279.449秒。新反例覆盖额外未连接导出脚、引脚名分歧、实例控制及库冲突；CLI验证新增输出和空投影保留障碍。初次AI只读审查提出两项诊断遗漏，已修复并由集成者核对测试；修复后复审请求正文不可达，不宣称二次独立审查或人审。

DocEDA/Hardware Descriptions启发结构、来源和语义分离；这里的端口合同、CLI及进程治理是工程决定，不是论文实验结果。MuaLLM、BEIR及Lost in the Middle的模型/检索/上下文实验另验。本包不证明自动模块发现、数据手册识别准确率、PCB模块迁移、ERC/DRC、制造文件或四层电源闭环。
