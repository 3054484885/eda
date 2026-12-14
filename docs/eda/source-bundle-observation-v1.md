# EPRO2/EPRU 来源读取与显式 ENET 配置

日期：2026-12-12。状态：source-only / observed-candidates；M2/M4 进行中。

## 输入链与原件

`epro2_source.py` 对有限 ZIP 配置执行 CRC、路径、成员预算和哈希检查，只输出原字节 `source.epru` 与 `inventory.json`。原始 ZIP 保留图像；本入口没有完整工程恢复、格式转换或宿主写入。必须在无 profile PowerShell 同进程加载 `scripts/project-env.ps1`，所有输入输出及缓存位于 D 盘。

最多 32 MiB 压缩包、512 项、单项 16 MiB、展开总量 128 MiB；只允许 stored/deflated。拒绝路径逃逸、Windows 别名、重复/大小写冲突、文件父目录碰撞、加密和特殊文件。元数据小数先按原数字词法检查，拒绝超安全整数、非有限、下溢为零及十进制往返丢失；普通 0.1 可接受，原词法仍留在原 ZIP。输出目录必须全新；I/O 失败可能留下 source 而没有 inventory，不能视为成功或原子事务。路径检查不构成对恶意并发替换的沙箱证明。

整工程导出可包含 `PANEL`。来源观察保留其原始记录、行号和整包哈希，但不为 `PANEL` 建立板级绑定，也不验证拼板几何。未知文档类型仍拒绝。`PANEL` 的保留不表示拼板可读取、修改或制造。 EPRU 保留单文件哈希和原行号；不伪造 EPRJ3 manifest。BOARD→SCH→SCH_PAGE 和 PCB 由明确 META 引用绑定。共享库只保留一份 observation，各 binding 按精确 uuid 展开。firstTicket 是非负安全整数的 opaque 数据，不参与版本选择或重放；重复 atom/document、控制状态和历史仍拒绝。CONFIG/BLOB/FONT/库数据保留不等于完整语义验证。

## 命令

```powershell
. ./scripts/project-env.ps1
python scripts/epro2_source.py --input D:/sources/design.epro2 --output-directory D:/sources/new-extracted
node adapters/jlceda/build/source-bundle-cli.js --input D:/sources/new-extracted/source.epru --output D:/reports/new.json --analysis netlist --enet D:/sources/design.enet --board EXACT-UUID --enet-profile observed-v2
```

文件夹 `source-project-cli` 同样接受显式 `--enet-profile`。默认 strict-v1；observed-v2 不自动回退。缺失 own props 在 v2 中为 `absent-in-source / null / null`，明确 null 仍错误，不能补成 `{}`、NC 或零。原导出 source_text/哈希不变。器件身份、pin/pad 关联仍使用同一保守规则，未减少身份佐证要求；完整 v2 图保留缺失属性状态。

## 已有实现复用

远端 docs/core-architecture 于本轮核对为 `13962174e90b57edd4b0177c048893e0ef726ac7`；与当前分支共同祖先为 `7a51f0712c31a043102f97f7d86bc14ad4ec92b0`。v2 TS、profile/schema、测试及 Python 验证/比较来自该精确提交；原引入提交 ab1586d。本轮修改 CLI 为共享限量稳定读取，扩展当前 source 对账显式配置及原有归档验证入口。没有全量合并另一分支，其余设计生成能力需兼容审计。

## 真实开发对照

来源为 swingstate/openbattery-hub commit 318d573ba75edd138b06d12b327720457bddc678。源码 EPRO2 531586 字节，SHA256 d3dc836fdb585a963efe07d1c1a6900b576c991f1b80ee1d70c4eb7685c7771e；原 EPRU SHA256 61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab。5 个 ZIP 项，EPRU 263 文档、1 board、3 binding。仓库声称源与导出相对应，不证明宿主修订同步。

| 对账输入 | 身份候选 | 冲突组 | 身份缺证 | 源独有 | pin 候选 | pad 候选 | pad net 相等/冲突 |
|---|---:|---:|---:|---:|---:|---:|---:|
| SCH 导出 strict-v1 |58|3|0|10|236|229|210 / 19|
| PCB 导出 observed-v2 |10|3|54|4|0|25|25 / 0|

两侧均有 64 个未提供 UID 的源实例，尚未分类；未隐藏或默认排除。PCB 导出 67 器件/269 引脚，269 props 均来源缺失，68 网/11 个空网声明；空网不是已确认 NC。PCB 部分组缺少 SCH Symbol 佐证，所以整组阻止关联，即使 PCB 局部声明相同；表中 25/0 不覆盖整板。3 组冲突包含 PCB 位号差异。保留 19 个 SCH/PAD_NET 冲突，不做网名别名修正。

