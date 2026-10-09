import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/.turbo/**',
      '**/coverage/**',
      '**/vite.config.ts',
      '**/*.config.js',
      '**/*.config.ts',
      'eslint.config.js',
      // Standalone Node ops scripts live outside the typed workspace projects.
      'scripts/**',
      // Benchmark task material (briefs, workspace snapshots, hidden acceptance fixtures) is data
      // the harness loads, not workspace code, so it belongs to no tsconfig.
      'benchmark/tasks/**',
      // The authoring templates are the same kind of material: a starting point to copy into tasks/.
      'benchmark/templates/**',
    ],
  },
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
);
