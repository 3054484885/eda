# 显式源模块选择 v1

本包推进 M4 开源工程复用。`extractSourceModule(project,pageUuid,result,componentIds)` 从绑定的源工程重新生成引脚/导线接触候选，验证内核结果引用，再选择页面上的精确实例 ID。输出是可追溯 JSON，状态为 source-only；不是可导入的 EPRJ3 或已闭合电路。

选择非空、最多2048个无重复字符串ID；未知组件和内核引用不一致整次失败。原始工程不修改。CLI沿用source-endpoints入口，追加可选 `--components '["instance-id"]'`；输出仍排他创建。

## 保留的数据

- `component_atoms`保留组件、独立属性和精确派生引脚属性的源atom/shell/data与定位；坐标、旋转、库引用不重排。
- `library_claims`同时列出独立ATTR和内嵌attrs；多条声明标ambiguous，不计算优先级。每条保留字段位置及文档类型匹配状态。
- `library_documents`保留直接引用的完整库文档，含其他PART；不宣称DEVICE递归依赖闭包或宿主可导入性。
- `wire_context`保留选中脚接触的整组WIRE及LINE和其直接属性，列出选中与外部引脚。整组导线始终是`context-only-do-not-copy-whole-wire`，后续须裁剪或显式重建端口。
- 交叉、同名候选、无法观测的全页引脚/组件以及未分配图元单列。没有外部接触只说明没有观测到，不证明内部网络、电气闭合或独立功能。

不支持的组件可能没有可枚举引脚，因此必须同时读取`selected_unresolved_components`、组件issues和`selected_unsupported_pins`。零个unsupported PIN不能独立作为成功条件。

## 开发验证

固定openbattery-hub源工程（源SHA256 `61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab`），在页面`e187997236cb4f72b65467e1c5f6316f`显式选U5/e770：8脚、8个WIRE、4组观测到外部引脚、2个直接库文档。43个组件/导线源图元逐行核对shell、payload、原件哈希。没有独立功能标签，不作为自动识别准确率。

失败覆盖：空/重复/未知选择、错误页面、内核引用错误、外部脚几何无法解析、冲突库引用、CLI失败不创建报告。原图元和源对象不变也有测试。真实材料留私有runtime，公开仅代码、合同与摘要。

## 后续接入

已有Python `scripts/enet_module.py`处理导出网表的显式子图及边界。本入口处理源图元；尚未用不可靠ID猜测把两者合并。下一步应建立精确映射，确定端口及WIRE裁剪规则，再生成新宿主身份，完成typed写入、保存、重载和新回读。PCB模块几何迁移、ERC/DRC、适用性、仿真均未完成。

DocEDA/Hardware Descriptions只为来源与结构分离提供启发；本包没有复现其识别模型。MuaLLM/BEIR/Lost in the Middle的检索和上下文评测不在本包中验证。
