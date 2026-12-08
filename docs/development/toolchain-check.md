# RD00本机语言工具链检查摘要

日期：2026-12-08。执行环境：Windows，项目D盘，无profile PowerShell先加载scripts/project-env.ps1。

| 项目 | 观察/命令 | 结果与边界 |
| --- | --- | --- |
| C++编译器 | D:/VS/BuildTools/VC/Tools/MSVC/14.51.36231/bin/Hostx64/x64/cl.exe | 帮助显示MSVC 19.51.36260 x64 |
| C++20最小程序 | vcvars64.bat后cl /nologo /std:c++20 /EHsc /W4 /WX，使用std::span与std::array，对1/2/3求和 | 编译、链接、执行退出0；stdout为C++20 compile/link/run probe passed; sum=6。仅编译链冒烟，非设计内核或性能证明 |
| Node | node --version | v24.18.0，仅运行时发现 |
| Python | python --version | 3.14.6 |
| CMake | cmake --version | 4.5.0-rc1，预发布安装观察，稳定构建版本待首内核任务锁定 |
| TypeScript | 未安装/运行tsc构建 | pending，不能宣称TS适配器已编译 |
| EDA原生桥接 | 先前本机只读准备记录doctor connected:false，session value:[] | 未在RD00重新启动宿主或写工程；新会话需重新探测 |

原始代码probe.cpp、命令probe.cmd、stdout及toolchain-result.json保留D:/eda agent/.runtime/language-decision-20261208/；日志不随本次公开提交。可复现最小源：include span/array/iostream；main构造const array<int,3>{1,2,3}与span，累计sum，sum!=6返回1，否则打印sum并返回0。真正C++内核在后续任务中提供可构建源码和业务反例。

RD00自动反馈校验的测试与检查另见 [阶段记录](../progress/2026-12-08-RD00.md)，不将其与本摘要工具链观察混算为工程验证。
