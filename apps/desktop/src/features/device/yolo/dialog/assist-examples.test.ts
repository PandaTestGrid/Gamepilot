import { expect, it } from 'vitest';

import { MAX_ASSIST_EXAMPLES_PER_LABEL, assistExamples, capExamplesPerLabel, templateExampleMarks } from './assist-examples';
import type { ExampleMark } from './types';

const example = (id: string, label: string, sample: boolean, enabled = true): ExampleMark => ({
  id,
  rect: [0, 0, 0.2, 0.2],
  label,
  enabled,
  color: '#fff',
  image: 'data:image/png;base64,AA',
  width: 100,
  height: 100,
  sample,
});

const mark = (label: string, offset: number, image = 'data:image/png;base64,AA') => ({
  rect: [offset, 0.1, 0.2, 0.2] as const,
  label,
  image,
});

it('每个类别最多保留少量示例，超出部分丢弃', () => {
  const marks = Array.from({ length: 40 }, (_item, index) => mark('enemy', index / 100));
  expect(capExamplesPerLabel(marks)).toHaveLength(MAX_ASSIST_EXAMPLES_PER_LABEL);
});

it('裁剪按类别各自计数，一个类别挤不掉另一个类别', () => {
  const marks = [
    ...Array.from({ length: 20 }, (_item, index) => mark('enemy', index / 100)),
    ...Array.from({ length: 20 }, (_item, index) => mark('friend', index / 100)),
  ];
  const labels = capExamplesPerLabel(marks).map((item) => item.label);
  expect(labels.filter((label) => label === 'enemy')).toHaveLength(MAX_ASSIST_EXAMPLES_PER_LABEL);
  expect(labels.filter((label) => label === 'friend')).toHaveLength(MAX_ASSIST_EXAMPLES_PER_LABEL);
});

it('示例图只在变化时上传：不需要图时只传框', () => {
  const marks = [mark('enemy', 0.1), mark('enemy', 0.2)];
  expect(assistExamples(marks, false).every((item) => !('image' in item))).toBe(true);
  expect(assistExamples(marks, true).every((item) => item.image === 'data:image/png;base64,AA')).toBe(true);
});

it('有样本的类别只认样本：样本全关掉，该类别的标注也不再当模板', () => {
  const marks = [
    example('s1', 'fox', true),
    example('a1', 'fox', false), // 有样本的类别：标注不参与
    example('s2', 'bear', true, false), // 样本被关掉
    example('a2', 'bear', false), // 所以这一类不再参与（否则关了样本还照样检测）
    example('a3', 'boss', false), // 一个样本都没有的类别：退回用标注
    example('a4', 'ghost', false, false), // 关掉的标注
  ];
  expect(templateExampleMarks(marks).map((item) => item.id)).toEqual(['s1', 'a3']);
});
