import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default [
  { ignores: ['dist/**','node_modules/**','.tmp/**','artifacts/**','coverage/**','test-results/**'] },
  { ...js.configs.recommended, files: ['**/*.mjs'] },
  ...tseslint.configs.recommended.map(config=>({...config,files:['src/**/*.ts','tests/types/**/*.ts','tests/consumer/**/*.ts']})),
  {
    files: ['**/*.mjs','src/**/*.ts','tests/types/**/*.ts','tests/consumer/**/*.ts'],
    languageOptions: { globals: globals.node },
    rules: { 'no-empty': ['error',{allowEmptyCatch:true}] },
  },
  {
    files: ['src/**/*.ts','tests/types/**/*.ts','tests/consumer/**/*.ts'],
    rules: { '@typescript-eslint/no-unused-vars': ['error',{argsIgnorePattern:'^_',varsIgnorePattern:'^_'}] },
  },
  {
    files: ['**/*.mjs'],
    rules: { 'no-unused-vars': ['error',{argsIgnorePattern:'^_',varsIgnorePattern:'^_'}] },
  },
];
