# 参考电路候选到嘉立创连接输入 v1

2026-12-12，CIRCUIT-CONNECTIVITY，M2/M4 研发中。Python 证据消费者 `scripts/circuit_connectivity.py::compile_connectivity(content, manifest, bindings, context)` 将 [模型电路候选](../knowledge/model-circuit-candidates-v1.md) 变换为现有 EasyEDA CLI 支持的 canonical connectivity 1.4。语言安排为证据图转换；实际布局计算仍由现有原生工具完成，宿主执行保持 TypeScript 适配边界。

## 显式输入

content、manifest 来自本次候选调用；入口重跑图和证据区域一致性检查，但不认证外部序列化报告的发布者、模型运行、原图或来源当前资格。context 严格只有 projectId/documentId，均须明确。bindings 为：

```json
{
  "circuit_id": "selectedCircuit",
  "evidence": "explicit binding basis locator",
  "components": [{
    "source_component_id": "observedSymbol",
    "id": "targetComponent",
    "ref": "U1",
    "deviceUuid": "22222222222222222222222222222222",
    "libraryUuid": "11111111111111111111111111111111",
    "evidence": "target library basis locator",
    "pins": [{
      "source_pin_id": "observedTerminal",
      "number": "1",
      "name": "P",
      "evidence": "explicit physical pin mapping basis locator"
    }]
  }],
  "nets": [{"source_net_id": "observedNet", "id": "targetNet", "name": "VCC", "evidence": "target label basis locator"}]
}
```

UUID 仅示意，不能视为真实库。目标位号支持经典字母加正整数。当前所选电路全部器件、全部已观测引脚、全部网络必须一一映射；不按过滤后的子集掩盖缺失。目标完整物理引脚库存仍需宿主核验，不能把模型的局部脚清单视为完整封装。

模型没有读出脚号时，显式绑定可提出目标脚号，但它仍是调用者的候选主张；已有原图脚号/脚名不得静默修改。unknown 连接拒绝转换；nc/unconnected 仅保留既有候选状态，并要求逐脚映射依据。模型 NC 主张与映射依据字符串不等于 NC 已在原图核对。

拒绝重复目标器件、位号、脚号、源脚映射、不存在源端点、缺失组件/脚/网络、非法库 UUID、附加字段和上下文缺失。网络必须显式赋目标名称；原图已观察到的标签保持一致。目标名称不得重复，以避免独立候选网络因同名而被工具或宿主合并。该限制可能拒绝合法但作用域不同的同名网络，当前不支持作用域重命名，应修订输入/合同而非静默合并。

## 输出与验证范围

输出 connectivity 为标准 1.4 components/nets/connections；来源原图清单、选中电路、全部未决事项和绑定依据在 provenance 单独深拷贝。generation 固定 offline-candidate，列出视觉拓扑、来源资格、目标库、完整物理脚、电气/封装等价、边界、几何与持久化未验。未调用宿主、未生成 Apply 队列，不授权工程写入。

实际固定哈希 v1.18.0 EasyEDA Windows CLI 的开发实验已完成：合成图 → 显式合成目标映射 → lib-layout → compose；检查目标工程/页、连接保持、2 个器件位置、1 个框及非空导线。所有库身份与几何为合成，不能作为真实参考电路识别、编辑器写入、ERC、PCB 或制造结果。测试入口：

```powershell
. ./scripts/project-env.ps1
python -m unittest tests.test_circuit_connectivity -v
```

本地无固定工具时实际 CLI 测试明确 skip；不以跳过当通过。第一次本地断言误读 compose 返回层级，工具已成功但断言 KeyError；随后按真实 `layout` envelope 修正并补连接/目标身份断言。开发证据保留 `.runtime/circuit-compose-7dzay569/`，实际摘要见阶段反馈。

DocEDA/MuaLLM 启发图结构/来源分离，输出到 CLI 和显式物理映射是本项目工程决定，不是论文证明的算法或准确率。下一验收仍是实际视觉模型及原图逐脚核对、真实库与引脚几何、嘉立创原理图保存重开和新回读，然后进入 PCB 模块迁移；不能以离线 compose 成功关闭 M2/M4。
