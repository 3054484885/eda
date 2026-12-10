# 普通器件字段的离线规则预测

2026-12-10，EDA-R87，进行中。现有 `native-library-binding-cli` 可以显式附加四项普通字段预测：Manufacturer Part、Manufacturer、Supplier Part、Supplier。原观测结果和原文保持不变；输出附带 instance/device/symbol 各层原值、空值状态和字节定位。

```powershell
. .\scripts\project-env.ps1
npm run build --prefix adapters/jlceda
node adapters/jlceda/build/native-library-binding-cli.js --input D:/source.epru --page-uuid PAGE --component-id COMPONENT --scalar-context flat-base-local-library-assumption-v1
```

输入及临时目录沿用既有 CLI 的 D 盘限制、4 MiB 和严格 UTF8。默认不输出预测；未知上下文选项拒绝。该选项表达调用者的假设，不能证明实际工程符合假设。运行时须是基本装配视图、没有层级实例覆盖，而且设备和符号缓存等于同源库声明；当前未取得这些运行时证据，输出始终 `context_verification=not-established`。

## 规则与依据

目标安装应用版本 4.1.117.3627a1cf，所查原理图模块 4.1.103.80023223。两者不同，不能混写。私有原件的哈希、函数定位及有限差分摘要见本轮证据 JSON，不分发厂商实现。

静态加载路径把普通原生 ATTR 的 value 写入 blockValue；名称回退帮助函数只针对 Device/Footprint。四个白名单字段不进入该分支。在上述上下文前提下，普通字段依次取实例非 null 值、DEVICE 非 null 声明、SYMBOL PART 默认。空串是显式值，会遮蔽下一层；null 继续回退。缺失属性和 null 分别保留。原生 ATTR 存在但缺 value，或任一层出现非字符串类型，当前保守报告 incomplete，不模仿宿主的强制字符串化。

所有层均无声明时，宿主 getter 的显示返回可为空串；本入口保持 unknown/incomplete，避免把没有数据当成功抽取。源 DEVICE 不存在时也扣留，不假定宿主缓存已加载。所选符号类型、PART 与 DEVICE/SYMBOL 身份必须符合原观测要求。

Name 及公式展开、Designator、Device/Symbol/Footprint、BOM/PCB资格、变体与层级实例、缓存获取、物理引脚对应均未实现。整个库报告的 `inheritance=not-resolved` 与 `design_use=not-authorized` 保持不变。本结果目前只进入已有库观测消费者，尚未进入生成授权或独立 Python 归档合同，不能据此输出工程用 BOM。

## 实际验证与局限

合成反例覆盖 null/空串/缺失、精确字符串、结构及数字值、丢失设备、符号冲突/非电气种类、错误 PART、CLI 显式上下文和定位。安装版三个隔离 getter 在受控 flat/base/cache 桩中作 125 组合差分；这没有执行完整 loader、UI、缓存和持久化流程。首次差分脚本构造对象缺逗号失败，修正私有脚本后通过，生产实现未因此变动。

真实研发输入仍为 OpenBattery 的显式 U10，源 SHA256 `61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab`。四项实例属性为 null，按假设预测来自 DEVICE：AMS1117-3.3、UMW(友台半导体)、C347222、LCSC。8份层来源定位逐字回查，源哈希不变。这不是用户正式四层案例、自动选型或完整模块验收。

本轮为嘉立创专业版接入工程，具体优先级来自固定安装版，不是论文算法；DocEDA/Hardware Descriptions 仅启发来源与结构分层。无检索、模型准确率或工业认证主张。独立代理未能取得任务正文，未执行审查；有根代理自审。完整格式冲突、普通全 D 宿主保存重开和 M0–M6仍开放。
