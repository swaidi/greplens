// Linter for the interface: rules that find real mistakes, not style preferences.
import hooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config({
  files: ["src/**/*.{ts,tsx}"],
  languageOptions: {
    parser: tseslint.parser,
    // type-aware linting, needed by no-floating-promises
    parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
  },
  plugins: { "@typescript-eslint": tseslint.plugin, "react-hooks": hooks },
  rules: {
    "react-hooks/rules-of-hooks": "error",
    "react-hooks/exhaustive-deps": "error",
    "@typescript-eslint/no-explicit-any": "error",
    // a promise left unhandled swallows its error; await it, void it, or .catch() it
    "@typescript-eslint/no-floating-promises": "error",
    eqeqeq: ["error", "smart"],
    "no-debugger": "error",
  },
});
