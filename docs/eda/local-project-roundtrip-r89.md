# 完整本地候选与宿主往返准备（EDA-R89）

日期：2026-12-10。状态：`in_progress`。退出条件仍为正常官方宿主打开完整工程副本、显式保存、重开和新回读对账；本次没有达到退出条件。

## 实际生成与校验

复用现有 `schematic-project-cli.js`，从 `examples/jlceda/schematic-source-v1.json` 在 D 盘私有 `.runtime/r89/GeneratedSchematic` 生成三文件候选：manifest、`sch/Schematic1/Schematic1.ecfg` 与 `sch/Schematic1/P1.esch2`。生成器报告磁盘三文件一致、4 个引脚的离线网络比较匹配。它只是双端器件合成夹具，不是电源设计，也没有 PCB、BOM 或制造输出。

安装版 `4.1.117.3627a1cf` 的官方 `format validate` 分别检查父配置与图页：2 条记录和 38 条记录，均为 0 errors、0 warnings、1 info。父配置的 `META.board`、图页的 `META.schematic` 各有 `REF_UNVERIFIABLE`，因为目标文档未包含在被校验的单文件内。manifest 没有通过这个源记录校验器验证；不能将两次单文件通过称为完整工程通过。没有更改数据以隐藏信息项。

## 新的环境证据

本次官方 `open --help` 明确支持 `--path` 打开 `.eprj3` 文件夹工程，且描述磁盘/编辑器双向同步。这是接口说明，没有实际打开来证明同步行为。

官方 `mode query` 返回 `ONLINE`；`config query` 返回工程及库目录位于 Windows 用户 Documents 下的 C 盘目录。全局帮助说明 `ONLINE` 模式不能通过 `mode switch` 切换。这些只读结果不能证明显式 D 盘工程必然写到 C 盘，但足以说明尚未证明满足全 D 盘项目约束。没有调用 `config set`、`mode switch` 或 `open`，没有迁移全局 home/config，没有关闭用户窗口。

CLI 子进程 stderr 继续出现 Chromium cache creation 失败。未测定实际缓存目标或实际写入位置，不能据此宣称没有 C 盘写入，也不能把这个错误解释为格式校验失败。

## 下一动作

先调查受支持的宿主项目数据、索引、日志与缓存路径覆盖和可隔离启动方式，确认项目受控资料不落 C 盘。然后对这份合成候选执行一次有界的本地打开/保存/重开实验，记录原始失败和新回读；不以重复盲开或云端导入替代。正式四层电源案例仍需用户确定，合成工程不代替该验收。

本次是平台接入实证，没有复现论文算法、没有模型推理或 AI 准确率测量。M0–M6 与完整赛题仍未验收。私有响应、目录、终端输出在 D 盘 `.runtime/r89`，公开只保留脱敏结果和响应集合 SHA-256。
