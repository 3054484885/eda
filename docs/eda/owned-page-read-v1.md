# 专业版现有原理图页与网表只读接口

日期：2026-12-13。M4继续进行。

owned-page-read.cts实现固定typed API序列：核对工程与页面成员关系、getReadyState、单次openDocument、waitForDocumentReady，然后在器件读取与网表导出前后检查活动工程/页/tab及原理图类型。无设计创建、修改或保存调用；打开页面属于会话状态变化。失败不重发open。

输入为显式工程/页面UUID。当前非空页合同仅覆盖Project、Board下直接Schematic Page与documentType=1；空页、多部件器件及其他树形结构未验，不将拒绝推断为工程无效。getNetlist是工程级导出；报告只核对选中页器件的uniqueId、位号与器件库UUID，其他页不宣称覆盖。

## 当前版本实际数据差异

随包SCH_Netlist.getNetlist帮助描述components[].pins，但实际4.1.128返回components对象及pinInfoMap。实现显式支持本次观测结构；缺字段拒绝，保留原始网表，不用空数组替代未知。逐脚检查number与键一致、name/net为字符串；空网名保持原样，不推定NC。未做全部物理脚独立完整性证明。

## 真实运行

完整SHTC3历史副本经私有独立宿主入口打开；readOwnedPage从仓库构建转成固定执行体，调用官方eda对象。PID46480首次读取4器件；加强身份/引脚结构校验后PID9060再次读取4器件、11条引脚记录，前后页面UUID cfe16a9cd49de5ae、tab与工程UUID一致，进程退出0、dispose inactive。私有证据.runtime/lceda-4128-page-read-02/window-result.json，保留ack和实际异步frame、API文档、界面及console。

读到连接：U1脚1=VDD、2=SCL、3=SDA、4=GND、库EP脚5=GND；RP1两端VDD/SCL，RP2两端VDD/SDA，C1两端VDD/GND。库脚1名VCC、脚5名ep按原样保留，不改成手册命名。这是已有历史工程读回，不是AI识别生成，也不是独立盲测。

## 验证与边界

Node完整回归263项通过。新增失败测试覆盖错误工程、缺失/重复页、打开失败、不就绪、焦点漂移、空读取、错误网表工程、器件身份变化和pinInfoMap缺失。纯测试不能证明电气正确或持久化。

私有宿主启动与结果传输仍需正式集成到有界、严格校验的工程入口；本模块不是完整CLI。真实实验的外层启动脚本状态仅表示脚本返回，业务结论以实际frame和本函数抛错/返回为准。console仍有Missing path。未完成副本前后字节一致性、两次库存稳定采样、全部引脚几何、ERC/DRC、保存重开、任何设计写入。下一步先补正式工程入口与保存/Source API合同，推进单器件单连接持久化。
