# 应用持有的嘉立创连接进程 v1

本包推进S11运行控制与S06嘉立创宿主接入，使用已安装easyeda-agent v1.18.0的`daemon serve-owned`。这是工程生命周期实现，不是论文复现，也不关闭M4绘图验收。

`startOwnedSession`要求显式D盘二进制及SHA256、新状态目录、固定loopback端口。加载项目环境后检查TEMP/TMP/TMPDIR的实际路径，校验二进制身份；新目录原子创建，已有目录拒绝。子进程不经shell，stdin归应用持有，日志落新目录；审计和工作流环境变量落D盘，不改全局HOME/CODEX_HOME。

启动只接受当前子PID、随机ownerId、stdin生命周期及非空instanceId匹配的健康响应。已有端口不会被接管，外来服务不被终止。健康读取有500毫秒与1MiB限制；启动/关闭预算显式且上限30秒。`readHealth`重新核对当前子进程身份，停止后拒绝。启动返回的health/hostState是该时点观察，不是永久在线或宿主就绪承诺；windows成员仍为未验证数据，不按非空数组授权工程写入。

`stop`幂等，先关闭自己的stdin，等待EOF退出；预算后只结束该子进程，报告forced与exit-unconfirmed，不将强制终止算正常关闭。日志句柄随后释放。启动失败同样清理子进程，并把关闭状态写入错误。保留失败目录，便于诊断，不自动删除运行证据。调用方须在finally中stop；父进程异常退出由管道EOF约束服务生命周期，尚未对本封装做父崩溃实验。

## 当前工具边界

固定二进制SHA256为`c46fc5475a307eacdeb5d48bc64bf3d489fe1f08b4c7aa1fee3be0967c762492`。源路径审阅见[模块端口包](source-module-ports-v1.md)。服务自身默认artifact相对cwd，CLI请求产物跟调用方cwd，因此后续命令也必须使用D盘目录和项目环境。本包装器不是OS文件系统沙箱，不约束任意连接器请求的输出路径，也不证明浏览器或桌面宿主缓存已隔离。

仅连接loopback，无工程操作。普通`daemon start`的共享PID/Skill同步路径不被调用。当前桌面宿主的已观察用户数据与Crashpad仍在C盘，未作项目写入；浏览器清单未见EDA编辑器。需要D盘隔离的实际V4宿主、连接器启用及目标工程身份，不能因daemon运行成功而省略。

## 验证

实际本地二进制测试覆盖：自身PID/ownerId、新鲜health、空windows不升级为宿主成功、EOF退出0且未强杀、重复stop、停止后拒绝读取、外来健康服务保持在线、错误哈希/C路径/已有状态目录拒绝。该两项原生测试在非Windows或无指定二进制时显式跳过；跳过不代表运行通过。

完整Node161项通过、0失败0跳过，16228.5162毫秒，私有日志`.runtime/owned-session-final-node-tests.txt`。最终实现另在60832真实运行，健康windows=[]，EOF退出0、forced=false，进程已退出。私有回执`.runtime/owned-session-final-cf9537e1-9b5d-4984-a3e4-9b591fb634ea/receipt.json`。未执行宿主写入、保存重开、网络/封装/几何验收。独立AI路径复审任务正文不可达，未获有效审查结论；集成者读源码及测试不标为独立审查。

Python全量548项运行、547通过、1跳过、0失败，274.105秒，私有日志`.runtime/owned-session-python-tests.txt`。测试临时目录已由各自finally清理，最终运行回执/日志保留；D盘可用约19.35GB。当前无本包残留easyeda进程。

下一步以本服务作为应用依赖，连接实际宿主，限定目标工程/文档，取得新鲜库身份、引脚bbox与导出；再执行typed生成及saved:true→reload→readback。数据手册模型、自动模块识别、PCB布局布线及四层电源闭环继续按原计划研发。
