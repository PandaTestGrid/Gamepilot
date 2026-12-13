/** 地图画布的工具（选择 / 路点 / 取色）与左栏里不成画布工具的面板（朝向 / 截图）。 */
export type MapTool = 'select' | 'waypoint' | 'color';
export type MapRailTool = MapTool | 'facing' | 'screenshot' | 'capture' | 'processing';

export const MAP_TOOL_LABEL: Record<MapRailTool, string> = {
  select: '选择',
  waypoint: '路点',
  color: '取色器',
  facing: '朝向',
  screenshot: '截图',
  capture: '采集',
  processing: '处理',
};

export const MAP_TOOL_CURSOR: Record<MapTool, string> = {
  select: 'cursor-default',
  waypoint: 'cursor-crosshair',
  color: 'cursor-crosshair',
};

export const MAP_RAIL_TOOLS: readonly MapRailTool[] = ['select', 'waypoint', 'color', 'processing', 'screenshot'];

/** 这个工具是否作用于画布（决定 MapCanvas 用哪个光标/点击行为）。 */
export function isCanvasTool(tool: MapRailTool): tool is MapTool {
  return tool === 'select' || tool === 'waypoint' || tool === 'color';
}