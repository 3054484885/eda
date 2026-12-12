# 嘉立创 daemon 活性预检 v1

日期：2026-12-13。状态：`in_progress`。

本增量阶段对 D 盘配套 `easyeda` daemon 做了新鲜启动、健康检查和停止，确认服务层可用性与嘉立创连接器缺失是两个独立问题。

## 观测结果

- daemon 版本：`v1.18.0`。
- 端口：`127.0.0.1:60832`。
- CLI 与 daemon 版本门禁：`ok`。
- daemon 自身健康：`ok`。
- `health.windows`：空数组。
- connector 状态：`fail`，没有 EasyEDA 窗口连接。
- 检查完成后已停止 daemon，未留下持续运行的后台服务。

## 结论

服务层已经可以启动并通过身份/版本健康检查；当前不能执行真实库查询或内容写入，因为专业版窗口没有加载 EDA Agent Connector。连接器包仍位于 `D:\easyeda-agent\easyeda-agent-connector.eext`，下一步需要在专业版中导入该 `.eext`，打开工程并启用“允许外部交互”。

这次观测没有修改工程，没有执行器件、网络、PCB几何或制造文件写入，也没有证明连接器安装成功。

## 下一步

1. 在嘉立创 EDA 专业版扩展管理中导入连接器 `.eext`。
2. 重启专业版，打开 D 盘测试工程并启用“允许外部交互”。
3. 再启动 daemon，要求 `health.windows` 返回非空并核对窗口、工程和版本身份。
4. 从真实库查询器件身份和引脚几何，进入单器件写入回读链路。

阶段权威记录见 [阶段反馈](../progress/2026-12-13-EDA-DAEMON-LIVE-PREFLIGHT.json)。
