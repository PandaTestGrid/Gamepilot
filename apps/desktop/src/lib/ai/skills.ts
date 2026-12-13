/**
 * 可加载 Skills：内置分层技能库（`skills/<layer>/*.md`）+ 用户自定义（localStorage）。
 *
 * 路由顺序：先用场景（2D/3D）过滤，再按用户这句话里的关键词挑最相关的 1~3 个技能
 * 注入系统提示；`skillCatalog` 每轮把可用技能目录给模型，模型才知道「什么场景用哪个技能」。
 * 用户/插件也能加自己的技能（设置 → Skills）。
 */
import actionCombo from './skills/action/combo.md?raw';
import actionPressHold from './skills/action/press-hold.md?raw';
import actionSkillPriority from './skills/action/skill-priority.md?raw';
import authoringGameAdaptation from './skills/authoring/game-adaptation.md?raw';
import authoringTemplate from './skills/authoring/template.md?raw';
import authoringTroubleshooting from './skills/authoring/troubleshooting.md?raw';
import authoringWorkflow from './skills/authoring/workflow.md?raw';
import locomotionCameraTurn from './skills/locomotion/camera-turn.md?raw';
import locomotionMove2d from './skills/locomotion/move-2d.md?raw';
import locomotionMoveFor from './skills/locomotion/move-for.md?raw';
import locomotionMoveHold from './skills/locomotion/move-hold.md?raw';
import locomotionUnstick from './skills/locomotion/unstick.md?raw';
import orchestrationBackgroundLoop from './skills/orchestration/background-loop.md?raw';
import orchestrationSupervise from './skills/orchestration/supervise.md?raw';
import perceptionButtonFind from './skills/perception/button-find.md?raw';
import perceptionHudRead from './skills/perception/hud-read.md?raw';
import perceptionPoseRead from './skills/perception/pose-read.md?raw';
import perceptionSceneDetect from './skills/perception/scene-detect.md?raw';
import perceptionTargetFind from './skills/perception/target-find.md?raw';
import verificationDetectStuck from './skills/verification/detect-stuck.md?raw';
import verificationVerifyChange from './skills/verification/verify-change.md?raw';

const CUSTOM_KEY = 'gamepilot.agent-skills.v1';

/** 技能层：从「看画面」到「执行」再到「校验」，模型按任务所处阶段选层。 */
export type SkillLayer =
  | 'perception'
  | 'locomotion'
  | 'action'
  | 'orchestration'
  | 'verification'
  | 'authoring';

/** 会话场景：unknown 表示还没判定，此时目录全给、由模型先 set_scene。 */
export type Scene = 'unknown' | '2d' | '3d';
/** 技能适用场景：any 表示 2D/3D 通用。 */
export type SkillScene = '2d' | '3d' | 'any';

export interface AgentSkill {
  readonly id: string;
  readonly title: string;
  readonly layer: SkillLayer;
  readonly scene: SkillScene;
  /** 触发词：用户这句话里出现任一就加分（含工具名） */
  readonly when: readonly string[];
  /** 技能里会用的工具，供目录展示与命中 */
  readonly tools: readonly string[];
  readonly content: string;
  readonly builtin: boolean;
}

export const LAYER_LABELS: Readonly<Record<SkillLayer, string>> = {
  perception: '感知',
  locomotion: '移动',
  action: '动作',
  orchestration: '编排',
  verification: '校验',
  authoring: '搭建',
};

export const SCENE_LABELS: Readonly<Record<SkillScene, string>> = {
  '2d': '2D',
  '3d': '3D',
  any: '通用',
};

