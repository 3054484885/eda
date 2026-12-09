# 原生库资产只读采集器 v1

EDA-R40 将[R39实施要求](library-capture-design-v1.md)中的固定读取流程实现为 TypeScript，编译后使用宿主兼容 JavaScript。没有新增权威存储；诊断 JSON 后续须经既有基座入口归档。原始对象、规范化投影、手册对照和工程授权是不同层次。

## 调用

使用无 profile PowerShell，在仓库根目录执行。输出父目录须已存在，输出文件必须不存在。示例标识必须换成已确认的真实标识，不能把示例当真实工程。

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
node adapters/jlceda/build/library-cli.js --cli 'D:/Program Files/lceda-pro/lceda-pro.exe' --output 'D:/exchange/new-library-capture.json' --session SESSION --project-uuid PROJECT --device-uuid DEVICE --library-uuid LIBRARY --cli-version 4.1.117.3627a1cf
```

`--timeout-ms` 为100至30000整数，默认15000，沿用现有命令独立预算。无自动启动、打开工程、修改配置、写入、保存或重试。输入/输出与真实链接目标沿用D盘检查，独占新建输出。磁盘写故障可能留下不完整文件，不能以文件存在判断成功。

## 报告

报告包含请求、完整工程树预检、五项安装内方法文档、固定模板哈希、CLI前后指纹、原始invoke捕获文本及解析值、采集trace、summary和error。捕获的是JSON可表示值及UTF-8解码文本；不承诺原始进程字节、API对象原型或不可序列化属性保真，也不认证宿主身份。

trace逐次保存operation、args、state、value和error。undefined与异常分别记录；不足或错误停止依赖调用，已经取得的行保留。Device必须具有明确符号和封装关联，分别使用各自库UUID；旧字段与新关联冲突拒绝。当前仅普通组件符号type=2，暂不支持无封装器件、其它符号种类或超过128个部件的器件。多部件显式逐项读取，单部件按空subPartNames声明调用。

Device、Symbol、Footprint及几何UUID分别检查，前后Device完整值与工程信息/就绪状态核对。校验器用固定模板在捕获值上完整重放，并检查工程树、引脚/焊盘身份与基本坐标类型。几何空数组及空/重复编号列为shortages，不能解释为引脚完整。符号10 mil与封装mil明确分开；不自动换算或生成连线。

`state=observed`只表示此采集合同取得了可重放响应；不等于厂商订货号正确、引脚信息完整或物理pin-pad正确。前后取样不是原子快照，不防止中间变化后恢复；未逐项重复采样所有符号/封装几何，不证明资产修订在整段采集期间不变。现有R36编号合同尚不能直接消费跨库、多部件捕获，不能手工截断报告套入旧合同后宣称来源绑定成功。

## 验证边界

模拟宿主验证跨库、多部件、undefined/异常、身份变化、旧关联冲突、错误UUID、非有限数、trace篡改及超时不重试。成功路径仍仅模拟。本机官方CLI断连实验使用明确的不可用测试标识，返回incomplete且invocation=null，没有真实库资产。未执行保存重载、DRC、仿真或四层电源工程验收。AI审查任务传递失败，没有独立审查结论。
