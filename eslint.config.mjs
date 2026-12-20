import globals from 'globals';

export default [
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script', // the build concatenates the files into one script, not modules
      globals: { ...globals.browser }
    },
    rules: {
      eqeqeq: ['error', 'always'],
      'no-shadow': 'error',
      'no-use-before-define': ['error', { functions: false, classes: true, variables: true }],
      'one-var': ['error', 'never'],
      'no-empty': 'error',
      'prefer-const': 'error',
      'no-var': 'error',
      'no-unused-vars': ['error', { ignoreRestSiblings: true, caughtErrors: 'none' }],
      'max-len': ['error', { code: 100, ignoreUrls: true }],
      'no-undef': 'error'
    }
  }
];
