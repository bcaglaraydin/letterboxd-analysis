import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import tseslint from 'typescript-eslint';
import importPlugin from 'eslint-plugin-import';
import eslintConfigPrettier from 'eslint-config-prettier';
import prettierPlugin from 'eslint-plugin-prettier';

const eslintConfig = [
  {
    ignores: [
      '**/.next/**',
      '**/out/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/playwright-report-*/**',
      '**/playwright-artifacts/**',
      '**/test-results/**',
    ],
  },

  ...nextCoreWebVitals,

  ...tseslint.configs.recommended,

  // Disable ESLint rules that conflict with Prettier
  eslintConfigPrettier,

  {
    plugins: {
      import: importPlugin,
      prettier: prettierPlugin,
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      'import/no-unresolved': 'error',
      'prettier/prettier': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
    settings: {
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
          project: './tsconfig.json',
        },
        node: true,
      },
    },
  },
];

export default eslintConfig;
