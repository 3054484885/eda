# 独立宿主协议权限与真实工程打开观察

日期：2026-12-13。M4进行中。

厂商4.1.128原样app.js的独立入口在ready前注册app（supportFetchAPI/stream/corsEnabled/secure）与ftp（supportFetchAPI/stream）；嵌入入口跳过该注册。原始内容保留在D盘，不随Git公开。

完整SHTC3历史夹具复制到私有.runtime/owned-project-input-01；用于平台接入，不是四层电源案例。仅操作副本。startURL(path)生成prjPath参数。

## 失败对照

PID19992和49284缺少协议权限时，编辑器console提示app://api/client/listFilesSync协议不支持、Failed to fetch和Get an illegal project，currentProjectInfo没有返回，ready为null。外层回执window-probe-returned及进程退出0只是脚本/生命周期状态，不能判工程打开成功；旧实验没有业务断言，这个缺陷不能隐瞒。

## 补齐后实际观察

私有实验在Electron ready前使用与厂商独立入口相同的协议权限。PID50952（.runtime/lceda-4128-project-scheme-01）返回目标工程friendlyName=SHTC3 Gold Circuit Fixture 20261207、Project类型、工程UUID ecd0cbc6d37fb70b71f1a35d7720c7e9a111c9f6590ec312879d50718a1a9fb8，ready=ready；树含SHTC3Board、Schematic1/P1（cfe16a9cd49de5ae）、PCB1和Panel1。窗口标题显示对应工程名；dispose后inactive，退出0。

观测基于一次固定只读请求，尚未形成两次稳定树采样的正式工程接入合同，不等同文档ready、器件/引脚/网络读取或写入验证。console仍有Missing path，未声称无错误运行。副本可能由宿主更新元数据；未完成源副本前后字节一致性验收。

将协议注册提炼到owned-host-probe.cts的configureOfflineSchemes：ready后拒绝，精确匹配观察到的权限。修订后的仓库构建PID51952（.runtime/lceda-4128-schemes-built-01）完成开始页/握手和清理，退出0。工程打开实验仍为私有入口，正式探针尚只支持开始页；不能把两者混成仓库工程打开能力。

## 下一验收

正式实现完整工程副本入口、前后来源清单、固定只读工程身份和稳定树采样，再通过官方typed openDocument/waitForDocumentReady接口打开页，获取真实器件及网表。之后单器件单连接、显式保存、关闭重开和fresh readback。原生CLI endpoint unknown、四层PCB、DRC/ERC、仿真及制造闭环继续未验。
