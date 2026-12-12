# 嘉立创 EDA 内容写入 API 发现记录

日期：2026-12-13

本文只记录本机嘉立创 EDA 专业版 4.1.117 API 索引中观察到的接口签名和接入边界。API 文档存在不等于接口已经通过真实工程写入验收；真实写入仍必须经过独立计划校验、持久化屏障、文件快照、关闭重开和回读。

## 已观察的原理图接口

来自本机 `.runtime/easyeda-agent-v1.18.0-source/internal/apidoc/api-index.json`：

| 命名空间 | 方法 | 观察到的签名 | 稳定性/摘要 |
| --- | --- | --- | --- |
| `eda.sch_PrimitiveComponent` | `create` | `create(component: {...})` | beta，创建器件 |
| `eda.sch_PrimitiveComponent` | `modify` | `modify(primitiveId: string | ISCH_PrimitiveComponent, property: {...})` | beta，修改器件 |
| `eda.sch_PrimitiveComponent` | `get` / `getAll` | 按 ID 或组件类型读取 | beta，读取器件 |
| `eda.sch_PrimitiveComponent` | `getAllPinsByPrimitiveId` | `Promise<Array<ISCH_PrimitiveComponentPin> \| undefined>` | beta，读取器件引脚 |
| `eda.sch_PrimitiveWire` | `create` | `create(line: Array<number> \| Array<Array<number>>, net?: string, color?: string \| null, lineWidth?: number \| null, lineType?: ESCH_PrimitiveLineType \| null)` | beta，创建导线 |
| `eda.sch_PrimitiveWire` | `get` / `getAll` | 按 ID 或网络读取 | beta，读取导线 |
| `eda.sch_Document` | `save` | 文档保存接口 | 返回成功不等于落盘确认 |

宿主文档还明确给出了 `SCH_SourcePrimitiveComponent.add`（`ISCH_SourcePrimitiveComponentAddOptions`）这一源数据写入入口，并建议 CLI 场景优先使用它，而不是画布层 `sch_PrimitiveComponent.create`。该接口的关键边界已经在本机文档中观察到：

- `projectId`、`schematicName`、`pageName`、`libraryUuid`、`name`、`x`、`y`、`designator`、`rotation`、`mirror`、`subPartName` 和 `properties` 是写入选项；
- 返回 `ok` 只表示 Source 数据已写入，网表、DRC 和区域查询的读模型异步刷新；
- `Symbol`、`Device`、`Footprint`、`Unique ID` 等由内部维护的保留属性不能放进 `properties`；
- 放置前应先从库几何取得外形和引脚相对坐标，放置后再用 Source 引脚几何复核绝对坐标；
- 删除后重建会重新分配 `gge<N>`，需要保留已有 PCB 关联时不能用删除重建代替替换。

这比“调用 create 后读取返回对象”更接近比赛所需的 CLI 自动生成路径，但仍未完成真实器件写入验收。

原理图写入顺序必须先绑定工程、原理图、图页和宿主 session，再执行器件或导线操作。器件的库身份、封装、符号、引脚和来源不能由 API 返回的部分字段推断；写入计划必须带完整身份和来源证据。

## 已观察的 PCB 接口

| 命名空间 | 方法 | 观察到的签名 | 稳定性/摘要 |
| --- | --- | --- | --- |
| `eda.pcb_PrimitiveComponent` | `create` | `create(component: {...})` | beta，创建器件 |
| `eda.pcb_PrimitiveComponent` | `modify` | `modify(primitiveId: string | IPCB_PrimitiveComponent, property: {...})` | beta，修改器件 |
| `eda.pcb_PrimitiveComponent` | `get` / `getAll` | 按 ID 或层读取 | beta，读取器件 |
| `eda.pcb_PrimitiveComponent` | `getAllPinsByPrimitiveId` | `Promise<Array<IPCB_PrimitiveComponentPad> \| undefined>` | beta，读取器件焊盘 |
| `eda.pcb_PrimitivePad` | `create` | `create(layer, padNumber, x, y, rotation?, pad?, net?, hole?, ...)` | 未标稳定性，创建焊盘 |
| `eda.pcb_PrimitivePad` | `modify` / `get` / `getAll` | 按 ID、层、网络和锁定状态读取或修改 | beta/未标，需真实回读 |
| `eda.pcb_Document` | `save` | 文档保存接口 | 返回成功不等于落盘确认 |

PCB 写入计划还必须显式声明单位、坐标原点、层、旋转、镜像、板框、封装身份、焊盘身份和锁定约束。候选中心点或离线相对布局不能直接当作宿主 PCB 实例。

## 版本和接口风险

1. 本记录只绑定本机 API 索引和 4.1.117 宿主实验，不外推到其他版本。
2. `create` 的对象参数在索引中以截断的 `{...}` 展示，不能据此猜测完整对象结构；必须通过官方文档和真实工程回读确定字段。
3. API 返回 `true`、返回对象或内存读取变化，都不能单独证明文件已经保存。
4. Source API 的强制异步落盘和读模型刷新存在时序边界，调用后必须等待持久化屏障再读取。
5. 一次实验只允许引入一个主要未知变量，器件、网络、导线、封装、PCB 几何和 DRC 应分开验证。

## 下一步验收入口

1. 固化原理图最小内容写入计划合同，先新增一个有明确库身份的器件，再验证引脚和封装回读。
2. 在独立完整 `.eprj3` 副本中验证一条导线/网络，并分别记录页面回读、`.esch2` 快照、关闭重开和回读匹配。
3. 固化 PCB 最小几何写入计划，先验证受控布局移动，再验证焊盘或走线。
4. 只有内容写入合同通过后，才进入四层电源开源案例和复杂 ERC/DRC。

