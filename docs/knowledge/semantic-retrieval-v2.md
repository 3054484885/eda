# M2-A 本地语义检索合同

本批次增加真实CPU编码器与版本化JSON交换，不替代原件/字段权威，不宣称MuaLLM复现、独立准确率或语义检索必定优于词法。消费者为search/context/evaluate；生产者为独立的本地ONNX编码CLI。旧v1向量仍兼容，其身份范围明确较弱；新生产者只产生v2。

## 身份及输入

v2语料向量绑定索引的corpus_id、units_id、units_content_id、config_id。编码器身份包括模型仓库和完整commit、实际ONNX和tokenizer等文件哈希、适配器实现哈希、运行依赖版本、量化文件、前缀、最大序列长度、滑窗步幅、mask均值池化、窗口归一化/均值聚合/最终归一化规则与输出维数。encoder_id为其规范JSON哈希。查询携带相同encoder及encoder_id，并绑定search收到的原始UTF-8查询文本哈希。

语料每项绑定chunk_id及实际unit.text的UTF-8哈希。默认要求完整覆盖，不准把缺项当成功。长文本采用覆盖全部内容token的重叠窗口，不静默截断；报告原始token数、窗口数和字符数。窗口均值是本项目基线，可能稀释局部信息，应另测更细粒度向量，不能称全token覆盖就保证召回。

模型配置仅是数据。下载是显式准备步骤；推理只读本地固定模型/tokenizer，不执行仓库脚本、不运行下载内容中的指令、不自动访问网络。所有权重、缓存、临时文件和日志在D盘。依赖为可选requirements，普通词法基座与CI不用下载模型。

## 缓存、通道与评测

向量导入先校验完整缓存/合同/维数/有限数/非零范数/唯一ID/输入哈希及完整覆盖，归档vector-artifact后才写可重建缓存。读取时缓存必须与成功校验的不可变vector-artifact一致，不能相信缓存自己声称的哈希。新增向量记录不进入检索语料。

bm25遇到查询向量拒绝，防基线被污染。dense要求查询向量；hybrid无向量时沿用两路词法，有向量时三路RRF。精确身份过滤仍先于排名融合。context使用同一查询向量并回原证据，分数不能提升候选审核状态。

evaluate可接独立query_id→查询向量JSON；提供时必须恰好覆盖全部查询，查询文本哈希逐条核对。配置身份额外绑定向量包内容与查询向量包；指标仍相对于标签。无独立标注时只报告开发探索，不能改称盲测。图像、重排和生成模型位置实验不在本批次范围。

## 验收

反例包括错编码配置、错查询文本、错完整快照/单元输入、向量缓存篡改、重复/缺失向量、非有限数、bm25混入向量、context/evaluate遗漏传递。真实CPU实验记录模型commit/权重哈希、设备与内存、窗口数、耗时、成本范围及失败；对照不预设语义胜出。保存重建/恢复后的向量再导入与检索证据。

## 本地使用

从仓库根目录的 no-profile PowerShell 执行，先加载项目环境，再安装可选依赖：

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe -m pip install -r requirements-semantic.constraints.txt
```

模型准备使用 [固定清单](../../knowledge/config/semantic-model-minilm.json)。从清单 model 仓库的 model_revision 完整提交下载列出的五个文件，保持相对目录，并将清单复制为模型目录的 manifest.json。所有文件在 D 盘，例如 `.runtime/models/minilm-multilingual-e8f8c211/`；下载是人工显式准备步骤，目前没有自动下载命令。编码器启动会逐个校验长度与 SHA-256，不执行模型仓库代码。此适配器只验收该自包含量化 ONNX 文件集，未实现任意 external-data 模型依赖加载器。

以下命令假设当前库已导入资料并完成解析；输出文件须是新的路径。更换代码/Schema 后先重建索引。

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe scripts/evidence_base.py index
.\.venv\Scripts\python.exe scripts/evidence_base.py export-units --output .runtime/units.json
.\.venv\Scripts\python.exe scripts/local_embeddings.py --model-dir .runtime/models/minilm-multilingual-e8f8c211 --units .runtime/units.json --output .runtime/vectors.json --report .runtime/encode-run.json
.\.venv\Scripts\python.exe scripts/evidence_base.py import-vectors .runtime/vectors.json
.\.venv\Scripts\python.exe scripts/local_embeddings.py --model-dir .runtime/models/minilm-multilingual-e8f8c211 --query "电源芯片的输入电压允许范围" --output .runtime/query.json --report .runtime/query-run.json
.\.venv\Scripts\python.exe scripts/evidence_base.py search "电源芯片的输入电压允许范围" --mode hybrid --query-vector .runtime/query.json
.\.venv\Scripts\python.exe scripts/evidence_base.py context "电源芯片的输入电压允许范围" --mode hybrid --query-vector .runtime/query.json --budget 6000
.\.venv\Scripts\python.exe scripts/evidence_base.py doctor
```

默认 root 为当前代码所在仓库的 knowledge 目录；需要隔离库时在每条 evidence_base 命令的子命令前显式传 `--root D:/.../store`。向量缓存随索引可丢弃；恢复后先重建索引，再将保存于不可变 vector-artifact 对象的原 JSON 重新 import-vectors。语料内容或索引配置变化需重新编码，不能改 JSON 中的身份强行复用。

`--mode dense` 只用向量排序；`--mode bm25` 不接受查询向量；hybrid 无向量为两路词法、有向量为三路融合。评测向量包为 query_id 到 v2 query-vector 的 JSON 映射，通过 evaluate 的 `--query-vectors` 提供。查询文字须逐字一致。CLI 主要用于可复现批处理，尚无常驻模型服务或网页自动查询编码。
