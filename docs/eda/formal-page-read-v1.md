# 正式独立宿主的原理图读取集成

日期：2026-12-14。M4进行中，本包为平台接入工程。

owned-host-probe增加page-readonly模式，要求显式D盘独立根、input下完整.eprj3目录工程和工程/页UUID。Electron路径与离线协议必须同步配置在首次await之前；随后校验工程依赖并打开专业版。窗口标题只作为加载提示，业务身份仍由固定typed API核验。

读取固定序列见owned-page-read.cts。初始树最多10次、间隔200ms等待目标页出现，openDocument仅一次。器件库存和完整工程网表连续采样两次并比较，页身份贯穿检查。两次相等不表示原子快照或排他锁；全工程网表的其他页变化也会保守拒绝。

成功路径在宿主dispose后比较完整工程目录前后文件集合、长度和SHA256；不只比较manifest。失败路径保留journal和实际错误回包，但并非每次失败都有后置文件清单。IPC按sender/session/invocation核对，固定执行体不接受外部源码；外层包校验不替代电气审核。

真实运行formal-page-05（PID15852）以及严格UUID修正后的formal-page-06（PID12192）均读取4器件11脚、2次采样一致、工程6文件字节不变、dispose inactive、外部观察退出0。私有原始证据在.runtime/lceda-4128-formal-page-05和06；不公开完整工程、缓存或原始日志。

失败01为首次await先于路径设置；02为直接页面上下文不能访问命令上下文eda；03/04为标题先于工程树就绪。分别通过同步路径设置、固定命令空间调用和有界树等待解决；历史失败保留。最终身份缺失修正后formal-page-07（PID33308）同样通过。最新Node回归269通过，含同数量库存内容漂移、初始树未就绪、失败frame保留及UUID类型/末尾换行反例。

本包没有创建/修改设计、保存重开、DRC、AI识别或四层电源验收。doctor仍endpoint unknown/resultChannel null，控制台仍有Missing path；OFFLINE模式是宿主模式，不证明断网运行，页面加载仍见网络模块URL。下一步核对真实typed创建与保存/关闭接口，在独立副本完成器件与连接写入、保存、重开和新鲜逐脚网表核对。
