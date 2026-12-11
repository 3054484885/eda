# EPRO2/EPRU 来源读取与显式 ENET 配置

日期：2026-12-12。状态：source-only / observed-candidates；M2/M4 进行中。

## 输入链与原件

`epro2_source.py` 对有限 ZIP 配置执行 CRC、路径、成员预算和哈希检查，只输出原字节 `source.epru` 与 `inventory.json`。原始 ZIP 保留图像；本入口没有完整工程恢复、格式转换或宿主写入。必须在无 profile PowerShell 同进程加载 `scripts/project-env.ps1`，所有输入输出及缓存位于 D 盘。

最多 32 MiB 压缩包、512 项、单项 16 MiB、展开总量 128 MiB；只允许 stored/deflated。拒绝路径逃逸、Windows 别名、重复/大小写冲突、文件父目录碰撞、加密和特殊文件。元数据小数先按原数字词法检查，拒绝超安全整数、非有限、下溢为零及十进制往返丢失；普通 0.1 可接受，原词法仍留在原 ZIP。输出目录必须全新；I/O 失败可能留下 source 而没有 inventory，不能视为成功或原子事务。路径检查不构成对恶意并发替换的沙箱证明。

EPRU 保留单文件哈希和原行号；不伪造 EPRJ3 manifest。BOARD→SCH→SCH_PAGE 和 PCB 由明确 META 引用绑定。共享库只保留一份 observation，各 binding 按精确 uuid 展开。firstTicket 是非负安全整数的 opaque 数据，不参与版本选择或重放；重复 atom/document、控制状态和历史仍拒绝。CONFIG/BLOB/FONT/库数据保留不等于完整语义验证。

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
