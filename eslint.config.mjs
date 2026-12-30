import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default [
  { ignores: ['dist/**','node_modules/**','.tmp/**','artifacts/**','coverage/**','test-results/**'] },
  { ...js.configs.recommended, files: ['**/*.mjs','**/*.cjs'] },
  ...tseslint.configs.recommended.map(config=>({...config,files:['src/**/*.ts','tests/types/**/*.ts','tests/consumer/**/*.ts','tests/consumer/**/*.cts']})),
  {
    files: ['**/*.mjs','**/*.cjs','src/**/*.ts','tests/types/**/*.ts','tests/consumer/**/*.ts','tests/consumer/**/*.cts'],
    languageOptions: { globals: globals.node },
    rules: { 'no-empty': ['error',{allowEmptyCatch:true}] },
  },
  {
    files: ['src/**/*.ts','tests/types/**/*.ts','tests/consumer/**/*.ts','tests/consumer/**/*.cts'],
    rules: { '@typescript-eslint/no-unused-vars': ['error',{argsIgnorePattern:'^_',varsIgnorePattern:'^_'}] },
  },
  {
    files: ['**/*.mjs','**/*.cjs'],
    rules: { 'no-unused-vars': ['error',{argsIgnorePattern:'^_',varsIgnorePattern:'^_'}] },
  },
  {
    files: ['tests/consumer/**/*.cts'],
    rules: { '@typescript-eslint/no-require-imports': ['error', { allowAsImport: true }] },
  },
];
