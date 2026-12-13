# 目标跟随工作区（`layout/target-follow`）

目标跟随是独立工作区：右侧栏「目标跟随」选项目，在编辑区以文档标签打开，每个项目一份独立文档。设备画面始终是主界面左侧的那一份，工作区不再另挂设备画面。

## 布局

三块停靠面板（`NavigationDockLayout`，布局存 `gamepilot.target-follow.dock.v1`）：运行配置、分割预览、深度预览。深度预览面板只是宿主，配置面板里的 `DepthPreview` 通过 portal 渲染进去。

## 目录

| 位置 | 说明 |
| --- | --- |
| `TargetFollowWorkspace.tsx` | 工作区壳：朝向感知控制器、关闭守卫、停靠面板 |
| `TargetFollowPane.tsx` | 运行配置面板：目标标记、控制方向、避障、路线跟随、启动与状态 |
| `config/` | 目标参考/追踪预览与设置、排除区域、朝向模块、跟随运行 hook、摇杆与键位映射 |
| `route/` | 避障控制与状态、深度面板、引擎路线视图、地面来源、路线跟随请求 |
| `depth/` | 深度预览：深度图、避障叠加、距离网格、检测区/屏蔽区编辑、路线叠加与工具栏 |
| `segmentation/` | 分割预览与配置：类别、样本、可走区域、预览循环 |

共享：`layout/nav-common`（样式、停靠布局、项目列表）、`layout/perception`（朝向感知配置）；避障参数类型在 `lib/rpc/avoidance-types.ts`。

关闭文档时，目标跟随运行中、标注中、保存/采集/观察中会拒绝；有未保存的目标配置需确认丢弃。
