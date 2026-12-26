# 在线原理图上下文探针

在无 profile PowerShell 中从仓库根加载 `scripts/project-env.ps1`，执行 `node adapters/jlceda/eext-online-probe/build.mjs`。产物固定为 `.runtime/eext-online-probe/eda-online-context-probe.eext`；ZIP 使用现有打包器，编译中间文件在结束后清除。

在[专业版在线编辑器](https://pro.lceda.cn/editor)按[官方扩展指南](https://prodocs.lceda.cn/cn/api/user-guide/using-extension.html)导入[候选包 0.2.0](../../../distributions/eda-online-context-probe.eext)，打开有权读取的测试工程原理图。在「AI 在线上下文」中按需选择命令。

1. 「核对当前工程与图页」只读取两组身份并分别报告读取工程、保存文件两个接口的可见性。兼容字段 project_export 仍表示两个接口同时可见。
2. 「读取工程摘要（仅内存）」调用一次 getProjectFile 请求 EPRO2，可能需要下载工程权限。仅对 1 字节至 16 MiB 的 Blob 计算 SHA-256。无需 saveFile，不下载、不转发工程、不修改设计。原理图、项目、标签或浏览器身份变化时丢弃结果。30 秒截止只限制等待，不能取消已发出的宿主请求。对话框中的 digest-candidate 仅表示返回字节的摘要，没有解析文件内容。

两个菜单共用并发保护。浏览器不支持 Blob 或 Web Crypto、权限拒绝、超时、空文件和超限均返回 incomplete。扩展只接受 isClient() 严格返回 false。请勿在公开反馈中粘贴私有工程标识或完整回执。

`context-candidate` 只代表两次 API 样本匹配。无法排除中途切回；不认证站点、云项目修订、持久化、扩展权限或新会话。当前只有实际包加浏览器式 VM 的测试；官方在线编辑器安装、运行、证据导出与 CLI 归档尚待核验。桌面 M4.1 退出条件仍见原阶段规划。

API：[环境](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_environment.isclient.html) · [工程](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_project.getcurrentprojectinfo.html) · [文档](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_selectcontrol.getcurrentdocumentinfo.html) · [工程导出](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filemanager.getprojectfile.html) · [浏览器保存](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filesystem.savefile.html)
