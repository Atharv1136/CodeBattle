import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { CheckCircle2, Trophy, Radio } from 'lucide-react';

const FULL_CODE = `function secondLargest(nums) {\n  const u = [...new Set(nums)]\n    .sort((a, b) => b - a);\n  return u.length > 1 ? u[1] : null;\n}`;

export function MiniRoomDemo() {
  const [reduced, setReduced] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const listener = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', listener);
    return () => mq.removeEventListener('change', listener);
  }, []);

  useEffect(() => {
    if (reduced) {
      setTick(75);
      return;
    }
    const id = window.setInterval(() => {
      setTick((t) => (t + 1) % 80); // 8s loop @ 100ms steps
    }, 100);
    return () => window.clearInterval(id);
  }, [reduced]);

  const typingProgress = reduced ? 1 : Math.min(1, tick / 36);
  const visibleCode = FULL_CODE.slice(0, Math.floor(FULL_CODE.length * typingProgress));
  const testsDone = reduced ? 3 : tick < 40 ? 0 : tick < 46 ? 1 : tick < 52 ? 2 : 3;
  const promoted = reduced || tick >= 56;

  const rows = promoted
    ? [
        { name: 'Aarav K.', pts: 100, tag: '1st solve' },
        { name: 'Diya M.', pts: 70, tag: '' },
        { name: 'Rohan S.', pts: 50, tag: '' },
      ]
    : [
        { name: 'Diya M.', pts: 70, tag: '' },
        { name: 'Aarav K.', pts: 50, tag: '' },
        { name: 'Rohan S.', pts: 50, tag: '' },
      ];

  return (
    <div className="glass p-4 sm:p-5 w-full max-w-md mx-auto">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 text-xs font-mono text-live">
          <Radio size={14} />
          <span>ROOM K7M2P9</span>
        </div>
        <span className="text-xs font-mono tabular-nums text-muted">14:22</span>
      </div>

      {/* Solid surface behind code as required by UI_DESIGN */}
      <div className="bg-[#0e1528] border border-border rounded-card p-3.5 mb-3">
        <pre className="font-mono text-xs leading-relaxed text-text overflow-x-hidden whitespace-pre-wrap min-h-[96px]">
          {visibleCode}
          {!reduced && tick < 38 && <span className="inline-block w-1.5 h-3.5 bg-live align-middle ml-0.5" />}
        </pre>
      </div>

      <div className="flex items-center gap-2 mb-3">
        {[1, 2, 3].map((n) => {
          const passed = n <= testsDone;
          return (
            <div
              key={n}
              className={`flex-1 flex items-center justify-center gap-1 py-1.5 rounded-input text-xs font-mono border transition-colors ${
                passed
                  ? 'bg-pass/15 border-pass/40 text-pass'
                  : 'bg-surface-2/80 border-border text-muted'
              }`}
            >
              <CheckCircle2 size={12} />
              <span>T{n}</span>
            </div>
          );
        })}
      </div>

      <div className="space-y-1.5">
        {rows.map((r, idx) => (
          <motion.div
            key={r.name}
            layout
            transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}
            className={`flex items-center justify-between px-3 py-2 rounded-input border text-xs ${
              idx === 0
                ? 'bg-primary/15 border-primary/40 text-text'
                : 'bg-surface/90 border-border text-muted'
            }`}
          >
            <div className="flex items-center gap-2 font-medium">
              <span className="font-mono tabular-nums w-4">{idx + 1}</span>
              <span>{r.name}</span>
              {r.tag && (
                <span className="inline-flex items-center gap-1 text-[10px] text-live font-mono">
                  <Trophy size={10} /> {r.tag}
                </span>
              )}
            </div>
            <span className="font-mono tabular-nums font-semibold text-text">{r.pts} pts</span>
          </motion.div>
        ))}
      </div>
    </div>
  );
}
