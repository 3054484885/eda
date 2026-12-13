# 嘉立创 EDA 真实工程摄取合同 v1

日期：2026-12-14。这个合同是 M5 真实四层电源工程的输入边界，负责把立创开源社区或用户提供的完整嘉立创 EDA 专业版工程绑定到不可变证据基座。它先处理来源、完整工程目录、逐文件清单和快照状态，再进入模块识别；不会因为页面标题、文件名或用户描述而把工程判定为四层板。

## 合同目的

输入必须指向一个完整的 `.eprj3` 文件夹工程。只提供 `.eprj3` manifest、截图、导出的 PDF 或单个 `epcb2` 文件，都不能形成 `snapshot-ready` 工程输入。工程快照复用 `scripts/evidence_base.py snapshot-project`，权威字节存入 `knowledge/objects`，来源和派生关系存入 `knowledge/records`；SQLite、向量和检索索引仍是可重建缓存。

合同中的 `four_layer_claim` 只记录来源声明。`four_layer_state=verified` 必须同时提供 `assessment.four_layer_evidence`，绑定不可变 `record_id`、至少 2 次稳定采样和嘉立创宿主层栈读取来源；不能由项目名、文件夹名、`declared_layer_count` 或 JSON 字段直接升级。

## 最小输入

```json
{
  "schema_version": 1,
  "kind": "jlceda-project-intake",
  "profile_id": "jlceda-project-intake-v1",
  "source": {
    "uri": "https://oshwhub.com/example/project",
    "license": "unknown",
    "retrieval": "user-supplied",
    "source_revision": null,
    "published_at": null
  },
  "project": {
    "root_path": "D:/eda-input/example",
    "manifest_path": "D:/eda-input/example/example.eprj3",
    "manifest_sha256": "<64 lowercase hex>",
    "format": "eprj3-folder",
    "version": "observed-4.1.128",
    "declared_board_count": null,
    "declared_layer_count": null,
    "four_layer_claim": "unknown"
  },
  "snapshot": {
    "status": "not-run",
    "record_id": null,
    "archive_inventory_sha256": null,
    "intake_file_list_sha256": null,
    "byte_stable": "unknown",
    "index_state": "not-built",
    "files": [{
      "relative_path": "example.eprj3",
      "size": 0,
      "sha256": "<64 lowercase hex>",
      "role": "manifest"
    }]
  },
  "assessment": {
    "state": "candidate",
    "four_layer_state": "unknown",
    "engineering_verified": false,
    "eda_write": "not-run",
    "module_extraction": "not-run"
  },
  "limits": ["完整快照和宿主层栈读取尚未执行"]
}
```

## 状态解释

`candidate` 表示来源已经登记但还没有可复用快照；`snapshot-ready` 表示完整目录已冻结、逐文件清单和哈希可重建；`requires-review` 表示工程存在不支持的文件类别、许可不明、层数冲突或字节稳定性不足；`rejected` 表示输入边界、身份或完整性检查失败。任何状态都不会把候选工程标记为 `engineering_verified`，也不会触发 EDA 写入。

`files` 必须覆盖 manifest、原理图配置、图页、PCB、panel 以及快照发现的库和辅助文件。不得只列用户认为“重要”的文件，也不得把未识别文件静默丢弃。`role=unknown` 是可审计的保留状态，后续适配器必须显式处理或报告 unsupported。

## 进入下一阶段的门槛

1. `root_path` 和 `manifest_path` 解析到 D: 或 F:，且 manifest 是该目录唯一的 `.eprj3`。
2. `snapshot-project` 完整复制 sibling source directories，快照期间前后文件清单和字节一致。
3. `archive_inventory_sha256` 是归档内 `EVIDENCE-PROJECT-INVENTORY.json` 的规范数组哈希，字段仅为 `path/sha256/size`，并且必须等于权威 snapshot record metadata 中的同名字段；`intake_file_list_sha256` 是 intake 展示清单（含 `relative_path/size/sha256/role`）的规范数组哈希，二者故意不是同一语义。每个文件 SHA-256、源 URI、许可和版本均被记录；未知值保持 `unknown` 或 `null`。
4. 通过已有 EPRJ3 文件绑定观察后，独立读取 SCH、SCH_PAGE、PCB、PANEL UUID 和父关系；缺失、重复、路径大小写冲突或未映射设计文件拒绝进入模块提取。
5. 嘉立创专业版宿主独立读取层栈，至少取得四个铜层的稳定重复采样，并将 `record_id`、采样次数和稳定状态写入 `four_layer_evidence`；这一步完成前 `four_layer_state` 只能是 `unknown` 或 `declared`。

## 与后续模块提取的关系

该合同只保证“我们知道摄取了哪一个完整工程”。它不识别电源模块、参考电路、器件经验、引脚焊盘映射、网络闭包、布局规则或 DRC。后续模块候选必须继续引用快照 `record_id`、文件相对路径、源定位和原始哈希，并分别报告 `candidate / reviewed / validated`。模型或视觉输出只能产生候选对象，不能覆盖原工程或直接授权保存。

## 将只读工程观察绑定到快照

嘉立创适配器的 `source-project-cli.js` 可以对同一完整目录生成 SCH、SCH_PAGE、PCB、PANEL 的只读观察报告。观察报告生成后，使用绑定器把它和本合同的不可变快照逐文件对账：

```powershell
. 'D:\eda agent\scripts\project-env.ps1'
python scripts/bind_project_observation.py `
  --knowledge-root 'D:\eda agent\knowledge' `
  --intake 'D:\eda agent\artifacts\project-intake\电源工程.json' `
  --observation 'D:\eda agent\artifacts\project-observation\电源工程.json' `
  --output 'D:\eda agent\artifacts\project-observation\电源工程.binding.json'
```

输出必须在原工程目录及知识根目录之外，且禁止覆盖现有文件。报告类型、支持状态及未执行验证状态必须符合观察入口约定，文档计数必须与报告 bindings 数量一致。观察报告是外部输入，其拓扑/文档内容没有在此重新运行适配器认证；provenance.semantic_validation 固定为 not-run。

绑定器只接受观察报告的完整 `inventory` 与快照逐文件相同的精确路径、大小和 SHA-256；任何缺文件、额外文件或替换内容都会失败。观察数组的排序不影响文件身份，重复或大小写歧义路径拒绝；这兼容 Windows/Python 与 TypeScript 的排序差异，不会把不同大小写路径当成同一路径。输出的 `project-observation-binding-v1` 只证明观察报告所声明的清单与快照一致，并保留宿主、电气、连通性状态及局限；它不会认证外部报告的生成过程，也不会把 `observed-supported-folder` 升级为四层、DRC clean 或工程正确。

论文关系：DocEDA 的文档、版面、参数、图像和拓扑分离原则在这里落实为文件角色和来源绑定；Hardware Descriptions 的厂商适配器与公共字段分离原则落实为 `role`、版本和未知状态；这些是工程接入决定，不是本合同已经证明了论文中的抽取准确率。
