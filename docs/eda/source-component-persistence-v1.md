# 单器件Source写入与磁盘重开实验

日期：2026-12-14。M4仍进行中。

同版本4.1.128 SDK的SCH_SourcePrimitiveComponent.add按工程、原理图、页及库名称寻址；与依赖外部来源库的画布create路径分开验证。SDK说明不是实测结果。

私有source-add-06实验在完整独立副本中使用工程目录SHA256作为projectId，schematicName=Schematic1，pageName=P1，libraryUuid=projectId，name=0402WGF1002TCE，subPartName来自RP1新鲜Source.get，x=800,y=500,rotation=0,mirror=false。未回传保留属性，也未手改源码。

实际add.ok=true，返回R1，primitiveId=69b2671cdedd9f78；Source.get回读Unique ID=gge5，Device=ad1e30211713f032，引脚1=(780,500)、2=(820,500)。waitForPersistReady返回ok=true，waitedMs=974，pendingDocs=[]。PID17212退出0。

退出后完整复制磁盘工程到新的独立目录，新进程source-reopen-07（PID26120）用新目录对应projectId打开。typed画布读取5器件，Source.get再次取得相同primitiveId、gge5、Device、位置及两脚坐标；退出0。这证明该器件在此夹具中持久化，不证明原理图电气或PCB正确。

同轮画布create超时实验04磁盘6文件字节不变，编辑器部分状态未知；修正后05在来源库解析前置检查处拒绝，mutation_state=not-started。工程库LIB_Device.get使用project字面量或projectId都返回EXECUTION_ERROR，不能据此说所有工程库API不可用。Source.get与Source.add有独立成功证据。

原始许可工程、窗口日志、截图及完整运行结果保留在私有.runtime目录，不随Git发布。此文件公开的是实验参数与结果摘要。未完成导线、新鲜逐网比较、显式saved=true关闭重开、DRC、四层电源、仿真制造及保锁改版，下一包继续这些要求。
