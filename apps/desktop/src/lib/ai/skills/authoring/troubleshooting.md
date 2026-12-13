# 故障排查

- 先看 `read_workflow`：结构是否合法、识别器标签是否存在、第一步是否触发器。
- 运行失败看 `read_run_status` 的最近步骤/失败原因；卡住用 `detect_stuck`。
- 点击无效用 `tap_and_verify`；确认卡住用 `recover_game`（back/home/restart_run）。
- 常见原因：识别器阈值过高、模板区域过期、弹窗遮挡、设备断连、轮数预算不够。
- 修完用 `evaluate_workflow` 跑多次确认；把根因 `remember` 下来。
