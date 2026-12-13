/** 设置 → Skills：查看内置技能，添加/删除自定义技能（按关键词自动注入）。 */
import { BookOpen, Plus, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { BUILTIN_SKILLS, LAYER_LABELS, SCENE_LABELS, loadCustomSkills, saveCustomSkills, type AgentSkill } from '@/lib/ai/skills';

export function SkillSettings(): ReactNode {
  const [custom, setCustom] = useState<AgentSkill[]>(() => loadCustomSkills());
  const [title, setTitle] = useState('');
  const [keywords, setKeywords] = useState('');
  const [content, setContent] = useState('');

  const add = (): void => {
    const name = title.trim();
    if (!name || !content.trim()) {
      return;
    }
    const next: AgentSkill[] = [
      ...custom,
      {
        id: `custom_${Date.now()}`,
        title: name,
        layer: 'authoring',
        scene: 'any',
        when: keywords
          .split(/[,，\s]+/)
          .map((item) => item.trim())
          .filter(Boolean),
        tools: [],
        content: content.trim(),
        builtin: false,
      },
    ];
    setCustom(next);
    saveCustomSkills(next);
    setTitle('');
    setKeywords('');
    setContent('');
  };

  const remove = (id: string): void => {
    const next = custom.filter((skill) => skill.id !== id);
    setCustom(next);
    saveCustomSkills(next);
  };

  return (
    <div className="space-y-2">
      <p className="text-[10px] leading-snug text-faint">
        内置技能按任务关键词自动加载；自定义技能会一起参与匹配。适合放游戏专属路线、按钮位置、注意事项。
      </p>

      <div className="space-y-1">
        {BUILTIN_SKILLS.map((skill) => (
          <div key={skill.id} className="flex items-center gap-2 rounded-sm border border-line/70 px-2 py-1">
            <BookOpen className="size-3 text-dim" />
            <span className="min-w-0 flex-1 truncate text-badge text-fg">{skill.title}</span>
            <span className="rounded-sm bg-raised px-1 text-[10px] text-faint">
              {LAYER_LABELS[skill.layer]}
            </span>
            <span className="rounded-sm bg-raised px-1 text-[10px] text-faint">
              {SCENE_LABELS[skill.scene]}
            </span>
          </div>
        ))}
        {custom.map((skill) => (
          <div key={skill.id} className="flex items-center gap-2 rounded-sm border border-line px-2 py-1">
            <BookOpen className="size-3 text-brand" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-badge text-fg">{skill.title}</p>
              <p className="truncate text-[10px] text-faint">{skill.when.join(' / ') || '无关键词'}</p>
            </div>
            <button
              type="button"
              aria-label={`删除技能 ${skill.title}`}
              onClick={() => remove(skill.id)}
              className="flex size-5 items-center justify-center rounded-sm text-faint hover:text-failed"
            >
              <Trash2 className="size-3" />
            </button>
          </div>
        ))}
      </div>

      <div className="space-y-1.5 rounded-sm border border-line p-2">
        <p className="text-badge font-medium text-fg">添加自定义技能</p>
        <input
          data-testid="skill-title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="标题（如：XX 游戏日常路线）"
          className="h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg placeholder:text-faint focus:border-brand focus:outline-none"
        />
        <input
          data-testid="skill-keywords"
          value={keywords}
          onChange={(event) => setKeywords(event.target.value)}
          placeholder="关键词（逗号/空格分隔，如：日常 路线 体力）"
          className="h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg placeholder:text-faint focus:border-brand focus:outline-none"
        />
        <textarea
          data-testid="skill-content"
          value={content}
          onChange={(event) => setContent(event.target.value)}
          rows={4}
          placeholder="技能内容（步骤、注意点、按钮位置…）"
          className="w-full resize-none rounded-sm border border-line bg-canvas px-1.5 py-1 text-badge text-fg placeholder:text-faint focus:border-brand focus:outline-none"
        />
        <button
          type="button"
          data-testid="skill-add"
          onClick={add}
          className="flex items-center gap-1 rounded-sm bg-brand px-2 py-1 text-[10px] text-[#0b0d12] hover:opacity-90"
        >
          <Plus className="size-3" />
          添加技能
        </button>
      </div>
    </div>
  );
}
