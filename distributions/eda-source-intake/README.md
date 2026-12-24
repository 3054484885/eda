# 来源摄取与回读扩展候选包

当前仅保留 [eda-source-intake.eext](eda-source-intake.eext)，版本 `0.4.2`，20087 字节，SHA-256 `06b168c90e8316deb5b5cb55f22ca1e5fd4c5aa2d16203f39b7a4700ad1a89e0`。历史版本从 Git 查询，不复制多版本目录。包只含 manifest、浏览器 JS 和固定摘要依赖的 MIT 许可，不含工程、请求、模型或私有路径。

0.3.1 已真实完成 OpenBattery 官方导入及5文件完整来源快照，见[实际摄取记录](../../docs/progress/2026-12-24-M4.1-A-OFFICIAL-INTAKE-SUCCESS.md)。0.4.2 修正原0.4.0仅首页注册的入口，在激活原理图的“AI 来源回读”菜单中提供固定来源源码/ENET/EPRO2 回读，以及受限保存、持久化屏障和关闭标签证据；已构建和替身测试不表示本机0.4.2已加载或实际执行。

旧 job/result 与摄取 intent 保留，不删除、换 run_id 或重新导入。回读使用独立 readback_id 和预备空目录，来源页须先在官方界面激活。安装仍走官方机制，外部交互权限由用户授予；不修改权限存储或扩展 UUID。

源码、合同和限制见[扩展说明](../../adapters/jlceda/eext-intake/README.md)，构建摘要见[build-receipt.json](build-receipt.json)。结果仍为 candidate；完整 M4.1/A1、独立新鲜进程、pin-net/pin-pad 与 DRC 未完成。
