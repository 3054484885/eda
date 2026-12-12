# 精确端点匹配内核

C++20单次JSON CLI，v1计算整数平移，v2增加独立坐标轴归一与0/90/180/270度逆时针旋转；计算精确线段端点命中及轴对齐线段内部命中。不推断电气连通、不读证据库。请求合同为knowledge/schemas/endpoint-request-v1.schema.json及endpoint-request-v2.schema.json，语义见docs/eda/source-endpoints-v2.md。总命中限制65536条，超出整体拒绝，不截断输出。

```powershell
. .\scripts\project-env.ps1
& .\core\endpoint\build.ps1
python -m unittest discover -s tests -p test_endpoint_kernel.py -v
```

构建入口只写D盘、使用预装MSVC/CMake；CTest验证空输入拒绝，Python黑盒测试验证严格JSON、预算、已知端点/中部及150脚随机独立基线。测试不是工业认证或宿主验证。整体回归前需显式构建本内核；GitHub工作流先构建再运行测试。

v3加入独立points与point_hits用于零长度LINE点状候选；线段与点合计4096，ID跨二者唯一，三类命中共享65536限制。v1/v2不接受points，仍拒绝零长度线段。见docs/eda/source-point-carriers-v3.md及endpoint-request-v3.schema.json。

v4额外输出wire_geometry：同WIRE支持闭集的连通分量、跨WIRE交叉分类及bounds；不合并电气网络。v4拒绝对角线，跨组交叉输出最多65536，超限整体拒绝。见docs/eda/source-wire-geometry-v4.md。
