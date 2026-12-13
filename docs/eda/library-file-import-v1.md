# 官方单器件库文件导入

日期：2026-12-14。属于 M4，完整赛题和跨工程模块迁移继续进行。

公开内容读取实测见 [LIBRARY-CONTENT-READ](../progress/2026-12-14-EDA-LIBRARY-CONTENT-READ.md)。重映射后分别采集源/目标 UUID 的公开器件对象与符号、封装源码；错误、undefined、空字符串和不支持分别保留。49 实验目标符号和封装源码可读，目标器件对象报错；这些诊断不授权 UUID 替换或保存，不证明完整库内容等价。

后续空白目标实验见 [EMPTY-TARGET反馈](../progress/2026-12-14-EDA-EMPTY-TARGET.md)。库导入入口显式允许空白页，须画布和全工程网表为空且连续三次稳定；一般读取仍要求非空。47/48首次导入后宿主重分配器件/符号/封装UUID，候选映射保留而核验停止于保存前。源项目字节无该库身份，不证明宿主缓存全局无同库；不得将本实验称为缺库迁移通过。

`owned-library-file-placement-request` 经原有 `owned-assembly-launch` 入口执行。输入包含完整目标页身份、原理图/页名、ELIBZ2 文件名/base64/SHA256、精确器件/符号/封装 UUID、完整引脚相对坐标和模板属性。请求最多 1 MiB，库文件最多 512 KiB，最多 512 脚、256 属性；位置采用 5 raw 网格、rotation=0。仅支持单器件，无参数覆盖和连接。

Owner 检查规范编码、ZIP magic 和 SHA256 后嵌入固定命令的 JSON 数据；renderer 不依赖未保证存在的 WebCrypto。使用官方 `extractLibInfo` 核对单器件元数据后，调用 `sch_SourcePrimitiveComponent.addFromLibraryFile`。不修改厂商程序或重放 ELIBU 历史。

归档 `SymbolName` / `FootprintName` 是 `{name,uuid,source}` JSON 字符串，而 Source 以 Symbol/Footprint UUID 提供身份，画布提供 UUID 和名称，网表 FootprintName 是普通名称。这些投影分别核对，不改原始描述符；其他请求业务属性在 Source 和网表逐字匹配。完整引脚数量、名称、坐标与空网络逐项检查，未知不能当空。

保存必须布尔 true，关闭必须 true；重开后再次核验。当前页旧画布、全工程旧网表条目及原导线保持不变，只允许一个新器件；Owner 从实际回读重算比较，不接受状态标签代替证据。请求响应业务类型必须一致，重开前后核验结果规范比较一致。

任何错误保留观测；进入写入后失败为 mutation unknown，不自动重发或回滚。每次仅在完整独立工程副本执行，保留源工程字节清单及进程退出证据。

私有实验 40 因 WebCrypto 失败；41/42 因名称投影失败，42 补原始 Source 观测后定位。43/44 在真实专业版完成导入、保存关闭重开，原源不变；严格 DRC false，包括原有 ATTRMATCHCODE 和空脚 CHECKFLOATPIN。它们的目标已包含相同器件库，不能证明缺库工程依赖迁移。完整归档导出异常仍未关闭。

独立 AI 审查提出其他页网表、业务类型错配和 Owner 稳定性遗漏，均补反例和检查。AI 审查不是人工工程验证。3D 依赖、pin-pad、模块连接、PCB 与四层电源设计未验；fresh_process_verified / engineering_verified 均保持 false。阶段实测及测试记录见 [反馈](../progress/2026-12-14-EDA-LIBRARY-IMPORT.md)。
