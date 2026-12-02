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
      // The held-out set H is the same kind of material, kept in its own corpus root.
      'benchmark/heldout/**',
      // The semester corpus and its generators: task material the harness loads (data), and standalone
      // Node ops scripts that live outside the typed workspace projects, like `scripts/**`.
      'benchmark/semester/tasks/**',
      'benchmark/semester/*.mjs',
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
      // A live run launched into benchmark/results writes the same workspaces/scores under runs/.
      'benchmark/results/**/runs/**',
      // Run output is data, including the ops scripts a run dropped beside its records. ESLint does not
      // read .gitignore, so without this a local results directory that is not committed breaks `pnpm
      // lint` on this machine and nowhere else ("was not found by the project service").
      'benchmark/results/**',
      // Evidence captured from real runs: model-authored prototype files, build contexts and logs.
      // They are recorded artifacts, not workspace code, and belong to no tsconfig.
      'docs/evidence/**',
      // The final deliverable is a packaged copy of this tree, artifacts included; it is data, not
      // workspace code, and linting it would scan a second copy of every dependency.
      'FINAL/**',
      'deliverable/**',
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
  {
    files: ['apps/control-ui/**/*.test.ts', 'apps/control-ui/**/*.test.tsx'],
    rules: {
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/no-unnecessary-type-assertion': 'off',
    },
  },
);
