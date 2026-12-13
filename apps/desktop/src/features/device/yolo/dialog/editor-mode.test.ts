import { describe, expect, it } from 'vitest';
import { datasetMarks } from './editor-mode';
import type { ExampleMark } from './types';

const sample: ExampleMark = {
  id: 'one',
  label: '目标',
  rect: [0, 0, 1, 1],
  enabled: true,
  color: '#fff',
  image: 'data:image/png;base64,abc',
  width: 100,
  height: 100,
  sample: true,
};

describe('dataset editor domain boundaries', () => {
  it('clones input marks and converts references into independent annotations', () => {
    const marks = datasetMarks([sample]);
    expect(marks[0]?.sample).toBe(false);
    expect(sample.sample).toBe(true);
    expect(marks[0]).not.toBe(sample);
    expect(marks[0]?.rect).not.toBe(sample.rect);
  });
});
