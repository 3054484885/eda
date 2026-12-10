# 导线端点网络声明候选

EDA-R100，2026-12-10。沿用R99原始SCH/PCB身份对照。目标是为可支持的符号脚原点，建立“精确端点命中→WIRE→唯一NET属性→PCB声明”来源链；不认证完整电气网络。

C++20 endpoint内核接收版本1 JSON：unit固定sch-raw-0.01inch、axis固定up，pins数组每项包含id、origin:[x,y]、local:[x,y]；segments每项id、group、start:[x,y]、end:[x,y]。所有数值为整数且绝对值不大于10000000；pins/segments各最多4096，id为非空字符串且同数组内唯一。严格拒绝重复键、未知字段、非法UTF-8和超预算。计算origin+local，输出每脚所有精确线段端点命中和水平/竖直线段中部命中；中部不自动连入，线段交叉不自动合并，容差为零。零长度线段拒绝。此处是几何求值，网络规则仍由适配层结合原文解释。

TS使用原理图v3原始记录，选择PART(type2)组件。首版只接收显式x/y整数、rotation=0、isMirror=false，以及PIN/COMPONENT/LINE均yAxisDirection=up；其他情况逐脚标unsupported，不能隐式默认旋转/镜像/坐标系。PIN的x/y只作为候选接点，不用length或rotation外推端点；其语义仍需后续官方宿主对账。

LINE必须精确引用同页活WIRE；BUS或未知组、非法坐标、零长度等作为页级缺口。全部WIRE及其LINE/NET属性保留。组唯一非空字符串NET作为显式声明；缺失/null/空/多属性分别报告。一个脚必须恰好命中一个有名WIRE组端点，且没有其他中部命中、有效引脚覆盖、孤立属性或页级缺口，才能形成endpoint-net-declaration-candidate。同一组多个端点命中保留全部线段。多组即使同名也不消除连接歧义。

新增独立network对照报告消费R99身份/编号结果与端点观测。逐脚候选必须唯一、原身份/编号行无缺口且PCB声明唯一有效；才比较完整字符串网络名，报告equal-declaration/different-declaration/unresolved。equal不等于导通；全报告electrical_connectivity:not-verified、project_synchronization:unknown、host_verification:not-run、design_use:not-authorized。暂不处理旋转/镜像、浮点坐标、层次端口、总线、全局网合并、短接符、交叉结点或线段中部接入。

固定官方t-wire.json/t-sch-line.json提供lineGroup与NET属性归属依据，PIN坐标仅本轮候选解释。语言分工与受限范围是工程决定，不是论文结论；DocEDA/Hardware Descriptions启发来源追溯，没有论文拓扑算法复现或AI准确率实验。
