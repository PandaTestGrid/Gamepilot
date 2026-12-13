/** AI 工具的权限分级（只读 / 控制设备 / 完全权限）。 */

export type AgentToolPermission = 'readonly' | 'control' | 'full';

/** 需要控制设备（点击/摇杆/启动快环/后台任务）。 */
export const CONTROL_TOOLS = new Set([
  'tap_screen',
  'tap_and_verify',
  'swipe_screen',
  'press_key',
  'keyboard_control',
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
]);

export function toolControlsDevice(name: string): boolean {
  return CONTROL_TOOLS.has(name);
}