完整原件、图像和报告仅位于 D 盘私有 .runtime；本包未导入权威知识库，下一步必须经既有 CLI 建立原包→提取→对账的不可变派生链、重建索引并 doctor，禁止手写 records。新增 Python v2 测试验证隔离仓库归档恢复及搜索排除，不表示上述真实原包已正式入库。

## 研究与退出条件

DocEDA、Hardware Descriptions 提供结构/来源分离与比较方向；此包是确定性适配工程，无论文模型复现、语义理解准确率或独立盲测。MuaLLM 的原图回链、BEIR 独立标签及 Lost in the Middle 位置实验均需另验。

该链面向后续真实模块提取，尚不能自动模仿设计。缺器件 pin-map、swap/覆盖、实体导线拓扑、铜连通、模块适用域与边界；未执行宿主生成、保存重开、ERC/DRC、四层案例仿真或制造验收。协议及测试通过不等于工程通过。


## 后续归档检查点（EPRU-ARCHIVE）

2026-12-12 已通过主库既有 CLI 归档原包→源→inventory→两份对账；另存实现ZIP及成员清单，共7条pipeline-run。全库从610增至617记录，备份1071文件，隔离恢复后原包重提取与两份TS报告重算相等。两库doctor通过、新记录不进入5158个资料检索单元。本段更新上文“尚未入库”的历史状态，具体范围见[归档反馈](../progress/2026-12-12-EPRU-ARCHIVE.md)。

原包记录 a5006e29c4abe54d88e1049beda8eb2fc9c2178d1a9b3673758c1de8c785696c；源记录 47e6ef306fd3feff6f96ff4b3003af3bfe028e767aecc16ad666e01fd960fd48；inventory记录 ba8fee5150f039d21470d104d3f373d4590b2813abc809da4dfce181cca1dd4b。SCH报告 120d8d50a5daa6eef87335aba3748e01e5716626b6526c1a3db62f974c320568；PCB报告 49deee3100f6713b2f7ffc9d728c07ae4120f65e9b6436b6ce67b2733e14ec7a。完整私有回执在 `.runtime/same-project-analysis-20261212/intake/receipt.json`。状态仍unverified，来源链和可重算不建立工程批准。

主库历史1.0.0与开发1.8.0实现不同；用主库原CLI重建主库/恢复库索引，未以开发实现覆盖缓存。实现归档冻结代码/build，不冻结全部系统环境；跨版本迁移与异机复现须另验。


## 专业版 4.1.128 整工程导出检查点

在加载项目环境后，从全新 D 盘输出路径启动 `node adapters/jlceda/build/owned-project-export-launch.js SOURCE.eprj3 REQUEST.json RUNTIME_ROOT FRESH_OUTPUT_ROOT`。请求采用 `owned-project-export-request` 合同，以当前实现的校验为准。入口接受完整 EPRJ3 工程的 manifest 路径；监督器读取兄弟目录并在隔离副本上调用官方宿主导出。退出码 2 表示捕获待验，1 表示未完成；不可用退出码 2 宣称工程验证通过。清理证据和源摘要检查通过后，以独占创建交付 `project-archive.epro2`；监督器记录相对路径、实际字节数和 SHA-256。下一步使用 `scripts/epro2_source.py` 检查归档，随后通过 `source-endpoints-cli` 读取未修改的 EPRU。

真实带线样本归档 35,925 字节，严格解包 3 项。用同一隔离宿主会话返回的 ENET 与 EPRU 对账：2 个器件身份候选、4 个引脚编号候选、2 条导出内部网、0 条导出边界网；源导线网名逐脚 4 条相等、0 条不同。两个器件的 DEVICE 均显式引用各自的 SYMBOL 和 FOOTPRINT，6 个文档均在归档中解析到。历史重开 ENET 得到相同选中子图计数。宿主是两次稳定采样，未提供原子快照；结果不证明全部工程语义、同次保存持久性、目标库可写、目标工程重建或 DRC。

`owned-project-export-request` 可显式添加布尔字段 `archiveOnly: true`，采样工程树与活动原理图页、核对导出前后的项目和标签身份，回执标记 `archive-context-only` 与 `netlist_scope: not-run`。该模式适用于还未绑定可用器件库的原理图候选，只获取 EPRO2，不产生逐脚 ENET 或 DRC 证据。省略该字段保留原双采样网表门禁；其它值无效。两种模式都要求原始工程及隔离副本的文件字节保持不变，宿主重写清单也会被拒绝。
