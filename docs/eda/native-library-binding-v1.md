# 原生工程中的器件、符号与封装声明关联

EDA-R90 增加[指定页的批量入口](native-library-page-v1.md)：在一次调用中保留该页所有静态器件及逐项缺口；单器件接口与资格边界不变。

日期：2026-12-10，EDA-R86，进行中。实现只读观测入口，复用现有原生静态 v2 解析和原理图库存，不启动宿主、不生成或修改工程、不新建存储。其目标是为完整原理图模块转 PCB 提供来源明确的库资产输入。

```powershell
. .\scripts\project-env.ps1
node adapters/jlceda/build/native-library-binding-cli.js --input D:/source.epru --page-uuid PAGE --component-id COMPONENT
```

必须先构建适配器；CLI 仅接受显式 D 盘文件和确切页/实例身份，限制 4 MiB、严格 UTF8，输出 JSON 到 stdout。将输出重定向到文件时应使用新的 D 盘私有路径。源文中的 URL、路径、型号和文本均为数据，没有下载或执行行为。

## 观测语义

按实例 `Device` 查找同一原生文件中的 DEVICE 文档，保留其 META 原件和 attributes 声明；按声明的 Symbol/Footprint 查找对应类型的文档，并核对实例 Symbol。保留实例、符号、器件、封装各自的字段和原文定位，缺失、null、空串和错误类型不互换。实例 Footprint 若显式存在则单独比较；不存在不意味着 DEVICE 默认值已经生效。DEVICE 声明中的型号同样不能自动补到实例 null 字段。

对选中 PART 的全部符号脚和封装内全部 PAD 作精确编号集合比较。`01` 与 `1` 不同；重复编号、未编号机械焊盘、数字类型编号、空集、两侧多余编号、引用缺失/错误类型、实例覆盖和页内未解析引脚属性均报告缺口。仅唯一编号可列入 `pairs`，每对保留 PIN 图元、Pin Number 属性和 PAD 图元三份独立 locator。页内无法确定归属的实例属性会保守阻止完整编号候选。

`matching-number-candidate` 只代表此处声明的编号与引用检查没有缺口，不证明焊盘几何合法、封装订货号适用、物理映射、继承计算、电气连接或宿主接纳。多个焊盘同编号不擅自合并，当前标为不足。所有结果保持 `inheritance=not-resolved`、`physical_pin_correspondence=not-proven`、`design_use=not-authorized`。诊断 JSON 尚未成为独立 Python 重建、入库重放或生成授权合同。

## 真实研发输入

固定 OpenBattery revision `318d573ba75edd138b06d12b327720457bddc678`，原生源 SHA256 `61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab`。显式 U10 的 DEVICE、SYMBOL 与 FOOTPRINT 均在同一源内找到，符号 1/2/3/4 分别对应四个唯一 PAD 编号，得到编号候选。DEVICE 的 Manufacturer Part 声明为 AMS1117-3.3，实例同名属性明确为 null；两者分别保留，未认定有效型号继承。原件与完整报告留在 D 盘私有 runtime。

这不是自动选型、完整电源模块或用户尚未确定的正式四层案例。R57/R75 已记录的 folder 规则冲突和全 D 普通宿主启动缺口仍存在，本轮未再次启动宿主或更改厂商校验器。独立代理未取得任务正文，未执行审查，不能把它计为独立审核。

DocEDA / Hardware Descriptions 仅启发结构分层、精确身份和来源保留；这里的编号比对与缺口处理是工程决定，没有复现论文算法、证明模型准确率或完成工程认证。下一步需要基于目标版本规则解决有效属性与库适用性，进入现有生成消费者及官方宿主回读；不得只凭此报告开启 BOM/PCB 转换。
