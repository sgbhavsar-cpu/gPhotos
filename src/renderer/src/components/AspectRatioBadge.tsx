import React from 'react';
import { classifyAspect } from './aspectRatio';

/** Hover badge: a frame drawn at the photo's real proportions, plus the name of the nearest standard shape. */
export const AspectRatioBadge: React.FC<{ width: number; height: number }> = ({ width, height }) => {
  const shape = classifyAspect(width, height);
  if (!shape) return null;
  // Fit the frame in a 16x14 box. ponytail: very long panoramas are clamped to 3.2:1 so the icon stays visible.
  const r = Math.min(3.2, Math.max(1 / 3.2, width / height));
  const w = r >= 16 / 14 ? 16 : 14 * r;
  const h = r >= 16 / 14 ? 16 / r : 14;
  return (
    <span
      title={`${shape.name} · ${width} × ${height}`}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0,
        fontSize: '11px', fontWeight: 600, padding: '2px 7px', borderRadius: 'var(--radius-full)',
        backgroundColor: 'rgba(15, 23, 42, 0.75)', backdropFilter: 'blur(6px)', color: 'white',
      }}
    >
      <svg width="18" height="16" viewBox="0 0 18 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x={(18 - w) / 2} y={(16 - h) / 2} width={w} height={h} rx="1.2" />
        {/* Panorama: a horizon line sets it apart from an ordinary wide frame */}
        {shape.panorama && width > height && (
          <path d={`M${(18 - w) / 2 + 2} ${8 + h / 6}l${w / 4} ${-h / 3} ${w / 5} ${h / 4} ${w / 6} ${-h / 6}`} strokeWidth="1" />
        )}
      </svg>
      {shape.name}
    </span>
  );
};
