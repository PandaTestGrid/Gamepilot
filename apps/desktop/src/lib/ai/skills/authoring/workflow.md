# 工作流搭建

- 先 `read_workflow` 看当前步骤和识别器；需要新模板先 `capture_screen` 看画面 + `create_template` 录制。
- `flow.steps` 是线性数组，第一步必须是触发器（manual/schedule/interval）。
- 块结构严格 LIFO 配对：`cond → (else?) → condend(params.back=条件头id)`；`loop → loopend(params.back=循环头id)`。
- `click` 图像点击用 `{by:"recognizer", rec:"已有识别器"}`；坐标点击 `{by:"coord", x, y}`。
- 图像识别器标签只能引用已存在的；不要编造；缺就先录模板。
- 写完用 `start_workflow_run` 跑，`read_run_status` 看结果；用 `evaluate_workflow` 回归。
