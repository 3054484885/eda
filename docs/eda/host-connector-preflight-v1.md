# 嘉立创宿主连接器预检 v1

日期：2026-12-13。状态：`in_progress`。

本阶段核对嘉立创 EDA 专业版 CLI、完整 `.eprj3` 无头打开、官方扩展清单、owned daemon 和 Web 连接器边界，为真实器件、网络和 PCB 内容写入准备可审计前置条件。

## 已确认

- 嘉立创专业版 CLI 可在 D 盘完整 `.eprj3` 副本上创建无头 session，随后可正常关闭。
- 当前探测到的专业版二进制版本为 `4.1.117.3627a1cf`，SHA-256 为 `AB34256A7F63A491F642EC8A5183ADF04CC581C4C153191F777A0C16DF8F0814`。
- 当前 session 的扩展清单只有官方 `eext-common 0.1.32`。
- 目标连接器 UUID `4dae27407c1d43be98e8e210d45fe587` 尚未出现在当前 session 中。
- owned daemon 可以启动并自检，但 `health.windows` 为空，没有形成宿主连接。
- Edge/Web 侧历史导入受浏览器扩展的 file URL 权限阻断；该结果没有执行 host_write。

## 当前能力边界

已有内容写入计划合同、身份围栏、Source API 签名发现、保存/关闭重开回读骨架，以及标题栏和工程树元数据持久化证据。上述结果不能外推为器件、引脚、网络、导线、PCB 几何或制造文件生成成功。

本阶段没有执行真实内容写入，也没有绑定正式四层电源案例。当前阶段保持 `in_progress`，直到连接器可用并完成单器件 Source 写入的保存重开和逐脚回读。

## 下一步

1. 在 D 盘安装并启用连接器，打开嘉立创专业版的外部交互能力。
2. 启动 owned daemon，确认 `easyeda health` 返回非空窗口，并核对版本、工程 UUID 和 session。
3. 读取真实器件的 `libraryUuid/deviceUuid/symbolUuid/footprintUuid/subPartName`、符号引脚几何和封装焊盘几何。
4. 用 `jlceda-content-write-plan-v1` 计划执行单器件写入，保存、快照、关闭重开并逐脚回读。
5. 依次验证一条导线/网络和最小 PCB 器件/焊盘写入，再进入四层电源案例。

阶段权威记录见 [阶段反馈](../progress/2026-12-13-EDA-HOST-CONNECTOR-PREFLIGHT.json)。
