# 映射端点网络分组比较内核

C++20 单次 stdin/stdout JSON CLI。请求合同为 [net-partition-request-v1.schema.json](../../knowledge/schemas/net-partition-request-v1.schema.json)。输入为调用方已明确映射的端点，每个端点包含独立的参考与目标网络名；比较的是映射端点之间的分组关系，不要求两份来源使用相同网络名。

参考网络对应多个目标网络时报告 split_groups，目标网络对应多个参考网络时报告 merged_groups。任意一侧为 null 的端点进入 unresolved_ids，并完全排除在分组比较外；null 不表示 NC。若已知端点发现差异，state 为 different；否则有未知时为 unresolved，只有全部已知且无分裂/合并才为 equal。输出电气验证始终 not-run。

组和网络数组按 UTF-8 字节词法排序，组中 endpoint_ids 与 unresolved_ids 保留请求顺序。字符串仅拒绝全空白，不修剪、不更改大小写或 Unicode 规范化。输入限制 4 MiB、512 端点、ID 512 UTF-8 字节、网络名 4096 UTF-8 字节与 24 层 JSON；重复键、重复端点 ID、额外字段、非法 UTF-8、非整数版本均拒绝，退出码 2。JSON Schema 的字符长度与 integer 语义不足以表达全部 token/字节规则，CLI 运行时追加检查。

```powershell
. ./scripts/project-env.ps1
& ./core/netpartition/build.ps1
```

构建使用现有 MSVC/CMake，输出位于 `.runtime/netpartition-k1-kernel/build`；CTest 检查空输入拒绝。内核不读写知识库、不操作嘉立创宿主、不推断器件对应关系/参数/工况或参考电路的真实性。equal 仅覆盖已提交的映射端点，遗漏器件/引脚或外部边界的完整性由消费者负责，不能作为功能等效、ERC/DRC、仿真或可复用授权。
