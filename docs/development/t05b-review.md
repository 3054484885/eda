# T05-B 审查与失败修复

本工作包是 JSON 证据基座的性能与完整性修复，没有调用语义模型或修改 EDA 工程。

最初的118项回归中，1项因篡改拒绝提示不含原有 `supports` 关键词失败；拒绝行为有效。保留相应错误信息后，全套130项通过，含12项操作内复用专项。专项覆盖同次结构解析与原始对象哈希次数、跨操作损坏、失败不入缓存、异常清理、A→B→A、删除字段且重算meta、kind伪装、过滤信息篡改、SQL行身份、公有返回值隔离、读取上下文写入拒绝及真实validator冻结。

独立AI审查在只读产品代码、只写D盘合成探针的范围下发现：表格单元重建直接读取Schema，可能与本次配置哈希冻结的字节不一致。产品修复将表格、字段及评测统一接入 `configuration_validator`，validator由操作内冻结字节构建并复用。原反例从 `used_frozen=false, schema_rereads=1, ValidationError` 变为 `used_frozen=true, schema_rereads=0`。旧失败和修复后结果分开保留，没有修改真实Schema进行探针。

独立探针还执行删除/kind/过滤篡改三类攻击在fields/conflicts/search上的九个拒绝场景，及嵌套、异常和跨操作损坏；修复后均通过。审查不是人审、独立标签或准确率认证。全量回归与真实资料链由主代理另行执行。

私有证据：`.runtime/t05b-first-tests.txt`、`.runtime/t05b-scope-tests.txt`、`.runtime/t05b-scope-tests-2.txt`、`.runtime/t05b-all-tests.txt`，以及 `.runtime/t05b-review/review-results.json`、`review-results-fixed.json`、对应探针。初次专项探针的Windows SQLite清理错误来自测试未显式关闭连接，已修复测试连接生命周期并重跑；不将这些失败日志覆盖为成功。

协作锁保护遵守协议的同步操作，不能防御其他进程绕过锁篡改已读字节。本实现没有并发任务共享同一ContextVar字典的承诺。底层内部缓存为只读借用，公共JSON返回值深复制；通过evidence_base写入入口在读取scope中会拒绝，不能把低层kb写入混入读取scope。
