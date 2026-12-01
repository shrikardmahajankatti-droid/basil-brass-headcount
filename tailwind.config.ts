import type { Config } from "tailwindcss";

/**
 * Basil & Brass design tokens: deep basil green (primary), brass (accent), neutral slate surfaces.
 * Spacing uses Tailwind's 4px grid in 8px steps (2, 4, 6, 8 …); cards are rounded-2xl with soft shadows.
 */
const config: Config = {
  content: ["./app/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        basil: {
          50: "#f1f7f2",
          100: "#dcebdf",
          200: "#b9d6bf",
          300: "#8fbb98",
          400: "#5f9a6c",
          500: "#3f7d4c",
          600: "#2f6a3c",
          700: "#265532",
          800: "#1f4429",
          900: "#163120",
        },
        brass: {
          50: "#fbf6ec",
          100: "#f4e7c9",
          200: "#e9cf93",
          300: "#ddb45e",
          400: "#c99a3a",
          500: "#a07a3c",
          600: "#86642f",
          700: "#6b4f26",
        },
      },
      fontFamily: {
        sans: ["ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "Inter", "Roboto", "Helvetica Neue", "Arial", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Monaco", "Consolas", "monospace"],
      },
      boxShadow: {
        soft: "0 1px 2px rgb(15 23 42 / 0.04), 0 4px 16px -4px rgb(15 23 42 / 0.08)",
        lift: "0 2px 4px rgb(15 23 42 / 0.06), 0 12px 32px -8px rgb(15 23 42 / 0.16)",
      },
      keyframes: {
        "drawer-in": { from: { transform: "translateX(100%)" }, to: { transform: "translateX(0)" } },
        "fade-in": { from: { opacity: "0" }, to: { opacity: "1" } },
      },
      animation: {
        "drawer-in": "drawer-in 200ms ease-out",
        "fade-in": "fade-in 150ms ease-out",
      },
    },
  },
  plugins: [],
};
export default config;