export const BUILTIN_SKILLS: readonly AgentSkill[] = [
  // —— 感知层 ——
  {
    id: 'scene-detect',
    title: '场景判定',
    layer: 'perception',
    scene: 'any',
    when: ['场景', '2d', '3d', '模式', '判断', '切换'],
    tools: ['capture_screen', 'set_scene'],
    content: perceptionSceneDetect,
    builtin: true,
  },
  {
    id: 'pose-read',
    title: '读位姿',
    layer: 'perception',
    scene: '3d',
    when: ['位置', '坐标', '朝向', '位移', '里程计', 'yaw', '动了没'],
    tools: ['capture_screen', 'remember', 'recall'],
    content: perceptionPoseRead,
    builtin: true,
  },
  {
    id: 'target-find',
    title: '找目标',
    layer: 'perception',
    scene: '3d',
    when: ['敌人', '怪', '目标', '宝箱', 'npc', '距离', '找不到'],
    tools: ['capture_screen', 'analyze_screen'],
    content: perceptionTargetFind,
    builtin: true,
  },
  {
    id: 'hud-read',
    title: '读 HUD',
    layer: 'perception',
    scene: 'any',
    when: ['血量', '蓝量', '冷却', 'cd', '金币', '任务', 'hud'],
    tools: ['capture_screen'],
    content: perceptionHudRead,
    builtin: true,
  },
  {
    id: 'button-find',
    title: '找按钮',
    layer: 'perception',
    scene: '2d',
    when: ['按钮', '图标', '入口', '界面', '模板'],
    tools: ['analyze_screen', 'create_template'],
    content: perceptionButtonFind,
    builtin: true,
  },

  // —— 移动层 ——
  {
    id: 'move-hold',
    title: '持握移动',
    layer: 'locomotion',
    scene: '3d',
    when: ['移动', '走', '前进', '后退', '平移', '摇杆', '走位', '转向'],
    tools: ['move_start', 'move_update', 'move_stop'],
    content: locomotionMoveHold,
    builtin: true,
  },
  {
    id: 'move-for',
    title: '定量移动',
    layer: 'locomotion',
    scene: '3d',
    when: ['走一段', '走远', '快走', '移动', '位移', '推'],
    tools: ['move_for', 'detect_stuck'],
    content: locomotionMoveFor,
    builtin: true,
  },
  {
    id: 'camera-turn',
    title: '转视角',
    layer: 'locomotion',
    scene: '3d',
    when: ['视角', '镜头', '转向', '环顾', '对准', '朝向'],
    tools: ['turn_camera', 'capture_screen'],
    content: locomotionCameraTurn,
    builtin: true,
  },
  {
    id: 'unstick',
    title: '脱困',
    layer: 'locomotion',
    scene: '3d',
    when: ['卡住', '撞墙', '卡墙', '走不动', '原地', '脱困'],
    tools: ['detect_stuck', 'move_for', 'turn_camera', 'recover_game'],
    content: locomotionUnstick,
    builtin: true,
  },
  {
    id: 'move-2d',
    title: '2D 移动',
    layer: 'locomotion',
    scene: '2d',
    when: ['走路', '地图', '点地面', '寻路', '移动'],
    tools: ['tap_screen', 'tap_and_verify'],
    content: locomotionMove2d,
    builtin: true,
  },

  // —— 动作层 ——
  {
    id: 'combo',
    title: '连招 / 边走边打',
    layer: 'action',
    scene: 'any',
    when: ['连招', '边跑边打', '边打', '同时', '攻击', '防守', '技能', '按键'],
    tools: ['keyboard_control'],
    content: actionCombo,
    builtin: true,
  },
  {
    id: 'press-hold',
    title: '点按与长按',
    layer: 'action',
    scene: 'any',
    when: ['长按', '按住', '蓄力', '持续按', '点按'],
    tools: ['keyboard_control', 'press_key'],
    content: actionPressHold,
    builtin: true,
  },
  {
    id: 'skill-priority',
    title: '技能优先级',
    layer: 'action',
    scene: '3d',
    when: ['技能循环', '冷却', '优先级', '输出', '奶', '打不动'],
    tools: ['keyboard_control', 'capture_screen'],
    content: actionSkillPriority,
    builtin: true,
  },

  // —— 编排层 ——
  {
    id: 'supervise',
    title: '慢环监督',
    layer: 'orchestration',
    scene: 'any',
    when: ['挂机', '盯着', '循环', '监督', '自动跑', '持续'],
    tools: ['read_run_status', 'evaluate_workflow', 'stop_workflow_run'],
    content: orchestrationSupervise,
    builtin: true,
  },
  {
    id: 'background-loop',
    title: '后台挂机',
    layer: 'orchestration',
    scene: 'any',
    when: ['挂机', '刷本', '连续点击', '循环', '后台'],
    tools: ['run_background_task', 'stop_background_task'],
    content: orchestrationBackgroundLoop,
    builtin: true,
  },

  // —— 校验层 ——
  {
    id: 'verify-change',
    title: '验证动作结果',
    layer: 'verification',
    scene: 'any',
    when: ['验证', '有没有变化', '成功了没', '动了没', '对比'],
    tools: ['capture_screen', 'detect_stuck'],
    content: verificationVerifyChange,
    builtin: true,
  },
  {
    id: 'detect-stuck',
    title: '卡死检测',
    layer: 'verification',
    scene: 'any',
    when: ['卡住', '没反应', '不动', '卡死'],
    tools: ['detect_stuck', 'recover_game'],
    content: verificationDetectStuck,
    builtin: true,
  },

  // —— 搭建层（2D 工作流自动化）——
  {
    id: 'workflow',
    title: '工作流搭建',
    layer: 'authoring',
    scene: 'any',
    when: ['工作流', '搭建', '步骤', '模块', '流程', '触发器', 'write_workflow', 'flow'],
    tools: ['read_workflow', 'write_workflow', 'create_workflow', 'start_workflow_run'],
    content: authoringWorkflow,
    builtin: true,
  },
  {
    id: 'template',
    title: '模板与识别器',
    layer: 'authoring',
    scene: 'any',
    when: ['模板', '识别器', '录制', '截图', '识别', '阈值', 'template', 'recognizer'],
    tools: ['create_template', 'analyze_screen'],
    content: authoringTemplate,
    builtin: true,
  },
  {
    id: 'game-adaptation',
    title: '游戏适配',
    layer: 'authoring',
    scene: 'any',
    when: ['游戏', '适配', '包名', '档案', '分辨率', 'profile', '游戏档案'],
    tools: ['read_game_profile', 'save_game_profile', 'use_game_profile'],
    content: authoringGameAdaptation,
    builtin: true,
  },
  {
    id: 'troubleshooting',
    title: '故障排查',
    layer: 'authoring',
    scene: 'any',
    when: ['失败', '卡住', '报错', '没反应', '恢复', '超时', '调试', 'debug', 'error'],
    tools: ['read_run_status', 'detect_stuck', 'recover_game'],
    content: authoringTroubleshooting,
    builtin: true,
  },
];

