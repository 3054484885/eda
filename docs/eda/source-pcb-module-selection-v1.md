# PCB 源模块选择 v1

本接口推进 M4 开源 PCB 模块复用。它从真实嘉立创专业版源工程选择显式器件实例，保留封装、焊盘、网络声明和原始几何，供后续边界求解、目标适配与宿主写入使用。它尚未实现模块迁移，不是可直接 Apply 的计划。

## 输入与运行

TypeScript API `extractPcbModule(project, pcbUuid, componentIds)` 接受当前进程中 `observeProject` 或 `observeBundle` 的观测对象。选择必须是同一显式绑定 PCB 内 1–2048 个不同的实际组件 ID；位号、网名或 SCH ID 不会代替 PCB 实例 ID。序列化报告不是可信 API 输入。

`selection.binding_basis` 保留归属依据：文件夹工程携带清单路径、字节数、SHA256、PCB 映射项和 board 映射项；bundle 携带原 META 原子及其定位。PCB 字节相同而清单改动 board 时，两份结果仍可区别来源修订。此链仅保留源声明，不认证归属的工程正确性。

CLI 当前接受显式 EPRU 单文件，完整 EPRJ3 文件夹通过既有观察 API 使用，不会仅读取 EPRJ3 清单冒充完整工程。所有路径、环境和输出保持 D 盘；输出父目录必须存在，输出须为新文件且不能位于输入文件夹中。

从适配器目录运行，输入路径和实例须换为实际数据：

```powershell
. ../../scripts/project-env.ps1
npm.cmd run build
node build/source-pcb-module-cli.js --input D:/inputs/source.epru --pcb PCB_UUID --components '["PCB_COMPONENT_ID"]' --output D:/outputs/pcb-module.json
```

无宿主连接、网络访问、模型调用或设计写入。输入大小上限 16 MiB，仍受既有源解析器的 distinct-ID、文档身份和展开预算约束；历史仲裁不受支持。读取前后重新检查输入字节，拒绝覆盖既有输出。

## 保留的数据与解释边界

| 输出 | 含义 | 不代表什么 |
| --- | --- | --- |
| `components` / `instance_atoms` | 选中 PCB 组件、属性、原始变换及全部实例 PAD_NET 声明 | 目标库身份、实际焊盘位置或封装适用性已核实 |
| `pads` | 显式 Footprint 文档中的局部 PAD 原子，保留精确编号和每项声明 | 已将局部坐标旋转/镜像到 PCB，或已应用实例覆盖 |
| `library_documents` | 去重保留显式引用的完整封装源文档 | 完整依赖闭包或许可可复用 |
| `net_context` | 所选 PAD_NET 涉及的非空网络、全部同网声明及带同名 `netName` 的对象 | 这些走线、过孔、泪滴或铺铜都属于所选模块 |
| `board_context` | 层、物理层、规则、PRIMITIVE 等原始记录 | PRIMITIVE 是实体几何，或已验证层叠与四层板 |
| `remaining_board_atoms` / `tombstones` | 其他活动原子与已删除记录 | 剩余数据可忽略，或已完整理解新类型 |

PAD_NET 必须同时参照组件、封装内 local pad ID 与精确 pad number。保留前导零，不能把 `01` 与 `1` 合并。同一局部焊盘出现多条声明时为 ambiguous，不能挑第一条。缺失、空声明、编号冲突、找不到的焊盘、未解析封装均保留 unresolved；空网络不等于 NC。源声明匹配仍不证明电气连接。

原始数值、角度、层、锁定属性、焊盘形状和覆铜路径原样保留；坐标框架区分 `footprint-local` 与 `pcb-source`，本接口不推断单位、镜像或执行几何转换。未知的同网原子也保留在 context，其他未知原子保留在 remaining。完整源字节仍以来源哈希和原文档为准。

`net_context.copy_policy=context-only-do-not-copy-whole-net`。即使没有观测到外部焊盘，也不能推断线路封闭或可整体复制：走线可能伸出模块、跨层，铺铜可能跨整板。所有结果 `reuse.copy_ready=false`；后续必须解析边界、实例几何、目标层/库/网络映射，再经 typed 宿主操作并保存重载回读。

## 实验与下一步

真实开发对照使用固定 openbattery-hub 提交 `318d573ba75edd138b06d12b327720457bddc678` 的源包，SHA256 `61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab`。选择 PCB `f61d39bb179e4f0994d11938c0c3db5e` 的 U5 实例 `e58`，保留封装 `e4042807f49a48ba9bbeb139cc140598` 的 8 个 PAD 与 8 项匹配网络声明。8 个触及网络涉及 108 项外部焊盘声明和 806 个同网原子；其中 GND 有 77 项外部声明，说明不能把同名网络当成模块归属。

私有原始工程、输出和逐项源码比较回执位于 `.runtime/pcb-module-real-20261212/`，不随 Git 发布。本实验检查源哈希、原始 PAD、实例变换、全部同网对象保留及禁止直接复制；是开发验证，不是独立标注、视觉识别、当前宿主或用户四层电源案例验收。

与论文的关系：DocEDA 的拓扑/来源分层提供动机；本接口对 PAD_NET、坐标、源数据分组的处理是格式观察与工程决定，未复现论文布局算法，也没有由 MuaLLM/BEIR 等论文证明复用正确性。后续还需要布局/回流约束、模块边界计算和真实宿主验证。

当前不关闭：自动功能识别、SCH/PCB 新鲜同源见证、实例覆盖与坐标变换、导线裁剪、铜连通、目标模块迁移、ERC/DRC、仿真及增量改版。单元测试和 CLI 成功不能替代这些验收。
