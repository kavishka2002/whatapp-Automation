/** @type {import('tailwindcss').Config} */
export default { content: ['./src/renderer/**/*.{ts,tsx}'], theme: { extend: { colors: { ink: '#17243B', emerald: { 50: '#edfaf5', 100: '#d5f4e7', 500: '#10a675', 600: '#07855e', 700: '#096c4e' } }, boxShadow: { card: '0 6px 24px rgba(25, 46, 72, .055)' } } }, plugins: [] }
