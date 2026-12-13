# 官方器件库导出探测 v1

日期：2026-12-14。M4进行中；不是跨工程迁移验收。

入口 `node adapters/jlceda/build/owned-library-export-launch.js SOURCE.eprj3 REQUEST.json RUNTIME_ROOT FRESH_OUTPUT_ROOT` 复用D盘完整工程复制、固定引擎身份、进程退出确认和原工程清单核验。运行前同进程加载 `scripts/project-env.ps1`。请求不接受代码，kind为 `owned-device-library-export-request`、schema_version为1，包含page、libraryUuid、devices和maxBytes。每个devices项为精确uuid/libraryUuid/name；查询libraryUuid仅接受当前工程身份或官方project别名，器件原始库身份分别保留。最多128器件、2MiB文件；IPC总预算至多10秒，大请求可能提前失败，不承诺最大批次吞吐。

固定SDK调用先核对项目与器件，再调用 `sys_FileManager.getDeviceFileByDeviceUuid(..., 'elibz2')` 和 `extractLibInfo`，末尾重新读取器件。字节经长度、规范base64及请求身份检查后，只写固定文件名device-library.elibz2。文件名不作为写入路径。不导入库，不更改原理图或PCB。

即使取得文件，也只允许 `device-library-exported-unverified`，`archive_identity_verified=false`、`migration_ready=false`，CLI退出2。当前尚未证明归档内部器件、符号、封装依赖与请求一致；任何迁移消费者不得将该结果当成可用库。失败退出1，原始响应与有界错误字段保留，不自动重试。工具未证明电气正确或工程验收。

真实专业版4.1.128实验31/32/33采用目录SHA256查询库，34采用官方project别名，均在lib_Device.get处被拒绝，尚未到达导出调用。33/34的getProjectLibraryUuid实际返回project；包装后的Error消息仍为[object Object]，附SDK栈，没有更具体底层错误码。四次源工程均未变、进程已确认退出；不能归因为超时或宣称导出成功。私有证据位于.runtime/lceda-4128-library-export-{31,32,33,34}，不公开原件。

SDK还声明了 `importLibraryByProjectUuid`（同名覆盖）、`addFromLibraryFile` 和 `addCbbCircuitFromFile`。仅发现接口不能证明当前宿主可用。下一步需定位工程库读取/导出兼容性，核验归档完整依赖及冲突策略，再在独占目标副本导入、放置、保存关闭重开核对。不得用手工注入源码绕过。

本工作包是官方宿主接入工程，不是DocEDA/MuaLLM算法复现；它服务于结构化模块向可编辑EDA实体的迁移。论文准确率、真实电源模块和四层PCB验收未被本探测替代。