/** 场景兼容：unknown 时全给，具体场景时只给同场景 + 通用。 */
export function sceneAllows(skill: AgentSkill, scene: Scene): boolean {
  return scene === 'unknown' || skill.scene === 'any' || skill.scene === scene;
}

export function loadCustomSkills(): AgentSkill[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter(
        (item): item is AgentSkill =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as AgentSkill).id === 'string' &&
          typeof (item as AgentSkill).title === 'string' &&
          typeof (item as AgentSkill).content === 'string',
      )
      .map((item) => ({
        ...item,
        builtin: false,
        layer: item.layer ?? 'authoring',
        scene: item.scene ?? 'any',
        // 旧版本自定义技能只存了 keywords，这里兼容成 when。
        when: item.when ?? (item as unknown as { keywords?: string[] }).keywords ?? [],
        tools: item.tools ?? [],
      }));
  } catch {
    return [];
  }
}

export function saveCustomSkills(skills: readonly AgentSkill[]): void {
  try {
    window.localStorage.setItem(CUSTOM_KEY, JSON.stringify(skills));
  } catch {
    // 存不下不影响当前会话
  }
}

export function allSkills(): AgentSkill[] {
  return [...BUILTIN_SKILLS, ...loadCustomSkills()];
}

/**
 * 按场景 + 关键词选技能：先过滤场景，再按 `when`/`tools` 命中数排序，取前 limit 个。
 * 关键词全不命中时返回空数组（不要为了凑数塞不相关技能）。
 */
export function selectSkills(query: string, scene: Scene = 'unknown', limit = 3): AgentSkill[] {
  const text = (query || '').toLowerCase();
  if (!text.trim()) {
    return [];
  }
  return allSkills()
    .filter((skill) => sceneAllows(skill, scene))
    .map((skill) => ({
      skill,
      score: [...skill.when, ...skill.tools].reduce(
        (total, keyword) => (text.includes(keyword.toLowerCase()) ? total + 1 : total),
        0,
      ),
    }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.skill);
}

/** 当前场景下可用的技能目录（每轮注入，模型据此知道有哪些能力、什么时候用）。 */
export function skillCatalog(scene: Scene = 'unknown'): string {
  return allSkills()
    .filter((skill) => sceneAllows(skill, scene))
    .map(
      (skill) =>
        `- ${skill.title}（${LAYER_LABELS[skill.layer]}·${SCENE_LABELS[skill.scene]}）：` +
        `${skill.when.slice(0, 4).join('/')} → ${skill.tools.slice(0, 4).join(', ')}`,
    )
    .join('\n');
}

/** 命中的技能正文；没命中返回空串。 */
export function skillPrompt(query: string, scene: Scene = 'unknown'): string {
  const skills = selectSkills(query, scene);
  if (skills.length === 0) {
    return '';
  }
  return [
    '【已按任务加载技能】',
    ...skills.map(
      (skill) =>
        `## ${skill.title}（${LAYER_LABELS[skill.layer]}·${SCENE_LABELS[skill.scene]}）\n${skill.content.trim()}`,
    ),
  ].join('\n\n');
}
