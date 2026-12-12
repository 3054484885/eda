# 模块组装出图 v1

`drawAssembly(modules, bindings, layout)` 只接收进程内已编译的模块候选、显式实例和网络映射、拟用符号与位置、多脚走线路径和边界长度。不要把未核实的外部 JSON 直接当成已编译模块。几何提案尚不能证明库身份。

1. 重新组装，按实例、位号、脚号、脚名核对覆盖。相同网名不能代替明确的合网成员声明。
2. 单脚网络须有唯一对应边界记录和非空外部引脚列表。水平引脚向外引一段线，末端显示 NET 名，外部成员留在 boundaries。它不是层次端口。多脚网络需要显式路径；未知、NC、悬空不可自动改写成边界。
3. 多脚网有外部成员时，`externalLabel` 记录导线上一个整数坐标。优先选长度大于 1 的最长竖线，否则用最长线段，取中点向下取整。回读按计划核对显示属性和位置，再按实际线段检查附着关系。纯内部网不自动加标签。短线、水平线和文字重叠仍须图面复核。
4. 输出工程清单、Schematic1.ecfg 和 P1.esch2，按计划逐脚比对。保留 assembly.generation.blockers。当前关闭 BOM 与转 PCB，不允许据此写宿主。

复现合成测试：在 D 盘仓库加载 scripts/project-env.ps1，准备已有端点内核，运行 `npm.cmd --prefix adapters/jlceda run build` 和 `node --test adapters/jlceda/test/module-assembly.test.mjs`。真实工程及历史导出仅留本地。后续需对目标库符号、封装、图面碰撞、保存重开后的网络及 ERC 分别验收。
