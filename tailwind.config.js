/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        base: '#0d0d0f',
        panel: '#111114',
        card: '#141417',
        elevated: '#1a1a1e',
        line: '#26262b',
        muted: '#8a8a93',
        dim: '#5c5c66',
        accent: { DEFAULT: '#2563eb', hover: '#3b82f6', soft: 'rgba(37,99,235,0.14)' }
      },
      fontFamily: {
        sans: ['Inter', 'Segoe UI', 'system-ui', 'sans-serif'],
        mono: ['Consolas', 'JetBrains Mono', 'ui-monospace', 'monospace']
      },
      boxShadow: {
        glow: '0 0 0 1px rgba(37,99,235,0.55), 0 10px 30px -10px rgba(37,99,235,0.45)'
      }
    }
  },
  plugins: []
}
