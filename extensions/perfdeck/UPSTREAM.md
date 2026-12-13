# 上游来源

- 仓库路径：`//happyperf/Project/ClientTools/HappyPerf/HappyClient`
- 本地 Perforce 工作区：`/Users/happyelements/Perforce/happyperf/Project/ClientTools/HappyPerf/HappyClient`
- 适配方式：组件通过 `sys.path` 直接复用上游 `devices/`、`metric/`、`database/`、
  `exporters/`、`screenshot/`；**不修改上游源码**。差异只有组件胶水 `perfdeck_collector/` 和
  `worker.py`（协议 / job / 数据目录 / adb 路径覆盖）。
- 升级步骤：
  1. 用新的 Perforce 版本刷新 `.dev/client`（或把 `--happyperf-dir` 指到新 checkout）；
  2. 跑 `smoke.py`（真机 Android 30 秒采集）；
  3. 重建组件与扩展；
  4. 跑 `engine/tests/extensions/test_perf.py` 与 `host_check.py`；
  5. 记录本次升级的 Perforce changelist（下一行）。

## 版本记录

| 日期 | Perforce changelist | 备注 |
|---|---|---|
| 2026-12-08 | 未记录（初始接入） | Android 采集链路打通；README/构建脚本在 `extensions/perfdeck/` |
