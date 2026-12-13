# 持握移动（3D 核心）

- 3D 移动是连续的：`move_start` 按下并保持 → `move_update` 改角度/力度 → `move_stop` 松手，三者必须配对。
- `angle` 0..360（0=正前、顺时针），`strength` 0.1..1；不要用 WASD 八方向代替任意角度。
- 走位一次只开一路：移动中不要再 `tap_screen`/`press_key`，要边走边打用 combo 技能。
- 每次移动后看 Δ位置/Δ朝向；没位移就是被挡或朝向不对，先 `turn_camera` 再走。
- 正常操作要自己 `move_stop`，别把手指留在屏幕上；会话取消/结束会兜底释放。
