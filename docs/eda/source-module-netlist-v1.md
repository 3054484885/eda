# 源模块与导出网表候选映射 v1

`bindSourceModuleNetlist`接收内存源工程、页UUID、几何内核结果、显式实例ID数组及原始ENET字节。先重建源模块，再复用`observeNetlistBinding`的板级身份守卫；不消费外部序列化的映射报告。

只有`identity-candidate`进入导出子图：精确Unique ID且源端Device/Symbol等支持属性一致，出现明确冲突或重复源身份均不映射。未映射实例仍出现在`selections`。所选源引脚仅在唯一编号候选且有导出引脚时建立候选引用；前导零、缺编号、重复编号不按名称回退。

`export_subgraph`保留所有映射器件的完整导出引脚、涉及非空网络的全部导出对端、完整外部器件导出信息以及明确空网名的引脚。`scope=mapped-selection-only`；部分映射不是完整模块。`internal-export`仅指本次导出中没有选择外成员，不是物理电气闭合或功能自足。

`pin_mappings.contacts`逐脚比较源WIRE的单条非空NET声明与导出网名；相等、不同、空导出、未知源名、无映射分别表达。不合并同名WIRE，不裁剪导线、不推断跨页作用域。来源同次保存、项目身份和导出覆盖仍未经认证。

CLI扩展：原source-endpoints入口的`--components`可配`--enet D:/exports/design.enet --enet-profile strict-v1|observed-v2`。ENET与profile必须成对出现并有选择，读取和最终重查源字节，输出不能覆盖ENET。旧接口不变。

## 实际开发证据

使用上一包固定openbattery-hub源及历史导出（152307字节，SHA256 `4bc39a18123159f16dfa1cf3c6ffbc26fd80db7d040e5944e3c3ce1d40071ad5`），显式选择U5/e770。8个脚均为编号候选，8个涉及网络均含导出外部成员，6条名称相等、2条源名未知、0条不同。独立脚本直接枚举原始导出，核对8个网络共102个引脚引用、内部/外部分区一致。该脚本是根代理开发对照，不是独立人审。

几何源观察仅4组看到外部脚，而导出8个网络均有外部成员。两者不能互相替代；原因可能涉及标签/作用域或版本差异，当前不作因果结论。报告私有`module-netlist-final-v1.json`哈希`39ccc912e8f9263176ba6ebd07b772f6413d47c85ca59f76812340a0da04f721`，未入不可变基座，未生成或修改原工程。

测试覆盖身份冲突、编号不同、空网名、外部对端、不同NET声明、显式兼容配置及CLI参数失败不写输出/不覆盖导出。没有宿主保存重开、PCB迁移、ERC/DRC、自动功能分割或四层电源闭环。

既有Python `enet_module.py`仍是strict-v1不可变入库入口。本包复用已有TS身份观察及规范化图，没有伪造兼容数据送入strict-v1；observed-v2入库与跨语言合同后续单独接入。DocEDA/Hardware Descriptions启发分离来源与语义，未复现识别模型；检索论文实验不由本包证明。
