import type { Config } from 'tailwindcss';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: 'var(--cb-bg)',
        surface: 'var(--cb-surface)',
        'surface-2': 'var(--cb-surface-2)',
        border: 'var(--cb-border)',
        text: 'var(--cb-text)',
        muted: 'var(--cb-muted)',
        primary: 'var(--cb-primary)',
        'primary-soft': 'var(--cb-primary-soft)',
        live: 'var(--cb-live)',
        pass: 'var(--cb-pass)',
        fail: 'var(--cb-fail)',
        alert: 'var(--cb-alert)',
      },
      fontFamily: {
        display: ['"Space Grotesk"', 'Inter', 'sans-serif'],
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      borderRadius: {
        input: '8px',
        card: '14px',
        glass: '24px',
      },
    },
  },
  plugins: [],
} satisfies Config;
