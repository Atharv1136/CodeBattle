export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatSolveTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export function formatValue(val: unknown): string {
  if (val === '__undefined' || val === undefined) return 'undefined';
  if (typeof val === 'string' && val.startsWith('__nonfinite:')) return val.slice('__nonfinite:'.length);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function formatViolationType(type: string): string {
  switch (type) {
    case 'tab_hidden':
      return 'Switched tab';
    case 'window_blur':
      return 'Left window';
    case 'fullscreen_exit':
      return 'Exited fullscreen';
    case 'page_leave':
      return 'Left / reloaded page';
    default:
      return type;
  }
}
