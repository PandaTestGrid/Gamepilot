# Live2D 资源

- `live2dcubismcore.min.js`：Live2D Cubism Core，版权归 Live2D Inc.，按文件头部的 Live2D Cubism SDK 许可再分发。
- `models/tororo/`：Live2D 官方示例模型 Tororo & Hijiki（PRO Version）中的白猫 Tororo，来自 Live2D 官方 Sample Data（`tororo_hijiki_ja.zip`）的 runtime 目录，适用 Live2D Free Material License Agreement 与 Sample Data 使用条款（见同目录 `ReadMe.txt` 和上级 `LICENSE-Live2D.md`），不属于 GamePilot 自身的开源许可。

示例模型仅用于原型验证；正式发布前请确认公司规模与用途是否符合 Live2D 免费素材许可，或换成已获授权的模型。

替换模型时，把 Cubism 4/5 的运行时目录放到 `public/live2d/models/<name>/`，在 `src/lib/avatar/live2d-runtime.ts` 修改 `MODEL_URL`，并在 `src/lib/avatar/cat-performance.ts` 按新模型的参数 ID 调整表情与口型映射。
