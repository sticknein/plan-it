const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['dist/**', 'node_modules/**', 'renderer/vendor/**'] },
  js.configs.recommended,
  {
    files: ['*.js', 'test/**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node }
  },
  {
    files: ['renderer/**/*.js'],
    languageOptions: { sourceType: 'module', globals: globals.browser }
  },
  {
    rules: {
      // `catch { /* reason */ }` is how this codebase says "ignore on purpose"
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }]
    }
  }
];
