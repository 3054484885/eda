# 嘉立创原理图整页库声明的归档与重放

2026-12-10，EDA-R91，整体状态 `in_progress`。消费 [R90 整页库声明](../eda/native-library-page-v1.md)，把原件、显式计划和完整观测通过现有不可变对象/记录关联起来，支持按精确器件 ID 取回候选。下一消费者是 S05 模块和库缺口筛查；本入口不授予原理图、PCB 或 BOM 生成资格。

## 数据合同与实现边界

计划的唯一机器合同为 [jlceda-library-page-plan-v1.schema.json](../../knowledge/schemas/jlceda-library-page-plan-v1.schema.json)。必填 source_record_id、page_uuid 和 scalar_context；显式 null 表示没有声明普通字段的静态上下文。唯一非空上下文仍只是 `flat-base-local-library-assumption-v1` 假设，没有建立实际宿主继承、缓存或装配语义。

Python [library_page_store.py](../../scripts/library_page_store.py) 负责来源和存储，调用固定本地构建的 TypeScript `native-library-binding-cli.js --all-components true` 重建完整结果，没有在 Python 中复制原生 EDA 语义。packet 的观测形状沿用该 TS 生产者，读取时完整重建并规范编码对比，而不是只信 JSON Schema、数量、哈希或某几个字段。**这是同实现重放，一致性不证明独立语义正确性。**

原件必须已按 `pipeline-run` 导入，最大 4 MiB。新 plan 派生自 source，packet 派生自 plan；均为 `pipeline-run/unverified`，继承来源许可，不进入通用文本检索。未知许可保持 unknown，不能因成功重放变成可公开或可制造。source descriptor 保留原件 ID、字节哈希、URI、许可、状态与父引用。

重放指纹绑定固定 CLI 及其原生解析依赖 JS、Unicode17 配置、plan schema、当前 Python provider 与 Node 可执行文件。变更指纹后拒绝用新工具静默解释旧 packet，需要保留匹配工具版本或重新归档新记录。指纹不是签名或完整运行环境证明；Python 依赖库/操作系统没有因此被冻结。

入口检查完整 derived_from 与显式 dependency_record_ids 闭包，拒绝评测祖先、缺失、循环和默认过期依赖。历史访问仅放宽活动状态，不放宽来源完整性、角色、许可或评测隔离。resolve/query 都校验完整页，query 在校验后按原始 component_id 精确选择，保留前导零和 Unicode 身份，不根据位号猜测。

## 使用

在 D 盘检出的无 profile PowerShell 中加载环境，先构建 TS，再通过现有 kb 入口导入有合法来源的原件。以下 YOUR_* 必须替换为实际记录和身份；示例不提供一个假来源。

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
./.venv/Scripts/python.exe scripts/kb.py --root D:/your-store ingest D:/your-source.epru --uri YOUR_SOURCE_URI --kind pipeline-run
```

把该导入返回的 source_record_id 写入 D 盘计划 JSON：

```json
{
  "schema_version": 1,
  "kind": "jlceda-library-page-archive-plan",
  "source_record_id": "YOUR_64_HEX_RECORD_ID",
  "page_uuid": "YOUR_EXACT_PAGE_UUID",
  "scalar_context": null
}
```

```powershell
./.venv/Scripts/python.exe scripts/library_page_store.py --root D:/your-store archive --plan D:/your-plan.json
./.venv/Scripts/python.exe scripts/library_page_store.py --root D:/your-store resolve --record YOUR_EVIDENCE_RECORD_ID
./.venv/Scripts/python.exe scripts/library_page_store.py --root D:/your-store query --record YOUR_EVIDENCE_RECORD_ID --component-id YOUR_COMPONENT_ID
./.venv/Scripts/python.exe scripts/evidence_base.py --root D:/your-store index
./.venv/Scripts/python.exe scripts/evidence_base.py --root D:/your-store doctor
```

可用 `archive --observed-report D:/your-report.json` 要求已有报告与完整原件重建相等，任一不等在权威写入前拒绝。resolve/query 的 `--historical` 显式访问旧活动状态；它不保证匹配工具当前可用。完整输出有原件内容和定位，重定向仅写 D 盘私有运行目录，不自动发布 Git。

## 失败、预算与恢复

归档持有现有 store writer lock，重建/比较在只读 verification scope 内完成，退出只读作用域后才写权威记录。两条记录不是跨文件事务：若父 plan 已写而 packet 写入失败，报 `PartialArchiveError` 和 `completed_record_ids`，保留已确认父记录，不删除历史或报整体成功。相同输入可幂等重试，重试前仍需核对失败情况。

JSON 拒绝重复键、非有限值、孤立代理字符和超过 96 层嵌套。计划最大 64 KiB、观察最大 64 MiB、packet 最大 65 MiB；TS 保留 512 器件上限。固定 CLI 45 秒超时，非零退出或异常 stderr 拒绝归档。TEMP/TMP/TMPDIR 在创建前检查 D 盘路径，临时目录显式传入，不调用可能先向其它盘写探针的 gettempdir；已缓存默认路径只读检查。subprocess 使用参数列表、shell=False，并去掉 NODE_OPTIONS/NODE_PATH。字节预算不限制子进程 stdout 捕获峰值，也不是 OS 内存/文件系统沙箱；本地 Node 和 CLI 属于受信代码。

## 实验与资格

真实实验沿用已见 OpenBattery 开发原件，SHA-256 `61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab`，指定页共 125 器件。R90 的 52 编号候选、73 不足完整保留，没有通过归档改变任何资格。隔离基座中完成原件+plan+packet 三记录导入、全页重放、U10 精确查询、索引/doctor、备份与全新目录恢复及两项对账；诊断记录产生 0 检索单元。

专项测试覆盖幂等、精确身份、报告篡改、重新哈希伪造、源损坏、评测祖先/额外依赖、历史/过期、许可/状态提升、工具变更、超时/失败释放锁、C 盘临时目录、部分写入和恢复。实际测试结果和主基座是否入库以 [本轮反馈](../progress/2026-12-10-EDA-R91.json) 及脱敏证据为准，不能把隔离实验说成主基座已经更新。

DocEDA / Hardware Descriptions 只提供表示分层和来源追踪的动机；本轮未复现其抽取算法。MuaLLM / BEIR / Lost in the Middle 没有新增效果实验。正常专业版宿主保存重开、物理 pin-pad、模块边界、用户正式四层电源、独立准确率、仿真制造及保锁改版仍未验收，M0–M6 不变。
