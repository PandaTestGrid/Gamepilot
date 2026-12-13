# 慢环监督

- 快环（工作流/后台任务）在跑时，AI 每 2~3 秒 `read_run_status` 看进展，不要逐帧操作。
- 发现卡住/失败：先 `stop_workflow_run`，再 `read_workflow` 找原因，改完重启；不要手动补点。
- 连续跑多次做回归用 `evaluate_workflow`，比较成功率与耗时。
- 监督期间只读不写；要改流程先停。
