# 卡死检测

- 操作后画面长时间不动或位移为 0：`detect_stuck(1000~2000ms)` 判断。
- 疑似卡住按脱困技能的顺序处理；确认卡死再 `recover_game(back/home/restart_run)`。
- 恢复后先截图确认回到正常画面再继续；把卡死原因 `remember`。
- 不要连续 `detect_stuck` 空转，每次之间要有实际动作。
