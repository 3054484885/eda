# 来源摄取扩展候选包

当前唯一分发包为 [eda-source-intake.eext](eda-source-intake.eext)，版本 `0.3.1`，14033 字节，SHA-256 `76bfd705c20bc4301a2fca90f8dc2f4d0be76e43469e8f3cf7845c47e39e9002`。包内仅 manifest 与浏览器 JS，包含固定 js-sha256 及完整 MIT；不含工程、请求、模型或私有路径。历史版本从 Git 查询，不复制多版本目录。

0.3.0 已在真实宿主出现 ready 并消费一次任务，结果在 intent/导入之前因官方 File.name 返回完整路径而 blocked。0.3.1 修正名称包装：固定路径、实际长度和摘要仍须一致，导入 File 使用已验证原字节和规范名称。独立修正的窗口启动器不再把自建观察编号冒充官方 CLI session；它仍接受宿主原有权限与目录检查。

0.3.1 尚未现场加载或导入。旧 result 保持终态，不删除、换 run_id 或自动重投。仅已独立确认未尝试 intent/导入、目录仍空、旧消费者已停的前置失败，才可制定显式恢复；unknown 必须保留现场。用户按官方机制更新，外部交互权限由用户真实授予。

源码、完整合同、CLI 与已知限制见 [扩展说明](../../adapters/jlceda/eext-intake/README.md)。构建摘要见 [build-receipt.json](build-receipt.json)。本包仍为候选，完整 M4.1/A1、来源修订、独立重开、pin-net/pin-pad 与 DRC 尚未完成。
