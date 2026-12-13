export const PERCEPTION_REASON: Readonly<Record<string, string>> = {
  no_foreground: '未提取到箭头',
  multiple_foregrounds: '区域内有多个前景',
  foreground_merged: '箭头颜色与背景粘连，请检查同帧原图',
  foreground_clipped: '箭头被区域边界截断',
  shape_mismatch: '箭头形状与参考不匹配',
  appearance_mismatch: '未找到外观与边缘一致的箭头',
  reference_unconfigured: '未配置参考箭头',
  direction_ambiguous: '方向不明确',
  unconfigured: '未配置参考箭头',
  matched: '已识别',
};
