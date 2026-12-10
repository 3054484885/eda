# 原理图页的批量库声明观测

2026-12-10，EDA-R90，状态 `in_progress`。服务 K01/S05 的案例理解入口：把单器件的 [库声明关联](native-library-binding-v1.md) 扩展为指定原理图页全部静态器件的 JSON 观测。不是自动模块识别、物理 pin-pad 验证或 BOM 导出。

## 使用

在 D 盘检出的无 profile PowerShell 中运行：

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
node adapters/jlceda/build/native-library-binding-cli.js --input D:/your-source.epru --page-uuid YOUR_PAGE_UUID --all-components true
```

`--component-id` 与 `--all-components true` 必须且只能选择一项；原单器件调用及其输出不变。不根据位号猜页，不默认选第一个页，不合并同名实例。已知空图页返回实际空清单；不存在的页或非 SCH_PAGE 文档报错。

可显式附加 `--scalar-context flat-base-local-library-assumption-v1`，语义与 [R87 四字段预测](native-scalar-attributes-v1.md) 相同。它表达调用者的上下文假设，不建立实际缓存/装配/层级上下文；即使空页也拒绝未知上下文。

原件、当前工作目录和 TEMP/TMP 均须满足既有 D 盘检查。源输入为严格 UTF8，最大 4 MiB；批量页最多 512 个器件，序列化结果最大 64 MiB，超限整体拒绝。结果写 stdout，重定向须使用新的 D 盘私有文件。这些是输入/结果预算，未测进程峰值内存，不是操作系统资源隔离。

## 输出与失败行为

`jlceda-native-library-page` v1 返回源哈希、显式页身份、完整 `bindings`、页内未解析属性及计数。每个 binding 继续保留单器件入口的完整声明、原件定位、编号对照、缺口和状态。批量调用使用共享解析结果，静态归档和原理图库存各执行一次入口调用，后者内部仍执行原生解析；没有引入另一套原生解析器。

编号候选和不足分别计数。它们不是正确率或电气器件通过率；非普通电气符号等也保留在清单中，不能被悄悄跳过。库 META 重复等原有硬错误导致整次调用失败，不返回截断成功清单。静态边界为单页器件，不覆盖其它页、层级实例或完整工程依赖闭包。

固定状态保持 `module_boundary=not-inferred`、`network_membership=unknown`、`inheritance=not-resolved`、`physical_pin_correspondence=not-proven`、`design_use=not-authorized`。批量结果未接不可变归档重建合同、检索索引或生成授权；它是下一步模块/库缺口筛查的输入，不能直接进入制造 BOM 或 PCB。

## 真实开发输入

沿用 OpenBattery 冻结原件，SHA-256 `61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab`；指定已有研发页观察到 125 个器件，52 个编号集合匹配候选、73 个比较不足，无未解析页属性。缺口代码按器件可能重叠：非普通符号/缺封装等各 64 次、未解决引脚覆盖 5 次、重复焊盘编号 2 次、实例与器件符号声明不一致 4 次；不能相加作为独立失败总数。

完整报告 4,914,646 字节，6,504 处来源 locator 逐字对照原件相等；原件哈希不变。U10 的完整 payload 与 R87 既有单器件输出相等；另将全页 125 项分别与当前单器件 API 的完整输出逐项比较，全部相等。TypeScript 全量 316/316、Python 全量 802/802 通过，运行日志留在 D 盘 `.runtime/r90`。这些是已见开发输入的一致性及回归检查，不是独立准确率、真实宿主回读或用户正式四层电源案例。

本轮是嘉立创专业版接入工程。DocEDA/Hardware Descriptions 仅启发层次和来源分离；批量接口及预算是工程决定。MuaLLM/BEIR/Lost in the Middle 本轮没有新增效果实验。正常宿主全 D 运行、保存重开、真实模块迁移与 M0–M6 继续未验收。
