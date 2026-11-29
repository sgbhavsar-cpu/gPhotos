import { describe, it, expect } from 'vitest';
import { classifyAspect } from '../../src/renderer/src/components/aspectRatio';

describe('classifyAspect', () => {
  it('names common shapes in both directions', () => {
    const cases: Array<[number, number, string]> = [
      [3000, 3000, 'Square'], [4032, 3024, '4:3'], [3024, 4032, '3:4'], [6000, 4000, '3:2'],
      [1920, 1080, '16:9'], [1080, 1920, '9:16'], [3800, 2000, '19:10'], [2560, 1080, '21:9'],
      [12000, 3000, 'Panorama'], [1000, 4000, 'Vertical pano'], [1700, 1000, '1.70:1'],
    ];
    for (const [w, h, name] of cases) expect(classifyAspect(w, h)?.name, `${w}x${h}`).toBe(name);
  });
  it('returns null without dimensions', () => {
    expect(classifyAspect(undefined, 100)).toBeNull();
    expect(classifyAspect(0, 0)).toBeNull();
  });
});
