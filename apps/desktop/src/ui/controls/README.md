# Platform React fields

The native DouZero panel renders in the host React tree. Its actions import `GhostButton` directly from `layout/shell/PanelShell`, the same component used by platform panel actions. It no longer ships an independent control skin.

`Input`, `Select`, and `Textarea` use platform Tailwind field classes, extracted from the actual YOLO editor fields. Platform YOLO fields and the DouZero panel import the same components. Native DOM props, refs, and accessible names pass through. Width and surrounding layout remain the caller's responsibility.

The separate extension control stylesheet and legacy HTML document bridge have been removed. Extension panels have no iframe fallback, including while loading; old HTML panels are explicitly unsupported.

The 1.3 host-rendered package contains only its fixed view declaration and local model component. It does not embed a frontend bundle, React runtime, or iframe. `build:douzero` is a legacy standalone build path and is not used to package the native view.
