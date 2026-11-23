/** @type {import("tailwindcss").Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        // Internal portal uses a slate/indigo palette distinct from the
        // customer-facing brand blue, making it immediately obvious which
        // portal is open.
        internal: {
          50:  "#f8fafc",
          100: "#f1f5f9",
          500: "#6366f1",
          600: "#4f46e5",
          700: "#4338ca",
          900: "#1e1b4b",
        },
      },
    },
  },
  plugins: [],
};
