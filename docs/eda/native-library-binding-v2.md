# 保留删除记录的原生库观测 v2

日期：2026-12-10，EDA-R111，进行中。真实历史 SHTC3 原理图中有空载荷删除记录，R86/R90 的库观测入口使用静态 v2 解析器而拒绝。新增显式入口消费已有静态 v3 与原理图库存 v3，保留原始删除记录，不修改旧入口的版本或拒绝行为。

## 使用与输出

从 D 盘开发工作树运行，先加载环境并构建 TypeScript：

```powershell
. ./scripts/project-env.ps1
npm --prefix adapters/jlceda run build
node adapters/jlceda/build/native-library-binding-v2-cli.js --input D:/path/source.esch2 --page-uuid PAGE --component-id COMPONENT
node adapters/jlceda/build/native-library-binding-v2-cli.js --input D:/path/source.esch2 --page-uuid PAGE --all-components true
```

路径和身份为占位符，须替换为实际副本及明确页/实例。CLI 检查 D 盘工作目录、临时目录、真实输入路径、4 MiB 文件预算和严格 UTF-8；JSON 输出到 stdout，错误退出非零。源码或其 URL 仅为数据。此入口没有标量预测参数，不推断实例继承。

输出沿用库声明/整页观测结构，但 `schema_version=2`，`archive_profile=jlceda-native-static-archive-v3`。单器件 `deleted_records` 包含选定页及所引用 DEVICE/SYMBOL/FOOTPRINT 文档中的删除记录；整页输出另列整份输入档案的全部删除记录，每项保留文档身份、原子、字节位置及原文。活跃 pads 只消费对象载荷，空载荷不会变成空编号焊盘。

所选关联文档含删除记录时，单器件编号资格增加 `deleted-library-records-require-review`。这是一项保守工程策略，不表示已重放协同历史。重复归一化身份、字面 null、删除 META/DOCHEAD 仍被底层拒绝；既不自动选最新 ticket，也不抹去删除记录后重写“干净”源码。没有删除的输入，其 component 和 number_comparison 与旧入口一致。

本轮新增入口尚未接入 `library_page_store.py` 的 v1 归档重放合同和 R109 `library_routed_pins.py`。旧消费者不会自动升级；新 CLI JSON 不能直接充当已获归档资格的库记录或 EDA 写入授权。跨语言归档接线仍是后续工作，不能把本次开发比较脚本当成正式流水线。

## 真实开发材料的结果

输入是已见的历史双层 SHTC3 开发工程，完整快照来源记录见 R94/R96；不是新抓取的社区项目，不是用户尚未确定的四层电源。原理图成员 205,088 字节，SHA-256 为 `c969826958418b65ff4593378241af1301af8dd26aedfea13cb07afc2be17cb0`。实际编译后 CLI 取得五个实例、五条删除记录，五个实例的编号资格均仍为 incomplete；选定 U1 的关联文档中没有删除记录。

U1 的 DEVICE 声明 MPN 为 SHTC3-TR-2.5KS，Supplier Footprint 为 DFN-4-EP(2x2)，与手册的策展元数据字面相同。Manufacturer 原文带中文名称附注，与元数据不逐字相等；本轮没有建立厂商别名认证。不得据此称厂商不同或身份已经认证。

同一 PDF 字节对应的历史主库结构 `5479fb20bcb1649b4321c4b0320072c3c4aeedd1d7148ab6a048ea5f3c7fa91a` 在当前显式表适配器中输出 unsupported、零个候选。随后明确选用 R29 已有的结构记录 `491973f1c52b24c13b7eed344b6ae29b7f228dc8cd8e917c82b82c5f386810da`，其独立库位于 `.runtime/eda-r29/real-native-v2/store`，提取四个字段。两份原始 PDF SHA-256 一致，结构记录不同，未覆盖主库历史记录。后者是先前已见开发解析结果，不能称新留出测试。

| 编号 | 手册表字面名称 | 符号字面名称 | 比较 |
| --- | --- | --- | --- |
| 1 | VDD | VCC | 不同，等价性未审定 |
| 2 | SCL | SCL | 逐字相同 |
| 3 | SDA | SDA | 逐字相同 |
| 4 | VSS | VSS | 逐字相同 |
| 5 | 未提取对应编号字段 | ep | 保留为库侧额外项 |

3 相同、1 字面不同不是 AI 准确率，也不是“电路三对一错”。当前适配器没有给手册中心焊盘推断编号；库里的 5/ep 不能仅凭名称变成已验证物理连接。U1 的五个符号编号与五个焊盘编号形成静态候选对，但实例 Footprint 为显式 null，仍有 `instance-footprint-not-matched`；默认值生效与物理适用性尚未证明。

真实整页重复计算相等；单器件结果与整页所含该实例相等；316 处 locator 出现均按原文件字节回查。以上为同实现回放与出处检查，不能当作独立语义核验。原文和完整报告仅保留 D 盘 `.runtime/r111`。

## 验证与下一消费者

六组 TS 测试覆盖删除 PAD/名称/实例、孤儿属性、重复身份、null/META 拒绝、旧版仍拒绝、非删除输入一致、前导零，以及未引用文档删除的范围。Python 测试入口纳入这些反例；全量结果见本轮反馈。首次 Python 包装测试被 Windows 默认 GBK 解码失败阻断，改为显式 UTF-8 后通过，未变更协议拒绝条件。

DocEDA 的结构分离、MuaLLM 的回源及 Hardware Descriptions 的公共字段/适配层分离提供工程启发。本轮接线不是论文算法复现；没有模型推理、独立盲标、BEIR 检索实验或 Lost in the Middle 位置实验。厂商名称、VDD/VCC、EP 编号和实例继承需要各自可追溯证据，不能用一种字面匹配代替。

下一消费者是显式 v2 的不可变归档重放及来源逐脚核对，随后再进入既有模块与设计消费者。普通嘉立创宿主的全 D 路径及保存重开仍缺证，ERC/DRC、仿真、制造与保锁改版未执行，M0–M6 和赛题整体保持开放。
