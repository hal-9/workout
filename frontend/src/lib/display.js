export function prefersReducedMotion() {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

// Deutsche Dezimalschreibweise: 22.5 → „22,5"
export const fmtNum = (v) => String(Math.round((Number(v) || 0) * 100) / 100).replace('.', ',');
