# 模块候选到嘉立创连接数据

2026-12-12，MODULE-CONNECTIVITY。推进M4原理图生成输入；整体阶段仍在进行。

`compileModuleConnectivity` 接收 `bindSourceModuleNetlist` 的进程内结果、显式目标器件绑定及目标 projectId/documentId，生成第三方 easyeda-agent v1.18.0 消费的1.4连接数据。它不是嘉立创原生工程文件，也不直接调用宿主。现有JSON证据仓库与原工程保持原有权威关系。

每个绑定包含 sourceComponentId、目标 id/ref、deviceUuid/libraryUuid、evidence，以及完整 pins 数组。每个 pin 包含 sourcePinId、number、name；空网络必须另给 disposition（unconnected或nc）和evidence。绑定文件封套严格为 `{schema_version:1,projectId,documentId,bindings}`。证据字符串只是调用者定位信息，不认证实际出处。当前只支持经典字母加数字位号和不改变号码/名称的逐脚映射，不支持自动换脚或目标库兼容性推断。

可通过既有 `source-endpoints-cli.js` 添加 `--target-bindings D:/inputs/targets.json` 使用。必须同时给源工程、页、C++内核、器件选择、ENET及其profile。CLI重新构造进程内模块结果；不信任外部序列化报告作为完整观测。绑定文件上限4MiB，路径/临时目录保持D盘，读取后复查内容，输出不覆盖已有文件，绑定格式或映射失败不创建报告。

输出 `module_connectivity.connectivity` 可供后续lib-layout输入使用；外部成员、源引脚、绑定、导出身份与绑定文件哈希保存在旁侧provenance。目标库UUID不能从源工程自动沿用。当前方向、功能、电气额定值、封装适用性与目标完整物理脚仍未验证。返回offline-candidate，保留历史导出新鲜度、目标库身份、实测几何及模块归属等障碍；调用者提供NC证据不等于人审。

本次真实Windows CLI离线实验用明确的合成目标库和几何，通过lib-layout和compose，得到2个器件位置、1个框、3段导线，并核对连接集合、目标库、项目和页身份。它只证明有限输入进入实际规划工具，未写宿主，不是可编辑工程验收。私有输入、输出及哈希回执保留 `.runtime/module-compose-test-aE7Laa/`。自动测试默认删除临时目录；显式EDA_KEEP_MODULE_COMPOSE=1可保留此合成实验材料。

DocEDA启发结构/拓扑与出处分离；本包是工程转换实现，不复现其识别算法。MuaLLM检索、BEIR独立标签与Lost in the Middle模型证据使用实验不由此验证。

下一退出证据仍为真实宿主库测量、目标模块写入、saved:true、重载与逐脚回读；之后推进PCB模块迁移、仿真和四层电源案例。不能把离线compose成功当作赛题闭环完成。
