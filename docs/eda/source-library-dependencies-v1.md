# 模块的已知库依赖观察 v1

`observeLibraryDependencies(binding,rootIds)`从模块保留的直接库文档出发，解析所有活动DEVICE META中`attributes.Symbol`与`attributes.Footprint`，按源文件精确UUID与文档类型观察依赖。新增在模块的`library_dependencies`，原`library_documents`仍仅表示直接引用，不改变已有字段含义。

每条边保留原值、源文件哈希、文档UUID、行号、atom ID及`/attributes/...`位置。状态为observed-reference、missing-document、wrong-document-type、empty-reference或invalid-reference。META缺失、多份或属性非对象单独列issues；多份META仍逐条列出，不选择优先级。缺键保留missing-Symbol/Footprint，不填默认值。

完整源库文档保留在结果中，根集合去重、最多4096份文档和8192条依赖边，超限整体失败。非DEVICE库暂不解释其他引用。`closure=not-verified`、`inheritance=not-applied`、`pin_mapping=not-verified`始终保留。枚举到这两个已知字段不代表格式所有依赖、外部图片/3D资源或宿主导入依赖已闭合。

## 真实开发对照

固定openbattery-hub的U5/e770原本直接保留SYMBOL和DEVICE共2份文档。DEVICE META声明指向同一符号和一份FOOTPRINT，本包增加该间接封装，依赖结果含3份文档、2条边、0未解析边和0元数据问题。2条引用的原始行、字段值及源SHA256实际核对一致。源工程未修改，未知实例Footprint未继承DEVICE值。

私有报告`module-library-deps-v1.json`哈希`c2a996f8fe85cf0cf075b3d29e73d53edce1e6f88c7851a931a00812f132b45f`，完整原件和报告未公开、未入不可变基座。该案例不是用户选定的四层电源验收项目，也未验证该封装适用性。

测试包括间接封装保留、实例不继承、缺文档、错误类型、空/非法引用和重复META。没有获得宿主导入、物理脚/焊盘映射、保存重开、ERC/DRC或制造证据。

本包是工程来源依赖处理；DocEDA/Hardware Descriptions启发结构与语义分离，不为这两个属性的继承或映射规则背书。后续先核对设备/实例声明冲突及原生映射，再形成可编辑模块生成输入。

另遍历同源全部92份DEVICE文档，得到184条已知引用、204份可达库文档和51条空引用，0元数据问题。空引用不能直接判工程错误或推导有效实例映射；此范围为库文档，不是实例数。私有明细为`library-deps-all-devices.json`。
