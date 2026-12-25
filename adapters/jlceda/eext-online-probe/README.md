# 在线原理图上下文探针

在无 profile PowerShell 中从仓库根加载 `scripts/project-env.ps1`，执行 `node adapters/jlceda/eext-online-probe/build.mjs`。产物固定为 `.runtime/eext-online-probe/eda-online-context-probe.eext`；ZIP 使用现有打包器，编译中间文件在结束后清除。

扩展为独立 UUID，只注册原理图菜单「AI 在线上下文 → 核对当前工程与图页」。用户在官方浏览器编辑器已有原理图打开时主动调用。探针只接受官方 `isClient()` 返回严格的 false，再从项目和当前文档接口取两组身份样本。回执仅包含受限标识和固定状态字段，显示在本地对话框中；没有网络、文件写入、后台轮询或工程改动。若浏览器同时暴露 `getProjectFile` 与 `saveFile`，回执只记录 `project_export: candidate`，不调用下载、不声称权限或字节落盘成功。API 失败、超时或身份变化均返回无上下文的 incomplete 回执，超时后不发后续采样。

`context-candidate` 只代表两次 API 样本匹配。无法排除中途切回；不认证站点、云项目修订、持久化、扩展权限或新会话。当前只有实际包加浏览器式 VM 的测试；官方在线编辑器安装、运行、证据导出与 CLI 归档尚待核验。桌面 M4.1 退出条件仍见原阶段规划。

API：[环境](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_environment.isclient.html) · [工程](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_project.getcurrentprojectinfo.html) · [文档](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_selectcontrol.getcurrentdocumentinfo.html) · [工程导出](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filemanager.getprojectfile.html) · [浏览器保存](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filesystem.savefile.html)
