/** Skills：按场景 + 关键词路由，自定义技能兼容旧 keywords。 */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  allSkills,
  loadCustomSkills,
  saveCustomSkills,
  selectSkills,
  skillCatalog,
  skillPrompt,
} from '@/lib/ai/skills';

describe('Agent Skills 路由', () => {
  beforeEach(() => {
    window.localStorage.removeItem('gamepilot.agent-skills.v1');
  });

  it('按任务关键词命中对应层的技能', () => {
    expect(selectSkills('帮我搭一个工作流').map((skill) => skill.id)).toContain('workflow');
    expect(selectSkills('战斗时怎么防守').map((skill) => skill.id)).toContain('combo');
    expect(selectSkills('随便聊聊')).toHaveLength(0);
    expect(skillPrompt('随便聊聊')).toBe('');
  });

  it('按场景过滤：2D 不加载 3D 摇杆技能，3D 不加载点地寻路', () => {
    const move2d = selectSkills('角色怎么移动', '2d').map((skill) => skill.id);
    expect(move2d).toContain('move-2d');
    expect(move2d).not.toContain('move-hold');

    const move3d = selectSkills('角色怎么移动', '3d').map((skill) => skill.id);
    expect(move3d).toContain('move-hold');
    expect(move3d).not.toContain('move-2d');
  });

  it('未知场景给全量目录，判定后只给该场景 + 通用技能', () => {
    expect(skillCatalog('unknown')).toContain('持握移动');
    expect(skillCatalog('unknown')).toContain('2D 移动');
    expect(skillCatalog('3d')).not.toContain('2D 移动');
    expect(skillCatalog('3d')).toContain('持握移动');
  });

  it('自定义技能会持久化并参与匹配（旧 keywords 字段兼容）', () => {
    saveCustomSkills([
      {
        id: 'custom_1',
        title: 'XX 日常路线',
        layer: 'authoring',
        scene: 'any',
        when: ['日常', '体力'],
        tools: [],
        content: '先去主城领任务，再刷副本。',
        builtin: false,
      },
    ]);
    expect(loadCustomSkills()).toHaveLength(1);
    expect(allSkills().some((skill) => skill.title === 'XX 日常路线')).toBe(true);
    expect(skillPrompt('今天日常怎么刷')).toContain('先去主城领任务');
  });
});
