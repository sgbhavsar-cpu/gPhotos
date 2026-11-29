// Common photo/video shapes, long side : short side. Portrait versions are reported flipped (e.g. 9:16).
const STANDARD: Array<[number, number]> = [
  [1, 1], [5, 4], [4, 3], [3, 2], [16, 10], [16, 9], [19, 10], [2, 1], [21, 9],
];
/** How far (relative) a photo may be from a standard shape and still carry its name; crops and sensors are rarely exact. */
const TOLERANCE = 0.03;
/** At 2.4:1 and longer it is a panorama (21:9 cinema is 2.33, so it stays 21:9). */
const PANORAMA_FROM = 2.4;

export function classifyAspect(width?: number, height?: number): { name: string; panorama: boolean } | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const portrait = height > width;
  const ratio = portrait ? height / width : width / height;
  if (ratio >= PANORAMA_FROM) return { name: portrait ? 'Vertical pano' : 'Panorama', panorama: true };

  let best = STANDARD[0];
  for (const s of STANDARD) {
    if (Math.abs(ratio - s[0] / s[1]) < Math.abs(ratio - best[0] / best[1])) best = s;
  }
  const [a, b] = best;
  if (Math.abs(ratio / (a / b) - 1) <= TOLERANCE) {
    const name = a === b ? 'Square' : portrait ? `${b}:${a}` : `${a}:${b}`;
    return { name, panorama: false };
  }
  const odd = ratio.toFixed(2);
  return { name: portrait ? `1:${odd}` : `${odd}:1`, panorama: false };
}
