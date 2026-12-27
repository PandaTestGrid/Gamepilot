/** Keep platform-irrelevant game controls out of the model's tool list. */
import { AGENT_TOOLS } from './agent-tool-defs';
import { PLUGIN_TOOLS } from './plugin-tool-defs';

const WINDOWS_HIDDEN = new Set([
  'configure_keyboard_mapping',
  'joystick_move',
  'move_start',
  'move_update',
  'move_stop',
  'move_for',
  'turn_camera',
  'read_game_profile',
  'save_game_profile',
  'use_game_profile',
  'recover_game',
  'set_scene',
]);

export function agentToolsForDevice(kind?: string, pluginMode = false) {
  const base = kind === 'windows'
    ? AGENT_TOOLS.filter((tool) => !WINDOWS_HIDDEN.has(tool.function.name))
    : AGENT_TOOLS;
  return pluginMode ? [...base, ...PLUGIN_TOOLS] : base;
}
