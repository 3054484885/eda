# 模块封装与编号声明候选 v1

`observeModulePackages`复用既有DEVICE观察和源器件对应解析，限定绑定页面上的非空、唯一实例选择。模块输出新增`package_candidates`。不解释原生pin-map，不选择首个符号PART，不修改源工程。

显式实例Footprint优先作为被观察的引用；只有实例声明完全缺失且DEVICE有唯一显式Footprint时，形成`device-library-candidate`假设。实例null、空值、歧义不使用库值填补。`basis`与`reference`是候选依据，`inheritance=not-applied`。

Symbol或Footprint声明冲突、已报告但未解释的pinMap/pinSwap控制、未解析符号PART均阻止package-candidate状态。仍保留原始库比较、控制值与脚/焊盘清单用于复核。缺文档与错误类型单独表达。

仅枚举源解析确认的所选PART引脚，其他PART和孤立脚单列。候选FOOTPRINT所有活动PAD均保留。精确字符串编号分组，重复号码先判ambiguous-number，然后才判pin-only/pad-only/equal-number-declarations；未知编号另列。所有编号关系始终`mapping=not-verified`。

`package-candidate`仅表示候选封装引用可解析及上述冲突未出现，不意味着编号完整、一对一、封装适用或工程可制造。消费者必须检查编号候选、未知脚/焊盘和原始来源，不能只看summary。

## 开发对照

固定openbattery-hub源U5/e770得到device-library-candidate，8脚、8焊盘，8组编号声明相等。Symbol声明相等，实例Footprint与DEVICE比较仍unknown。16个PIN/PAD图元的源行、原始shell/payload和文件SHA256实际核对一致。私有报告`module-package-v1.json` SHA256 `80de1782034fab747081f924b0cab473f625ef7109419c8ab1193271449f14fd`；最终选择参数守卫不改变该真实结果。

同页125实例：57个封装候选、64个封装引用未解析、4个声明冲突。全页编号比较245条相等，包括仅供复核的冲突实例清单，不是245条已验证映射，也不构成功能识别准确率。

测试覆盖重复焊盘、未知编号、实例null不继承、库冲突、pinMap阻止候选及空/重复/未知选择。未验证宿主实际采用结果、pin-swap语义、数据手册封装适用性、导入保存重开、PCB迁移、ERC/DRC或四层电源闭环。真实报告未入不可变库。

本包是来源声明与候选比较的工程实现；DocEDA/Hardware Descriptions只启发结构与语义分离，不证明相同编号即物理映射。其他检索论文的模型/独立评测不由本包证明。
