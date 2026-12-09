# 功能需求到社区方案与专业版工程链接候选

2026-12-10，EDA-R76，S02 的实际入口实现。功能关键词可先发现社区方案，再读取明确详情与图纸身份，向既有专业版公开读取器提供形状兼容的候选请求。本轮没有完成主动选型、原生文档取得或模块复用；用户首个四层电源案例仍待选定。

2026-12-10，EDA-R77 修复既有 `community-read` 的异步请求身份漂移：读取前保留经过再次校验的私有请求快照，后续 URL、`path` 工程标头、身份检查和报告始终使用该快照。调用方在等待期间修改原参数不改变当前读取对象；访问器在初次校验后返回非法身份时，快照再校验会拒绝。固定路由、认证、32 位身份范围和未验证状态不扩张。实际复验仍在文档应用 `401` 停止，见 [R77反馈](../progress/2026-12-10-EDA-R77.md)。

## 实际调用链

```text
功能关键词（不要求先给芯片）
  → OSHWHub 单页项目搜索
  → 社区 UUID + 原始名称/路径/origin + 响应定位
  → 明确选取候选后读取项目详情及 proImages
  → 图纸身份 + 官方编辑器链接候选
  → 32 位文档 ID 可交现有 community-read，继续独立核对项目/票据/归属
  → 原生内容、工程完整性、模块和电气适用性仍需后续证据
```

搜索、详情和既有读取器是三个命令，当前没有自动相关性决策或完整规划编排。源码为 `adapters/jlceda/src/community-discovery.ts`、`community-project-links.ts` 及其 CLI；TS 编译成 JS 后运行。没有新建知识库或索引，没有引入设计/几何算法。

## 官方路由与观察依据

实际访问官网搜索页及详情页，仅静态读取它们引用的客户端资源，没有执行下载的厂商脚本。当前观察到的入口是：

| 操作 | 固定请求 | 依据 |
| --- | --- | --- |
| 搜索 | `POST https://oshwhub.com/api/search/data` | 搜索页模块 29918 的搜索函数与模块 2166 的 JSON POST/baseURL |
| 详情 | `GET https://oshwhub.com/api/project/<community_uuid>` | 详情页模块 24945 的只读函数 |
| 专业版图纸元数据 | `GET https://oshwhub.com/api/project/<community_uuid>/proImages` | 同模块及详情页图纸列表处理 |
| 编辑器身份 | `https://pro.lceda.cn/editor#id=<detail.uuid>,tab=*<document.uuid>` | `origin=pro` 时详情页的编辑器链接构造 |

这是日期绑定的客户端观察 profile `oshwhub-editor-links-20261210-v1`，不是厂商承诺稳定的 SDK。源码资源地址与 SHA-256 见本轮机器证据；全部原始响应和资源仅留 D 盘私有 runtime。没有调用计数、点赞、克隆、收藏、保存或其他写接口。

## 输入、状态与证据

搜索请求精确为 `{keywords,page,pageSize}`；关键词保留原文、最多 256 个 UTF-16 单元且 UTF-8 最多 1024 字节，页 1..100、每页 1..20。内部固定 `type=project`、`category=all`、`sort=""`，不补 MPN、不自动翻页。报告保留页/总量、社区身份命名空间、原名称/路径/origin/public、项目链接、页内/全局排名及 JSON 指针。名称与简介不是电气证据；层数、许可和额定参数保持未知。

详情请求精确为 `{community_uuid,path}`。两入口支持相同的安全 ASCII 两段路径；不支持的形状明确拒绝。详情必须精确匹配身份与路径，并明确 `public=true,publish=true,origin=pro` 才继续图纸读取。许可仅记录详情中的字面声明，不能推定涵盖全部附件或证明可复用性。标准版及未知 origin 返回 unresolved，不接专业版读取器。

