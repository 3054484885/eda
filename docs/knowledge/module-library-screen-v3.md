# 模块筛查消费手册 OCR 脚位说明 v3

2026-12-11 R122 新增 `ocr_discovery[].selection`，可选 `unique-group`（缺省）或 `declared-package`。后者只按归档组件的封装字面声明与整页标题候选关联选组，不按目标脚名择优。仍消费原诊断并扣留物理适用性缺证；详情和不同厂商开发失败见[区域发现说明](ocr-pin-discovery-v1.md)及[R122反馈](../progress/2026-12-11-EDA-R122.md)。下文保留R120原始验证范围。

2026-12-10，EDA-R120，进行中。此入口把 [R119 OCR 脚位说明](ocr-pin-labels-v1.md)接入既有 [嘉立创模块/库筛查 v2](module-library-screen-v2.md)。它服务 K01/K02/S04/S05 的模块来源核对，不构成自动选型或可复用模块资格批准。

## 合同与行为

EDA-R121 增加可选整页 `ocr_discovery` 绑定，避免手填图框。与显式 `ocr_labels` 互斥到组件粒度；唯一候选区域复用同一诊断，多组保留歧义。算法、真实三组结果和未支持项见[整页区域发现](ocr-pin-discovery-v1.md)。

[计划合同](../../knowledge/schemas/module-library-screen-plan-v3.schema.json)显式使用 `schema_version:3`，保留原 `candidate_record_id`、`library_record_id` 和完整 `components` 绑定，新增 `ocr_labels` 列表。每项为完整 R119 计划；运行时复用其唯一 Schema 校验，必须指向同一精确 ENET 记录和一个选中的组件，同一组件禁止重复绑定。不按“内容看起来一样”接受另一条记录，也不由调用方直接提交诊断结论。

[实现](../../scripts/module_library_screen_v3.py)在同一读取验证作用域中完整重算 v2 模块/库对照与每份 OCR 诊断。v2 原缺口、删除记录、原生引脚/焊盘声明及完整边界网络继续保留，v1/v2 行为不变。新入口只接受当前活跃来源，不提供历史放宽选项。

| 观测 | v3 模块缺口 |
| --- | --- |
| 组件未提供 OCR | `ocr-source-not-supplied`，输出证据为 null |
| 所选区域无编号说明 | `ocr-no-numbered-labels` |
| 有裁剪文字 | `ocr-region-clipped`，沿用 R119 整区扣留 |
| 导出引脚仍未匹配 | `ocr-unmatched-export-pins` |
| 重复/字面不同/目标名称未知等 | 保留每条 R119 状态并加入 `ocr-<state>` |
| 有 OCR 证据，包括全部字面相同 | `ocr-physical-applicability-unverified` |

`shortages` 进入原有 `withheld` 和汇总计数。最后一项不是认定器件错误，而是声明本入口不具有证明精确 MPN/封装适用性与物理映射的能力；后续需要能消费独立依据的适用性判定。置信度、字符串一致或原生库编号一致均不能跳过它。未解析背景文字保存在完整报告中，不一律解释为器件错误。

使用无 profile PowerShell，从 D 盘工作树运行：

```powershell
. ./scripts/project-env.ps1
python scripts/module_library_screen_v3.py --root 'D:/eda agent/knowledge' --plan 'D:/path/plan.json' --output 'D:/path/screen.json'
```

计划最大 256 KiB，最终结果最大 64 MiB；继承的输入预算不是进程内存沙箱。输出在权威库外且不能覆盖已有文件。完整报告含私有来源声明，只保存在本地运行目录。

## 实际开发验证

复用既有 OpenBattery U10 ENET、原生库页与 AMS1117 第 1 页 OCR，不新增模型运行、数据导入或权威记录。模块仍含三条边界网络和 51 个外部器件。v2 原有库声明对照未报缺口；v3 增加字面差异、未匹配端点与物理适用性缺证三类缺口，所选组件变为 withheld。OCR 行保持 2 条 literal-different、1 条 literal-exact，未匹配第 4 脚 TAB。这个结果说明证据已被模块消费者采用，不说明器件真的不兼容。

复用 R119 已验证完整备份的恢复库，重算结果与原库逐项相同；本轮没有重新制造一份备份或声称又执行了恢复。真实 CLI 与 API 输出一致，原库 doctor 通过。权威库仍为 610 条记录、6181 个检索单元。原始结果/计划/日志在 `.runtime/r120/`，不公开完整材料。

四项合成测试覆盖精确关联、缺省/部分/裁剪证据、旧来源/错记录/重复绑定拒绝、原缺口与边界保留，以及恢复/CLI/覆盖和权威目录保护。合成 OCR 载荷只测消费规则，不测 OCR 识别准确率。完整回归结果见阶段反馈。

## 论文、平台与剩余工作

DocEDA 的分层表示、MuaLLM 的回源和 Hardware Descriptions 的来源/适配分离提供工程启发；本轮是既有证据消费者接线，未复现论文算法。BEIR 独立标签与 Lost in the Middle 位置实验仍缺。AI 审查子任务正文被网关省略，未执行独立审查；不冒充人审。

本轮未执行嘉立创宿主写入、保存重开、四层布局布线、仿真、制造输出或保锁改版。安装包路径调查沿用 [R110](../eda/installer-path-review-r110.md)；本轮在线查询未返回可用正文，不能宣称确认新的官方启动配置。M0–M6、T06 与完整赛题继续开放，下一步需精确封装/TAB/工况依据和正常专业版宿主往返。
