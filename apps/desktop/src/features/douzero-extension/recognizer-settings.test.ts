import { describe, expect, it } from 'vitest';
import { classifierProblem, defaultRecognizer, recognizerOf, sanitizeRecognizer } from './recognizer-settings';
import { sanitizeSettings } from './settings';

const classifier = {
  locatorModel: 'loc.pt',
  classifierModel: 'cls-1',
  minConfidence: 0.7,
  minMargin: 0.2,
  imgsz: 1280,
};

describe('recognizer settings', () => {
  it('has the documented default thresholds', () => {
    expect(defaultRecognizer()).toEqual({ minConfidence: 0.6, minMargin: 0.1, imgsz: 960 });
    expect(recognizerOf({})).toEqual(defaultRecognizer());
  });

  it('loads saved settings: legacy template fields are ignored, no recognizer key appears', () => {
    const loaded = sanitizeSettings({ groups: [{ id: 'x' }], regions: {}, templates: [{ id: 't' }], confidence: 0.9 });
    expect(loaded).not.toBeNull();
    expect(loaded).not.toHaveProperty('recognizer');
    expect(loaded).not.toHaveProperty('templates');
    expect(loaded).not.toHaveProperty('groups');
    expect(loaded).not.toHaveProperty('confidence');
  });

  it('round-trips a valid recognizer through sanitizeSettings', () => {
    const loaded = sanitizeSettings({ regions: {}, recognizer: classifier });
    expect(loaded?.recognizer).toEqual(classifier);
    expect(sanitizeSettings(JSON.parse(JSON.stringify(loaded)))?.recognizer).toEqual(classifier);
  });

  it.each([null, 'classifier', 7, [], true])('drops an invalid recognizer (%j) without voiding the settings', (bad) => {
    const loaded = sanitizeSettings({ regions: {}, recognizer: bad });
    expect(loaded).not.toBeNull();
    expect(loaded).not.toHaveProperty('recognizer');
  });

  it('sanitises each field and falls back to defaults', () => {
    expect(sanitizeRecognizer({})).toEqual(defaultRecognizer());
    expect(sanitizeRecognizer({ minConfidence: 0.1, minMargin: 0.9 })).toMatchObject({
      minConfidence: 0.5,
      minMargin: 0.5,
    });
    expect(sanitizeRecognizer({ minConfidence: 5, minMargin: -1 })).toMatchObject({
      minConfidence: 1,
      minMargin: 0,
    });
    expect(sanitizeRecognizer({ minConfidence: Number.NaN, minMargin: '0.2' })).toMatchObject({
      minConfidence: 0.6,
      minMargin: 0.1,
    });
    expect(sanitizeRecognizer({ imgsz: 480 })?.imgsz).toBe(960);
    expect(sanitizeRecognizer({ imgsz: '800' })?.imgsz).toBe(960);
    expect(sanitizeRecognizer({ imgsz: 800 })?.imgsz).toBe(800);
  });

  it('keeps only plain model names', () => {
    const clean = sanitizeRecognizer({ locatorModel: ' loc.pt ', classifierModel: 'cls-1' });
    expect(clean).toMatchObject({ locatorModel: 'loc.pt', classifierModel: 'cls-1' });
    for (const name of ['', '   ', '../x.pt', 'a/b', 'C:\\x', 'a:b', 7, null, 'x'.repeat(257)]) {
      const dirty = sanitizeRecognizer({ locatorModel: name, classifierModel: name });
      expect(dirty).not.toHaveProperty('locatorModel');
      expect(dirty).not.toHaveProperty('classifierModel');
    }
  });

  it('does not copy unknown or legacy keys', () => {
    expect(
      sanitizeRecognizer({ ...classifier, extra: 1, templates: [], mode: 'classifier', fallbackToTemplates: true }),
    ).toEqual(classifier);
  });

  it('reports which model is missing before recognition', () => {
    expect(classifierProblem({ recognizer: defaultRecognizer() })).toBe('请先选择定位器模型');
    expect(classifierProblem({ recognizer: { ...defaultRecognizer(), locatorModel: 'loc.pt' } })).toBe(
      '请先选择分类器模型',
    );
    expect(classifierProblem({ recognizer: sanitizeRecognizer(classifier) })).toBe('');
  });
});
