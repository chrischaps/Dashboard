import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// No shell strings, ever (DESIGN.md §5, #2). Subprocesses go through execa with an argument
// array, so nothing a repo, branch or prompt contains can be read as shell syntax.
// apps/signald/src/no-shell.test.ts proves each of these fires.
const NO_SHELL = 'Spawn subprocesses with execa(file, [args]) — never through a shell.';
export const noShellRules = {
  'no-restricted-imports': [
    'error',
    {
      paths: ['child_process', 'node:child_process'].map((name) => ({ name, message: NO_SHELL })),
    },
  ],
  'no-restricted-syntax': [
    'error',
    { selector: "Property[key.name='shell']:not([value.value=false])", message: NO_SHELL },
    { selector: 'CallExpression[callee.name=/^(exec|execSync)$/]', message: NO_SHELL },
    {
      selector:
        'CallExpression[callee.name=/^(execaCommand|execaCommandSync|parseCommandString)$/]',
      message: NO_SHELL,
    },
    { selector: "TaggedTemplateExpression[tag.name='$']", message: NO_SHELL },
    { selector: 'TaggedTemplateExpression[tag.name=/^execa(Sync)?$/]', message: NO_SHELL },
  ],
};

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['apps/signald/**/*.ts', 'packages/**/*.ts', '*.js'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    // The desktop shell's splash (#32), shown before the window goes to signald.
    files: ['apps/desktop/ui/*.js'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['docs/spikes/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  { files: ['**/*.{js,mjs,ts,tsx}'], rules: noShellRules },
  // A skill's scripts run from ~/.claude/skills, outside the workspace, where execa isn't
  // installed. They use execFile/execFileSync with an argument array; the syntax rules above
  // (no `shell`, no exec) still hold.
  {
    files: ['skills/**/*.{mjs,ts}'],
    languageOptions: { globals: globals.node },
    rules: { 'no-restricted-imports': 'off' },
  },
);
