# 来源绑定的 JSON 模型仿真入口 v1

日期：2026-12-09。EDA-R17 把 R16 不可变模型关联包接入共享 ngspice 执行器。当前支持显式测试电路、一个受限语法模型、工作点及瞬态分析；这是数值实验工具，模型与真实器件的适用性仍须另验。

## 数据与执行链

```mermaid
flowchart LR
  A[版本化 JSON 请求] --> B[重建模型关联包及全部来源]
  B --> C[哈希与有限模型语法检查]
  C --> D[生成独立网表及端口映射]
  D --> E[受控启动配置与 ngspice]
  E --> F[波形解析和前后身份核对]
  F --> G[报告与不可变归档 / 恢复]
```

结构合同是 [spice-model-circuit-v1.schema.json](../../knowledge/schemas/spice-model-circuit-v1.schema.json)，模型语法边界见 [编译合同](spice-model-compile-v1.md)。请求引用 `packet_record_id`、原模型 `source_sha256`、精确子电路名、按声明次序的端口，以及完整的 `acknowledged_issue_codes`。确认问题只表示调用者已见诊断；不改变原包的未知、修订差异或工程未验证状态。

原始模型/PDF 保留为不可变字节对象，结构化身份、工况、证据、请求和报告使用 JSON。输出依靠原文来源重建与核验，不把搜索缓存作为模型身份。模型端口连接的是调用者声明的测试节点，不自动等于封装引脚或 PCB 焊盘。

## 使用入口

从项目工作树使用 no-profile PowerShell，先加载 D 盘项目环境：

```powershell
. .\scripts\project-env.ps1
python scripts/spice_model_runner.py --root D:/path/to/knowledge --request D:/path/to/request.json --solver D:/path/to/ngspice_con.exe --run-dir D:/path/to/fresh-run
```

输出目录必须全新。文件入口拒绝重复 JSON 键、额外字段、未知数量、错误哈希、已失效来源及不完整问题确认，再启动求解器。仅接受显式 `native` 或 `psa` 兼容模式，无自动切换。内联模型使用 `psa` 对完整网表做 PSpice 兼容转换；本轮首个协议错误使用 `ps`，保留了无法识别 IF 的失败日志。工具依据为本地 ngspice47 官方手册第 12.11.5 节、PDF 物理第 377 页。

复用 [理想电路执行器](spice-simulation-v1.md) 的进程预算、流/文件大小检查、raw 解析、受控环境与新目录保护。共享内部 `_simulate` 是 Python 实现复用接口；不作为可运行任意 Python 调用者的安全隔离边界。有限模型语法也不是操作系统沙箱。

运行保存 JSON 请求、生成网表、节点/元件/端口映射、日志、原始波形、stdout/stderr、受控启动文件和报告。前后观察核对模型关联及其当前依赖、求解器和主要实现/Schema 身份；身份改变、非零退出、异常 stderr 或不完整波形不被记作数值完成。前后观察不能排除中途改写后恢复，也不是所有传递依赖锁定或发布者认证。

## 真实实验及恢复

实际协议是 [verify_spice_model_backend.py](../../scripts/verify_spice_model_backend.py)。私有完整产物在工作树 `.runtime/jlceda-r17-final-qa-02/`；01 失败目录保留。冻结十份实现/Schema/协议，执行五个求解案例、两个运行前拒绝，再通过 CLI 归档、索引、doctor、备份与恢复。脱敏摘要见 [R17 证据](../development/evidence/eda-r17-model-backend.json)。

| 固定案例 | 实际观察 | 解释范围 |
| --- | --- | --- |
| native 工作点 | 求解失败，数值 unknown | 保留方言错误 |
| psa 标称工作点 | 5.005542026265459 V | 固定测试电路的观察 |
| psa 修改反馈电阻 | 7.503545957637873 V | 对原 5 V 目标的失败区分 |
| psa 输入启动变化 | 1629 点，末值约 5.005542 V | 数值采样完成，未作启动性能验收 |
| psa 外部负载变化 | 1614 点，平均电流约 5.005542→10.005540 mA | 显式激励造成约 5 mA 变化 |

负载变化采用输出经 1 kΩ 接一个 0→−5 V 的外部刺激节点，输入保持 12 V；它是验证执行链的测试激励，不宣称实际开关负载或成品电源结构。第四模型端口接明确的独立 0 V 测试终端；不推断真实 TAB、NC 或可删除。

70 条 CLI 记录、107 条记录、197 个权威对象/记录文件完成归档恢复字节核对，完整关联包恢复一致，两侧 doctor 通过；原资料检索单元维持 777，新增诊断单元为零。评测比较报告按 excluded kind 保存，运行产物也不进入资料检索文本。恢复还需工具快照或对应 Git 版本以重现历史算法。

## 仍待验证

TI 2014 模型引用旧手册，与当前 PDF 修订和新旧硅信息存在差异；精确 MPN/封装适用性和第四模型端口物理映射未知。模型调整端电流表现也不能替代当前手册的典型参考。所有报告保持 `electrical_acceptance=not-run`、`host_verification=not-run`、`record=unverified`。

本轮没有自动识别手册、自动提取参考电路、模型生成、温度/容差/热/寄生/EMI 或硬件对照；没有真实宿主原工程保存重开及用户四层电源验收。S09/E12 和整体目标继续进行中。

P1/P5 的结构、身份和出处分离用于关联包消费，P2 的回原文用于来源核对；有限语法、预算、启动模式及状态机是工程决定。五篇基座论文不证明本工具的数值精度、模型适用性或工业水平。P3 独立检索标注及 P4 上下文位置实验本轮未新增。
