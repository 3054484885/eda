# 库采集到手册引脚对照的受控投影 v1

EDA-R42。此工作包连接 R41 完整库采集报告与 R38 手册来源绑定编号诊断，不关闭 M2 通用识别、T06 真实宿主或 M4 四层工程验收。

## 输入与处理

入口 `scripts/library_capture_projection.py` 接收完整 R41 报告及显式请求。版本化边界为 `knowledge/schemas/library-capture-projection-v1.schema.json`；其中 `$defs/request` 是请求合同。采集报告、规范化资产分别交给现有 R41 独立校验器、`library-assets-input-v1.schema.json` 检查；外层 Schema 不能代替语义重放。

本轮为工程接入：DocEDA/PDF Hardware Descriptions 启发原始结构、身份及来源分层，出处回查沿用证据架构。投影、哈希与调用守卫是工程决定；没有新增论文算法复现、模型运行或准确率结果。

顺序为：完整采集校验 → 子部件选择 → 每行身份/编号与扣留原因 → 规范化资产 → 可选 R38 原始手册报告重放。没有局部几何补猜，也不执行报告携带的 JavaScript。`expected_identity` 是调用者声明；不根据 UUID 推断制造商、MPN 或封装。

请求例子（合成实验必须填写 `synthetic-fixture`）：

```json
{
  "schema_version": 1,
  "subpart": "A",
  "capture_method": "synthetic-fixture",
  "expected_identity": {
    "manufacturer": "Synthetic",
    "mpn": "TEST-MODULE",
    "package": "HSOP"
  }
}
```

真实采集的 `capture_method` 可声明为 `official-read-only-cli`，但这个声明和一致的 trace 都不是宿主/生产者认证；输出固定保留 `caller-declared-not-authenticated`。采集报告没有权威捕获时间，规范化 `captured_at` 保持 null，不用转换时间替代。

## 子部件、扣留与损失

- 多子部件必须显式选择一个；未选择返回 `selection-required`、`normalized_assets=null`，不自动取第一个。
- 单子部件可以自动选择；空 `subPartNames` 按 R41 的默认 geometry 规则表示一个未命名部件，不解释成无引脚。
- 对照范围始终是所选 Symbol 子部件与完整返回 Footprint，不拼接其他子部件，不宣称整器件编号完整。
- Device、Symbol、Footprint 各自保留 `library_uuid`，跨库不自动统一或当成冲突。
- 空编号、单几何内重复编号、跨子部件共享编号、范围/不支持编号保留原始字符串和原因；在旧资产合同中用 null 扣留，避免产生编号对应候选。这里 null 仅是有损输入的缺证表示，不是 NC、0 或不存在。
- 每个部件和焊盘组保留原 trace 索引，每行保留 item 索引、ID、原编号、状态、原因及规范化编号。未选部件仍有完整行记录。
- 选中符号或 Footprint 的返回列表为空时为 `empty-inventory`，不提供空资产成功；失败/缺失读取报告为 `capture-incomplete`，不消费其部分资产。伪装成成功但内部不一致的报告直接拒绝。
- 坐标、名称、电气类型、额外属性留在完整 `capture_report`；旧编号输入不含这些信息，不做坐标单位换算。10 mil/mil 的单位声明来自 R41 校验结果。

嵌入的是完整解析 JSON，`capture_report_sha256` 为现有规范 JSON 算法的内容摘要，不是原文件字节摘要。需要原始字节证据时沿用 R41 不可变归档；不得据此声称保留了原 JSON 的空白/键顺序/编码。

## 使用与消费守卫

从开发仓库根目录的无 profile PowerShell 运行：

```powershell
. ./scripts/project-env.ps1
python scripts/library_capture_projection.py --report D:/exchange/capture.json --request D:/exchange/projection-request.json --out D:/exchange/new-projection.json
```

同时执行 R38 手册来源对照：

```powershell
python scripts/library_capture_projection.py --report D:/exchange/capture.json --request D:/exchange/projection-request.json --root D:/path/to/knowledge --proposal <已归档封装列报告ID> --out D:/exchange/new-source-diagnostic.json
```

`--root/--proposal` 必须一起给出。`compare_source` 只接收完整投影，先根据嵌入采集与请求重建全部投影并逐项核对，再调用 R38；手改规范化编号并重算资产哈希不能通过。R38 随后检查来源活跃性、完整报告、父链、原文锚点、身份和未解决行。没有可投影资产时返回 `withheld`、`source_binding=not-run`，不会声称已核对所填来源 ID。

输出保持 `not-proven`、`not-authorized`。有编号候选仍不证明订货封装适用性、物理 pin-pad 对应、电气正确性、设计可用性或工程完整。来源修订后旧报告不会自动更新，使用前须重新运行；旧投影对当前实现/Schema 哈希不一致时拒绝，历史内容不改写。

报告和结果最多 32 MiB，请求文件最多 64 KiB；文件输入采用严格 JSON 解析。所有路径位于 D 盘，输出为知识库外的全新文件，不覆盖既有文件或权威对象/记录。诊断不进入资料检索；存档使用现有不可变入口和 pipeline-run 隔离，不能作为工程验证字段导入。

## 验证范围

定向测试涵盖跨库、多子部件未选/错选、默认部件、空几何、空/复合/重复/共享编号、伪造成功/投影、严格 JSON、新文件与知识库保护、真实 Python CLI、来源锚点和未知行、归档恢复与检索隔离。成功资产是合成输入；历史真实断连报告只验证失败保持，不表示当前宿主已经重新探测。具体次数、日志和执行结果见 R42 阶段反馈。
