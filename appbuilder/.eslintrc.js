module.exports = {
  root: true,
  extends: 'airbnb-base',
  env: { node: true, es2022: true },
  parserOptions: { ecmaVersion: 2022, sourceType: 'script' },
  rules: {
    'linebreak-style': ['error', 'unix'],
    'no-param-reassign': [2, { props: false }],
    'max-len': ['error', { code: 140, ignoreStrings: true, ignoreTemplateLiterals: true }],
  },
  overrides: [{ files: ['test/**'], env: { node: true }, rules: { 'import/no-extraneous-dependencies': 'off' } }],
};