图纸 profile 核对 boards/out_schematics/out_pcbs/panels 明确数组，板与 SCH/PCB、页与父原理图的精确引用，重复身份及缺失的被引用分支会拒绝。显式空列表不等于完整工程为空；报告始终 `complete_project_verified=false`。保留 16/32 位原始文档身份及原指针；16 位的 `reader_request=null`，不补零、不猜另一 UUID。32 位只表示既有读取器的身份形状兼容，不证明文档归属、原生内容或可编辑性；既有读取器仍须核对它自己的项目/票据/文档观察。

两入口均限制固定官方源/路由、无凭据、拒绝重定向、无重试，30 秒覆盖响应头与正文，完整正文最多 4 MiB。完整收到才保留原始 base64/长度/SHA-256；中断与超限不把前缀伪装成完整响应。UTF-8 必须有效，独立 JSON 语法及共享严格解析拒绝重复键/不安全数字，嵌套最多 64 层。搜索分别报告 HTTP/应用失败、认证、拒绝、限流、格式漂移、网络失败和当前页无结果；页内条数与声明总量不一致也拒绝，防止短页误当完整结果。目录在发请求前独占创建，失败不覆盖、不清理或自动重跑。

## 运行命令

先在 D 盘 Git 检出根目录打开无 profile PowerShell，已有锁定的 Node/TS 依赖须可用：

```powershell
. .\scripts\project-env.ps1
Push-Location adapters/jlceda
npm run build
Pop-Location

node adapters/jlceda/build/community-discovery-cli.js --keywords "降压电源" --page 1 --page-size 10 --output-dir 'D:/gptwork/eda-core/eda/.runtime/manual-search'
```

查看该新目录 `report.json`，明确选取候选的 `community_uuid` 和 `path`，再运行详情命令。以下身份来自本轮开发观察，不是已替用户选择的首个参赛案例：

```powershell
node adapters/jlceda/build/community-project-links-cli.js --community-uuid bddd92ab85fc43428a17f5359463a383 --path eda_ydaolrocl/200w-digital-buck-boost-power-su --output-dir 'D:/gptwork/eda-core/eda/.runtime/manual-links'
```

读取 `links` 中明确的、非 null 的 `reader_request` 后，可将两个值传给原有 `community-read-cli.js --project-uuid ... --document-uuid ... --output-dir D:/新目录`。候选排序由官网返回，本轮不证明最优方案；结果与权限可能变化。每个输出目录必须尚不存在。

## 本轮真实效果与退出边界

编译后 CLI 实际搜索“四层 电源”“降压电源”，各观察第一页 10 个候选，均为 8 pro/2 std。官网声明总量分别 99/274；这两个值不是已检查项目数，未翻后续页，也没有独立相关性标签。

对两个明确开发候选分别执行详情及图纸读取：观察到 5 个 16 位身份和 4 个 32 位身份。第二条链取明确 SCH 候选进入既有读取器，项目/票据可读并匹配，文档应用返回 401，诚实停在 authentication-required。没有取得原生设计内容，没有绕过登录，也没有用 BOM 或缩略图冒充 SCH/PCB 源。具体版本、测试、响应指纹、审查及问题修正见 [机器证据](../development/evidence/eda-r76-community-discovery.json) 与 [阶段反馈](../progress/2026-12-10-EDA-R76.md)。

工程审查发现并修正了异步输入对象可变导致映射身份漂移、短页被误报有效结果、两入口点路径范围不一致的问题，原反例及最终复验都保留私有记录。AI 审查不是人工工程验证。

本轮与论文的关系是来源/身份/原始观察分层，以及为后续检索评测保留输入与结果。没有复现 DocEDA 电路抽取、MuaLLM 混合检索/设计、BEIR 独立评测、Lost in the Middle 模型位置实验或 Hardware Descriptions 手册抽取；接口实现与语言边界属于工程决定。

下一步仍需合法取得完整原生工程、核实许可与同工程来源、导出实际 ENET并消费既有模块证据链；同时推进全 D 盘官方宿主接入。四层电源、主动选型、PCB/BOM/制造和保锁改版复验的原验收条件保持开放。
