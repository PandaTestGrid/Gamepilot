/** AI 工具的权限分级（只读 / 控制设备 / 完全权限）。 */

export type AgentToolPermission = 'readonly' | 'control' | 'full';

/** 需要控制设备（点击/摇杆/启动快环/后台任务）。 */
export const CONTROL_TOOLS = new Set([
  'tap_screen',
  'tap_and_verify',
  'swipe_screen',
  'press_key',
  'type_text',
  'keyboard_control',
  'android_key',
  'android_launch_app',
  'ios_key',
  'swipe_direction',
  'windows_shortcut',
  'macos_shortcut',
  'mouse_scroll',
  'touch_screen',
  'joystick_move',
  'move_start',
  'move_update',
  'move_stop',
  'move_for',
  'turn_camera',
  'start_workflow_run',
  'stop_workflow_run',
  'replay_last_run',
  'run_background_task',
  'stop_background_task',
  'recover_game',
  'evaluate_workflow',
]);

/** 会改工作流/模板（比控制更高一级）。 */
export const WORKFLOW_TOOLS = new Set([
  'write_workflow',
  'create_workflow',
  'create_template',
  'configure_keyboard_mapping',
  'create_plugin',
  'run_plugin',
  'open_plugin',
  'test_plugin',
]);

export function toolControlsDevice(name: string): boolean {
  return CONTROL_TOOLS.has(name);
}

/**
 * 只停掉别人、自己不往设备发输入的控制工具。
 *
 * 它们不能被输入锁挡住：工作流/后台任务占着设备时，正是要靠这些工具把设备释放出来。
 */
export const STOP_TOOLS = new Set(['stop_workflow_run', 'stop_background_task']);

/** 执行前是否需要先拿设备输入锁。 */
export function toolNeedsInputLock(name: string): boolean {
  return CONTROL_TOOLS.has(name) && !STOP_TOOLS.has(name);
}

/** 当前权限拒绝该工具时的错误；允许或无需额外检查时返回 null。 */
export function toolPermissionError(permission: AgentToolPermission, name: string): string | null {
  if (permission === 'readonly' && (CONTROL_TOOLS.has(name) || WORKFLOW_TOOLS.has(name))) {
    return `当前是「只读」权限：${name} 会操作设备、修改工作流或安装/执行插件，已拒绝。切到「控制」或「完全权限」再试。`;
  }
  if (permission === 'control' && WORKFLOW_TOOLS.has(name)) {
    return `当前是「控制」权限：${name} 会修改工作流/模板或安装/执行插件，已拒绝。切到「完全权限」再试。`;
  }
  return null;
}

/** 完全权限下自动允许 AI 触发的确认，其余权限逐次确认。 */
export function permissionAutoConfirms(permission: AgentToolPermission): boolean {
  return permission === 'full';
}
