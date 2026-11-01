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
      // The calibration corner is the same kind of material: a task the harness loads through the same
      // loader, deliberately outside tasks/ so no split, checksum or freeze marker can see it.
      'benchmark/calibration/**',
      // The authoring templates are the same kind of material: a starting point to copy into tasks/.
      'benchmark/templates/**',
      // The acceptance image's own material. It is built and run inside a container, not compiled by
      // any workspace tsconfig, so it belongs to no project the linter can type.
      'benchmark/acceptance/**',
      // Live-run output: the workspaces and score directories a run writes. They are throwaway
      // results, not repository code, and they belong to no tsconfig.
      'benchmark/.out/**',
      // User-authorized live-run evidence: the harness script and the generated run workspaces.
      // They are recorded results, not repository code, and belong to no tsconfig project.
      '.audit-*/**',
      '.audit-*.mjs',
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
