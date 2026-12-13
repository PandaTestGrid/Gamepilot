import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { SegmentationConfig } from './use-segmentation-preview';
import { getNavigationCategories, PURPOSES, type NavigationPurpose } from './segmentation-categories';
import { VIEWPORT_TOOL_BUTTON } from '@/layout/shell/viewport-tool-style';
const field = 'h-6 min-w-0 border border-line bg-canvas px-1 text-badge text-fg outline-none focus:border-brand';

export function SegmentationCategoryRows({ config, onChange }: { config: SegmentationConfig; onChange: (config: SegmentationConfig) => void }) {
  const categories = getNavigationCategories(config);
  const [newName, setNewName] = useState('');
  const [manage, setManage] = useState(false);
  const update = (id: string, purpose: NavigationPurpose) => onChange({ ...config, categories: categories.map(item => item.id === id ? { ...item, purpose } : item) });
  return <>
    {config.textPrompts.map((prompt, index) => <div key={index} className="space-y-1 border-t border-line pt-2">
      <div className="flex gap-1">
        <select aria-label={`目标类别 ${index + 1}`} className={`${field} w-20`} value={prompt.label} onChange={event => onChange({ ...config, categories, textPrompts: config.textPrompts.map((item, i) => i === index ? { ...item, label: event.target.value } : item) })}><option value="">选择类别</option>{categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <input aria-label={`文字提示 ${index + 1}`} placeholder="模型提示词" className={`${field} flex-1`} value={prompt.text} onChange={event => onChange({ ...config, categories, textPrompts: config.textPrompts.map((item, i) => i === index ? { ...item, text: event.target.value } : item) })} />
        <button type="button" aria-label={`删除目标 ${index + 1}`} disabled={config.textPrompts.length === 1} className={VIEWPORT_TOOL_BUTTON} onClick={() => onChange({ ...config, categories, textPrompts: config.textPrompts.filter((_, i) => i !== index) })}><Trash2 aria-hidden="true" /></button>
      </div>
      <select aria-label={`规划用途 ${index + 1}`} disabled={!prompt.label} className={`${field} w-full`} value={categories.find(item => item.id === prompt.label)?.purpose ?? 'ignore'} onChange={event => update(prompt.label, event.target.value as NavigationPurpose)}>{PURPOSES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
    </div>)}
    <button type="button" aria-expanded={manage} className="text-brand" onClick={() => setManage(value => !value)}>管理类别</button>
    {manage && <div className="space-y-1 border-t border-line pt-2">
      {categories.map(item => <div key={item.id} className="flex gap-1"><input aria-label={`类别名称 ${item.id}`} className={`${field} flex-1`} value={item.name} onChange={event => { if (event.target.value.trim()) onChange({ ...config, categories: categories.map(category => category.id === item.id ? { ...category, name: event.target.value } : category) }); }} /><select aria-label={`类别用途 ${item.id}`} className={`${field} w-24`} value={item.purpose} onChange={event => update(item.id, event.target.value as NavigationPurpose)}>{PURPOSES.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select><button type="button" aria-label={`删除类别 ${item.name}`} disabled={config.examples.some(example => example.label === item.id) || config.textPrompts.some(prompt => prompt.label === item.id)} className={VIEWPORT_TOOL_BUTTON} onClick={() => onChange({ ...config, categories: categories.filter(category => category.id !== item.id) })}><Trash2 aria-hidden="true" /></button></div>)}
      <div className="flex gap-1"><input aria-label="新类别名称" placeholder="类别名称" className={`${field} flex-1`} value={newName} onChange={event => setNewName(event.target.value)} /><button type="button" aria-label="新增类别" disabled={!newName.trim()} className={VIEWPORT_TOOL_BUTTON} onClick={() => { onChange({ ...config, categories: [...categories, { id: `nav-${crypto.randomUUID()}`, name: newName.trim(), purpose: 'ignore' }] }); setNewName(''); }}><Plus aria-hidden="true" /></button></div>
    </div>}
  </>;
}
