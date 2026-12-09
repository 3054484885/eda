# 手册来源绑定的库资产编号对照 v1

R38 提供只读外部交换入口，消费已归档的 `explicit-package-pin-table-v1` 报告。原 R36 自由列表入口保持兼容，不自动升级为来源证据。这里先限定已存在且可完整重放的封装列适配器，不声称支持全部手册格式或真实 EDA 库采集。

R42 新增[受控采集投影入口](library-capture-projection-v1.md)，可由完整 R41 采集重放生成本接口的输入。旧入口保持调用者规范化快照边界；需要完整捕获、子部件与扣留守卫时使用新入口，不手动摘取 `normalized_assets` 冒充完整工程证据。

输入资产只含 Device/Symbol/Footprint、规范化哈希、采集声明和期望身份，合同为 `library-assets-input-v1.schema.json`；禁止传入 `datasheet_pins`。实现先校验整个报告的活跃祖先、评测隔离、报告父关系及当前实现完整重放，随后自动构造对照输入。报告修改后重新入库、截短行或借用错误父记录会被拒绝。

输出带完整上游提案、候选字段的原文页/块/引文、全部选中封装表行、依赖记录与字节哈希、手册修订声明和实现哈希。非 candidate 行转为扣留输入，请求但未知的引脚保持 unknown；没有字段或没有支持表也产生明确不足，不把空集合当完整。

制造商/MPN/封装分别按原字符串对照，缺失为 unknown，不猜别名。任一冲突或未知会清空编号对应候选。即使三项一致且编号相等，也继承上游 `not-proven`、`header-label-only` 和 `not-authorized`：精确表头不证明订货封装适用性，元数据声明不认证器件身份。资产仍是调用者提供的规范化快照，未绑定真实宿主原始响应。

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe scripts/library_source_correspondence.py --root D:/path/to/store --proposal <归档引脚报告ID> --assets D:/exchange/assets.json --out D:/exchange/new-source-bound-report.json
```

输出必须是知识库之外的新路径；这个入口不会写入对象、记录或检索索引。报告是一次调用时的诊断，旧外部文件不会自动更新，使用前须重新执行以核对当前依赖。输入文件最多8 MiB，输出最多32 MiB。使用同一持锁只读验证作用域，导出完成不保证来源之后永不修订；目前没有工程授权消费者。

专项验证涵盖真实 CLI 合成输入、原文锚点/修订及未解决行传递、身份冲突/缺失、伪造报告/错父、评测后代、无支持表、恢复重放与来源失效。另复用已见真实 ST PDF 的 HSOP/VFDFPN 报告对照明确标记的合成资产：身份元数据不足，两份均 unknown、零对应候选，恢复库重放一致。这不是独立准确率实验。P1/P5分层、P2出处回链启发设计，重放/哈希/门槛为工程决定；无论文算法复现或模型使用实验。
