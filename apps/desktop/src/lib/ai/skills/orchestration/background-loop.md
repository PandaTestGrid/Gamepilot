# 后台挂机

- 长时间循环（刷本/挂机/连续点击）交给 `run_background_task`，返回 taskId，关会话也能继续。
- 动作列表最多 500 个，支持 tap/swipe/key/touch/joystick/wait；有固定路线先用工作流快环，不要全靠后台连点。
- 需要停用 `stop_background_task`；后台任务占用设备输入，期间不要再手动/AI 操作。
- 挂 5~10 分钟检查一次结果，异常就停。
