# 专业版公开工程读取与登录边界

2026-12-09，EDA-R62，进行中。目标是取得真实工程源码，当前仅完成工程信息和文档清单读取，原生文档受登录要求阻挡。未调用云端另存、克隆、更新或其他写操作。

## 实际观测

依据公开编辑器加载的管理扩展静态代码，按其请求参数读取同一个公开项目。只下载并检查选定脚本文本，没有执行第三方脚本，没有访问用户凭据。以下都是官方服务的GET请求。

| 请求 | 结果 | 能证明什么 |
| --- | --- | --- |
| `/api/v4/projects/401aa32ddfe64a9080826e7a7fc48397` | HTTP 200，success=true，code=0 | 项目元信息可匿名读取，public=true，origin=pro |
| `/api/projects/401aa32ddfe64a9080826e7a7fc48397/ticket?g_ticket=-1` | HTTP 200，success=true，code=0 | 返回该项目文档及库对象票据清单 |
| `/api/v2/documents/17576c56b27e4a908e847562fb223fba`，path请求头为上述项目UUID | **HTTP 200，success=false，code=401**，提示尚未登录 | 本次匿名原生PCB请求失败；HTTP成功不能当工程读取成功 |

域名均为 `https://pro.lceda.cn`。返回登录要求后未尝试替换身份、抓取令牌、伪造凭据、枚举其他用户或变换路由绕过限制。需在正常官方登录环境中继续，或由用户将完整原生工程导出至D盘。

票据清单包含2个schematics容器、4张schs页面、2张pcbs、1个panel、522个symbols、241个footprints、433个devices、32个blobs；coppers/textpath/attrs当前清单为空。数量仅为响应键数，不能证明所有对象仍可读取、所有依赖齐备或没有铜。project g_ticket=4251，ticket=144；原生源码未取得，不能封装成可编辑工程或声称snapshot-project完成。

项目元信息返回branch_uuid=null和editorVersion=2.2.40.8。公开网页当前加载editor.js版本4.1.128.eafc08c8，管理扩展4.1.85.b8b1afef；本机此前记录安装版4.1.117.3627a1cf。三者是不同观测，不可据网页版本宣称本机已升级，也不可为该历史项目补造branch_uuid。

## 案例适用性的新证据

原作者正文开头明确说明V6.2停止更新维护，并不建议复刻，仅建议学习参考。因此此项目可以提供版本冲突、接口和模块理解的开发素材，但现有证据不足以把它选作首个可制造、性能验收或稳定性基准。仍等待用户确定首案例；本轮没有替用户作决定。

响应permissions列出project.read、project.file.export等权限名称，**不能覆盖实际文档读取的登录失败**，也不能单凭这些字符串认定已获导出成功或全部资产访问能力。

## 对实现的具体约束

后续社区接入应分别验证传输状态、应用success/code、目标project/document UUID、内容完整性及版本一致性。鉴权失败保留失败响应，不生成空PCB、不推进模块提取、不把元数据或BOM拼装成原生工程。票据清单是获取完整性核对的输入，不是完整性本身；取得所有依赖后仍需前后版本核对与宿主保存重开。

官方SDK另有 `sys_FileManager.getProjectFileByProjectUuid(projectUuid, fileName?)`，文档标记beta且返回`Promise<File | undefined>`。它是后续已登录官方宿主的导出候选，方法存在与resolve不代表导出成功；当前未调用、未实现或验收该新入口。引用官方文档：`https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filemanager.getprojectfilebyprojectuuid.html`。

原响应、扩展归档及选定静态脚本仅保存在D盘私有`.runtime/r62/`；公开摘要不分发原始BOM、完整厂商源码或第三方许可资料。本轮不改变生产代码、存储或检索行为，不重跑行为回归，不报告模型准确率。研究关联为DocEDA的表达分层、Hardware Descriptions的精确来源与版本纪律启发；登录和错误处理是工程决定，不是论文结果。
