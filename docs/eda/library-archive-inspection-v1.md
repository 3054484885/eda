# 官方库归档检查与文件夹分类接口诊断

日期：2026-12-14。属于 M4 跨工程模块复用先决工作，尚未完成迁移。

`scripts/elibz2_source.py` 对官方返回的 `.elibz2` 执行有界、只读 ZIP 检查。复用既有 EPRO2 路径与严格 JSON 校验；不建立另一套仓库，不修改原始工程或历史记录。输出必须是新建 D 盘目录。原归档与派生观察若入库，继续使用现有不可变对象/记录导入入口。

```powershell
. ./scripts/project-env.ps1
python scripts/elibz2_source.py --input D:/path/library.elibz2 --output-directory D:/path/new-observation
```

归档最大 2 MiB，单成员最大 16 MiB，总展开最大 32 MiB，最多 128 项。拒绝重复及大小写别名、路径穿越、特殊文件、加密和未支持压缩；逐成员读取、校验 CRC 和哈希。只输出原始 ELIBU 字节及 JSON 观察，其他成员留在原归档中。

`device2.json` 的器件、符号、封装表保留完整原值，表键与 uuid 必须相等。已知 Symbol/Footprint 引用分别检查元数据表项及对应文档头；3D/仿真依赖单独保留未解析。库模板 Value 不覆盖原图实例 Value。缺失引用、空引用、非法引用、元数据缺失及源头缺失分别报告。

ELIBU 全行 JSON 经严格解析，重复文档头逐次记录，不按 ticket 或文件位置选取生效定义。允许真实导出中出现的末行无结束符；中间行仍要求结束符。只观察，不重放历史、不证明完整图元语义、引脚焊盘映射或库依赖闭包。`archive_identity_verified`、`migration_ready`、`engineering_verified` 始终 false。

## 本地实测

私有 `.runtime/lceda-4128-library-export-35/observed-unverified-library.elibz2` 的 SHA256 为 `2662371cf5006ec406216bdba51f4dbbcac1d9f2445ec1530e35a93da4dc7a8e`。实际检查输出位于 `.runtime/library-archive-inspection-35/`：2 器件、2 符号、2 封装、12 次文档头；4 条已知引用均有元数据和对应类型源头。每份符号/封装各出现 3 次文档头，2 条 3D 引用未解析。源存在不代表生效内容正确，未导入目标工程。

最初检查拒绝真实末行无结束符，保留该失败事实，补充末行兼容和定向测试后通过。未改原归档。

## 导出异常的证据链

真实 38/39 实验整体仍退出 93，源字节不变；renderer 返回归档不能覆盖整次失败。39 的宿主日志 `documents/LCEDA-Pro/logs/warn/20261214.log` 明确记录 `/api/categories` 与 `SQLITE_CANTOPEN`。

对 SHA256 `65b073139c6deddaf531a0d755f756dc3fe205df4abde7a069fa15ec99aaaa57` 的宿主只读检查，结合 UI `4.1.129.7aa82386`：

1. 官方设备文件导出执行 `Vrt → $fi → eIt → Hrt`，Hrt 请求分类列表。
2. `PJn` 请求 `/api/categories` 并传工程路径身份；服务控制器 `x9` 经 `ve` 解析到项目 path，`cg.list` 直接执行 `I(ctx,path)`，该路径没有文件夹工程分支。
3. `I → Ur → Xx/$oe` 交给 SQLite 文件打开；文件夹工程路径与该实现不兼容。这是静态调用链与真实日志一致的故障解释，尚未记录原生打开参数作最后一项动态证明。
4. 请求 finalizer 对 `ctx.db` 中的 Promise 调用 `.then(close)` 而缺少拒绝处理。新增只观察 Promise 创建位置的 hook，38/39 捕获未处理拒绝来自 `app.js:8933:21206`。它不替换原生模块、不吞异常，失败仍退出 93。

曾尝试仅观察 HTTP >=400 的完成事件，未记录请求；接口可能以 HTTP 200 返回错误体，因此不能靠该观察判断成功。该无效观察已移除，避免占用 Electron 单监听器槽或改变宿主监听。

当前不修改厂商程序、不构造假数据库、不吞掉失败。下一步检查官方支持的独立文件/模块导出导入路径，或记录受影响版本限制；需取得真实目标导入、完整依赖及保存重开回读后，才讨论迁移验收。
