# 模块复用现有实现审计

日期：2026-12-12。比较当前工作树和固定提交 `13962174e90b57edd4b0177c048893e0ef726ac7`。本次为代码阅读及AI只读审查，不是宿主、模型或工程验收。下列另一分支文件未全部集成到当前分支。

| 需要的能力 | 已有代码及可复用内容 | 关键限制 |
| --- | --- | --- |
| 引脚实例端点 | `core/endpoint/src/main.cpp`，C++20 整数原点加局部坐标、端点及水平/竖直线内部命中 | 无旋转镜像、完整网络求解；PIN坐标是否实际接点仍需宿主验证 |
| 源记录到计算请求 | `adapters/jlceda/src/native-wire-endpoints.ts` | 仅显式零旋转、非镜像、向上坐标；依赖旧来源链，不能整套照搬替代当前BoundProject |
| 已映射网络分区 | `core/netpartition/src/main.cpp`、`scripts/module_topology_compare.py` | 调用者完整映射器件与引脚后检查拆网/并网；不自动识别、不读取几何 |
| 原理图候选生成 | `schematic-source.ts`、`schematic-enet-source-v2.ts`（均在adapters/jlceda/src） | 调用者提供符号、全部引脚、坐标及路径；候选源不等于typed宿主验收 |
| 模块拼装 | `adapters/jlceda/src/schematic-composition.ts` | 显式平移、位号和网络joins；无自动功能划分或布局布线 |
| 原布局声明 | `adapters/jlceda/src/native-component-placement.ts`、`scripts/module_placement_context.py` | effective_transform未计算；不能直接迁移真实PCB布局 |

优先复用现有C++端点内核，将当前 `sourceBindings`、`source-correspondence` 的原行/字段定位接入版本化请求，逐项记录支持和不支持范围。不得同时维护两套权威来源解析。坐标缺失、旋转镜像、实例覆盖、全局网标及层次端口未获语义支持时保持未知。

端点命中仅为几何候选。同WIRE多线段不必然几何连通，唯一NET属性不证明全部线段导通；交叉、T形接入、总线、跨页网络、物理PIN到PAD和PCB铜连通均须单独验证。当前真实源有176个WIRE、312个LINE、0个NET原子，不能据此断言没有网名；WIRE的ATTR中存在NET声明。

旧生成器设置的Add into BOM=no及Convert to PCB=no不满足真实可制造库器件身份要求；三文件单图页候选工程也不满足PCB交付。整合须保留完整器件身份、封装、模块边界与外部扇出，然后通过官方宿主接口生成、保存、重开、回读，再验证ERC/DRC及适用指标。

该顺序服务于用户要求的通用开源模块学习与复用；不是把目标缩成固定模板或离线演示。完整M2/M4和比赛端到端目标保持进行中。语言分工依据工程ADR，不能称为论文证明。
