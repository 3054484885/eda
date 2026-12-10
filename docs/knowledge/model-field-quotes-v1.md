# 精确原文片段定位 v1

R103 三项模型试验均未给出正确字符位置。R104 为同一字段接收器增加片段形式，模型只返回页、块和准确原文片段；程序在指定块中唯一定位，再通过原有数值、状态、任务身份和当前来源检查。没有删除旧位置合同。

调用方任务继续使用 [model-field-candidates-v1](model-field-candidates-v1.md)。新增响应合同为 [model-field-quotes-v1.schema.json](../../knowledge/schemas/model-field-quotes-v1.schema.json)。字段需完整覆盖任务，known 需值和来源，unknown 的值和来源均为 null；最终仍保存既有 v3 断言。

`evidence` 为 `{"page":1,"block_id":"实际块ID","quote":"连续原文片段"}`。片段必须在选定页块中恰好出现一次，值在片段中也必须恰好出现一次；重叠的重复也算歧义。片段有歧义时可返回更长的唯一上下文；值重复时应缩小到包含单位的唯一子片段。程序不做近似、空格、换行、符号、大小写修正，也不根据预期答案挑选某次出现。

这是一条确定性的来源定位路径，不能证明分类、引脚归属、条件或电路正确。沿用 extracted、semantic_binding=null、条件待审及 requires-review 限制。错误 pin/category 仍可能作为待审假设进入候选，必须经过后续语义审查。原始片段响应与定位器版本/哈希、转换后响应哈希一起归档；不以转换后结果覆盖模型原始响应。

使用原接收 CLI：

```powershell
. .\scripts\project-env.ps1
python scripts/model_field_candidates.py --root "D:/eda agent/knowledge" --task "D:/path/task.json" --response "D:/path/quote-response.json"
python scripts/verify_model_field_candidates.py --quotes --run-dir .runtime/my-new-quote-check
```

实际输入仍要求严格 JSON，运行器尾部提示须由独立且明确的模型适配器处理；本版不会在接收器中默默剥离。开发模型实验可单列“去运行器标志后的诊断结果”，该结果不等于原始输出获接收。

论文关系：保留 DocEDA 所启发的结构/字段分离，以及 MuaLLM 所启发的来源回查。唯一字符串定位是工程选择，尚无证据表明复现两篇论文完整方法。开发任务与 R103 相同，模型和运行参数固定，但提示与响应 Schema 同时改变、基线非同期重跑且样本仅三项；不能用此比较得出因果或泛化准确率结论。BEIR、Lost in the Middle、多厂商 Hardware Descriptions 均不在本次实验范围。
