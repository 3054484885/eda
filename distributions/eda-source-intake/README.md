# 来源摄取扩展候选包

当前唯一分发包为 [eda-source-intake.eext](eda-source-intake.eext)，版本 `0.1.0`，6141 字节，SHA-256 为 `481e6536c753e2a8a9b02b5bb083ba6155686348b0b74dc6e622b010a6203fc2`。包内仅 `extension.json` 和 `dist/index.js`；不含工程、请求、私有路径或模型。

这是本项目自有候选扩展，不是嘉立创官方产品，也不是完整 AI 硬件 Agent。源码、单次导入合同、D 盘限制与可重建命令见 [来源摄取说明](../../adapters/jlceda/eext-intake/README.md)，实际构建摘要见 [build-receipt.json](build-receipt.json)。每次更新只维护当前分发路径，历史版本从 Git 提交查询，不复制带日期的包目录。

只在已核对 D 盘路径的隔离专业版实例中，通过“高级 → 扩展管理器 → 导入”安装。外部交互权限由用户在官方界面手动授权；不得修改内部权限存储或伪造调用者身份。来源菜单需要预先准备的固定白名单 JSON 请求，并只向其空隔离目录执行一次官方离线 EPRJ3 导入。

当前真实观察只证明隔离窗口和扩展管理器已打开；尚未证明本包安装、授权、API 成功、独立重开、来源闭包或工程正确性。完整 M4.1 仍在进行，详见 [节点反馈](../../docs/progress/2026-12-24-M4.1-N1B-4E-EEXT-INTAKE-UI.md)。
