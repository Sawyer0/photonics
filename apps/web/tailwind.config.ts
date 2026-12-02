import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        surface: {
          canvas: 'var(--color-surface-canvas)',
          panel: 'var(--color-surface-panel)',
          elevated: 'var(--color-surface-elevated)',
          muted: 'var(--color-surface-muted)',
        },
        ink: {
          primary: 'var(--color-ink-primary)',
          secondary: 'var(--color-ink-secondary)',
          muted: 'var(--color-ink-muted)',
        },
        accent: {
          primary: 'var(--color-accent-primary)',
          hover: 'var(--color-accent-hover)',
          soft: 'var(--color-accent-soft)',
        },
        status: {
          active: 'var(--color-status-active)',
          locked: 'var(--color-status-locked)',
          hold: 'var(--color-status-hold)',
          booked: 'var(--color-status-booked)',
          danger: 'var(--color-status-danger)',
        },
      },
    },
  },
  plugins: [],
};

export default config;
