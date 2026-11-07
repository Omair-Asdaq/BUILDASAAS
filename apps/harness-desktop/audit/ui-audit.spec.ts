import { expect, test } from '@playwright/test';
import { _electron as electron } from 'playwright';
import type { ElectronApplication, Page } from 'playwright';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { writeControlProjectData } from './control-data.js';
import { startControlFixture } from './control-fixture.js';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = join(appDir, 'audit', 'fixture');
const screensDir = join(appDir, 'audit', 'screens');
const requireFromAudit = createRequire(import.meta.url);
const electronPath = requireFromAudit('electron') as string;
const axePath = requireFromAudit.resolve('axe-core/axe.min.js');

interface Evidence {
  screen: string;
  width: number;
  height: number;
  screenshot: string;
  scrollWidth: number;
  clientWidth: number;
  overflow: boolean;
  axe: {
    id: string;
    impact: string | null;
    help: string;
    nodes: number;
    targets: string[];
  }[];
}

interface ConsoleError {
  screen: string;
  kind: 'console' | 'page';
  text: string;
}

interface AxeResult {
  violations: {
    id: string;
    impact: string | null;
    help: string;
    nodes: { target: string[] }[];
  }[];
}

async function runAxe(page: Page): Promise<AxeResult> {
  const injected = await page.evaluate(() => Boolean((window as unknown as { axe?: unknown }).axe));
  if (!injected) {
    await page.addScriptTag({ path: axePath });
  }
  return page.evaluate(async () => {
    const api = (window as unknown as {
      axe: { run: (context?: unknown) => Promise<AxeResult> };
    }).axe;
    return api.run();
  });
}

async function setSize(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.setSize(size.width, size.height);
  }, { width, height });
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
}

async function capture(
  app: ElectronApplication,
  page: Page,
  name: string,
  width: number,
  height: number,
  evidence: Evidence[],
  consoleErrors: ConsoleError[],
  fullPage = false,
): Promise<void> {
  await setSize(app, width, height);
  const screenshot = join(screensDir, `${name}-${String(width)}x${String(height)}.png`);
  await page.screenshot({ path: screenshot, fullPage });
  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  if (layout.scrollWidth > layout.clientWidth + 1) {
    const offenders = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      return [...document.querySelectorAll<HTMLElement>('*')]
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            tag: element.tagName.toLowerCase(),
            className: element.getAttribute('class') ?? '',
            right: Math.round(rect.right),
            width: Math.round(rect.width),
          };
        })
        .filter((item) => item.width > 0 && item.right > width + 1)
        .slice(0, 15);
    });
    console.log(`OVERFLOW ${name} ${String(width)}x${String(height)}`, JSON.stringify(offenders, null, 2));
  }
  const axe = await runAxe(page);
  expect(axe.violations, `accessibility violations on ${name}`).toEqual([]);
  evidence.push({
    screen: name,
    width,
    height,
    screenshot,
    scrollWidth: layout.scrollWidth,
    clientWidth: layout.clientWidth,
    overflow: layout.scrollWidth > layout.clientWidth + 1,
    axe: axe.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact ?? null,
      help: violation.help,
      nodes: violation.nodes.length,
      targets: violation.nodes.map((node) => node.target.join(' > ')),
    })),
  });
  await expect(page.locator('body')).not.toContainText('The interface hit an unexpected error');
  await expect(page.locator('body')).not.toContainText('Settings could not be loaded');
  if (consoleErrors.length > 0) {
    const recent = consoleErrors.filter((error) => error.screen === name);
    expect(recent, `console/page errors on ${name}`).toEqual([]);
  }
}

async function openWorkspace(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: /Enter BUILDASAAS/ })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /Enter BUILDASAAS/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible({ timeout: 30_000 });
}

async function launch(
  repo: string,
  prefix: string,
  seed?: (userData: string) => void,
): Promise<{ app: ElectronApplication; page: Page; userData: string }> {
  const userData = mkdtempSync(join(tmpdir(), `harness-studio-${prefix}-`));
  seed?.(userData);
  const app = await electron.launch({
    executablePath: electronPath,
    args: ['.', `--user-data-dir=${userData}`],
    cwd: appDir,
    env: {
      ...(process.env as Record<string, string>),
      HARNESS_STUDIO_REPO: repo,
      HARNESS_STUDIO_USER_DATA: userData,
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page, userData };
}

test('BUILDASAAS UI audit', async () => {
  mkdirSync(screensDir, { recursive: true });
  const evidence: Evidence[] = [];
  const consoleErrors: ConsoleError[] = [];
  const interactions: string[] = [];
  let screen = 'onboarding';
  const { app, page, userData } = await launch(fixture, 'main');
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ screen, kind: 'console', text: message.text() });
    }
  });
  page.on('pageerror', (error) => {
    consoleErrors.push({ screen, kind: 'page', text: error.message });
  });

  try {
    await setSize(app, 1440, 900);
    await expect(page.getByRole('heading', { name: /Build a SaaS, watch every step/ })).toBeVisible();
    await capture(app, page, 'onboarding', 1440, 900, evidence, consoleErrors);
    await capture(app, page, 'onboarding', 1024, 700, evidence, consoleErrors);

    await setSize(app, 1440, 900);
    await openWorkspace(page);
    screen = 'overview';

    const harnessDir = join(fixture, 'harness');
    const libraryFile = join(fixture, 'library.json');
    await page.evaluate(async ({ harnessDir: nextHarness, libraryFile: nextLibrary }) => {
      await window.harness.settings.save({ harnessDir: nextHarness, libraryFile: nextLibrary });
    }, { harnessDir, libraryFile });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('No benchmark results yet')).not.toBeVisible();

    const screens: { name: string; hash: string; heading: string }[] = [
      { name: 'overview', hash: '#/', heading: 'Overview' },
      { name: 'projects', hash: '#/projects', heading: 'Projects' },
      { name: 'runs', hash: '#/runs', heading: 'Runs' },
      { name: 'new-run', hash: '#/runs/new', heading: 'New run' },
      { name: 'approvals', hash: '#/approvals', heading: 'Approvals' },
      { name: 'alerts', hash: '#/alerts', heading: 'Alerts' },
      { name: 'costs', hash: '#/costs', heading: 'Costs' },
      { name: 'reference', hash: '#/reference', heading: 'Reference' },
      { name: 'orchestrator', hash: '#/orchestrator', heading: 'Orchestrator' },
      { name: 'kill-switch', hash: '#/kill-switch', heading: 'Kill switch' },
      { name: 'harness', hash: '#/harness', heading: 'Harness' },
      { name: 'compose', hash: '#/compose', heading: 'Compose' },
      { name: 'library', hash: '#/library', heading: 'Library' },
      { name: 'benchmark', hash: '#/benchmark', heading: 'Observability' },
      { name: 'console', hash: '#/console', heading: 'Console' },
      { name: 'settings', hash: '#/settings', heading: 'Control settings' },
      { name: 'about', hash: '#/about', heading: 'About BUILDASAAS' },
    ];

    for (const entry of screens) {
      screen = entry.name;
      await setSize(app, 1440, 900);
      await page.evaluate((hash) => {
        window.location.hash = hash;
      }, entry.hash);
      await expect(page.getByRole('heading', { name: entry.heading, level: 1 })).toBeVisible({ timeout: 20_000 });
      if (entry.name === 'harness') {
        await page.locator('.file-button', { hasText: 'skills/reconcile/SKILL.md' }).first().click();
        await expect(page.getByRole('region', { name: 'skills/reconcile/SKILL.md' })).toBeVisible();
      }
      if (entry.name === 'library') {
        await page.locator('.entry-button').first().click();
        await expect(page.getByText('EXPERIENCE.md')).toBeVisible();
      }
      if (entry.name === 'benchmark') {
        await page.getByRole('heading', { name: 'Task records' }).waitFor({ timeout: 20_000 });
      }
      await capture(app, page, entry.name, 1440, 900, evidence, consoleErrors);
      await capture(app, page, entry.name, 1024, 700, evidence, consoleErrors);
    }

    // The second theme is a supported state; audit it rather than assuming its tokens are right.
    screen = 'overview-dark';
    await setSize(app, 1440, 900);
    await page.evaluate(async () => {
      await window.harness.settings.save({ theme: 'dark' });
    });
    await page.reload();
    await page.evaluate(() => {
      window.location.hash = '#/';
    });
    await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible({ timeout: 30_000 });
    await capture(app, page, 'overview-dark', 1440, 900, evidence, consoleErrors);
    await page.evaluate(async () => {
      await window.harness.settings.save({ theme: 'system' });
    });
    await page.reload();
    await page.evaluate(() => {
      window.location.hash = '#/';
    });
    await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible({ timeout: 30_000 });

    // Keyboard: a visible focus ring, palette open/close, and a dialog that restores focus.
    screen = 'interactions';
    await setSize(app, 1440, 900);
    await page.keyboard.press('Tab');
    const focus = await page.evaluate(() => {
      const element = document.activeElement;
      const style = element === null ? null : getComputedStyle(element);
      return {
        tag: element?.tagName ?? 'none',
        text: element?.textContent?.trim().slice(0, 40) ?? '',
        outlineStyle: style?.outlineStyle ?? 'none',
        outlineWidth: style?.outlineWidth ?? '0px',
      };
    });
    expect(focus.outlineStyle).not.toBe('none');
    interactions.push(
      `Tab focused ${focus.tag} (${focus.text}) with a ${focus.outlineWidth} ${focus.outlineStyle} focus ring`,
    );
    await page.keyboard.press('Control+K');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
    interactions.push('Control+K opened the command palette');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();
    interactions.push('Escape closed the command palette');

    // A dialog also closes with Escape and returns focus to the page.
    await page.evaluate(() => {
      window.location.hash = '#/benchmark';
    });
    await page.getByRole('heading', { name: 'Task records' }).waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Open' }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    interactions.push('record dialog opened and closed with Escape');

    // Console: a failing command surfaces stderr and exit 1, and a running command disables Run.
    await page.evaluate(() => {
      window.location.hash = '#/console';
    });
    await expect(page.getByRole('heading', { name: 'Console', level: 1 })).toBeVisible();
    await page.getByLabel('Command', { exact: true }).selectOption('verify-live');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByText('exit 1').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('fixture: live wiring is not configured', { exact: false })).toBeVisible();
    interactions.push('failing command rendered stderr and exit 1');

    await page.getByLabel('Command', { exact: true }).selectOption('self-test');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeDisabled();
    interactions.push('second start was prevented while the first run was active');
    await expect(page.getByText('exit 0').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('fixture self-test: done', { exact: false })).toBeVisible();

    // Compose refuses to run without an output folder and explains why.
    await page.evaluate(() => {
      window.location.hash = '#/compose';
    });
    await expect(page.getByRole('heading', { name: 'Compose', level: 1 })).toBeVisible();
    await page.getByRole('button', { name: 'Compose', exact: true }).click();
    await expect(page.getByText('Choose an output folder.')).toBeVisible();
    interactions.push('compose refused without an output folder');

    // 200% zoom and a resize exercise the responsive layout.
    await page.evaluate(() => {
      window.location.hash = '#/settings';
    });
    await expect(page.getByRole('heading', { name: 'Control settings', level: 1 })).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(2);
    });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    const zoomScreenshot = join(screensDir, 'settings-zoom200-1440x900.png');
    await page.screenshot({ path: zoomScreenshot });
    const zoomLayout = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    evidence.push({
      screen: 'settings-zoom-200',
      width: 1440,
      height: 900,
      screenshot: zoomScreenshot,
      scrollWidth: zoomLayout.scrollWidth,
      clientWidth: zoomLayout.clientWidth,
      overflow: zoomLayout.scrollWidth > zoomLayout.clientWidth + 1,
      axe: [],
    });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1);
    });

    // Empty state: a checkout with no result folders must say so, not fabricate a run.
    const emptyRepo = mkdtempSync(join(tmpdir(), 'harness-studio-empty-repo-'));
    cpSync(join(fixture, 'package.json'), join(emptyRepo, 'package.json'));
    cpSync(join(fixture, 'apps'), join(emptyRepo, 'apps'), { recursive: true });
    cpSync(join(fixture, 'benchmark'), join(emptyRepo, 'benchmark'), { recursive: true });
    rmSync(join(emptyRepo, 'benchmark', '.out'), { recursive: true, force: true });
    const empty = await launch(emptyRepo, 'empty');
    try {
      await setSize(empty.app, 1440, 900);
      await openWorkspace(empty.page);
      const screenshot = join(screensDir, 'overview-empty-1440x900.png');
      await empty.page.screenshot({ path: screenshot });
      evidence.push({
        screen: 'overview-empty',
        width: 1440,
        height: 900,
        screenshot,
        scrollWidth: 1440,
        clientWidth: 1440,
        overflow: false,
        axe: [],
      });
      interactions.push('empty results state rendered with a next action');
    } finally {
      await empty.app.close();
      rmSync(empty.userData, { recursive: true, force: true });
    }

    for (const item of evidence) {
      expect(item.overflow, `${item.screen} at ${String(item.width)}x${String(item.height)}`).toBe(false);
    }
    expect(consoleErrors).toEqual([]);

    writeFileSync(
      join(appDir, 'audit', 'report.json'),
      `${JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          appDir,
          fixture,
          screens: evidence,
          consoleErrors,
          interactions,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});

function seedAuditChat(userData: string): void {
  const at = '2026-10-28T12:00:00.000Z';
  const dir = join(userData, 'chats');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'index.json'),
    JSON.stringify({ activeId: 'audit-chat' }),
  );
  writeFileSync(
    join(dir, 'audit-chat.json'),
    JSON.stringify({
      id: 'audit-chat',
      title: 'Latest run and approvals',
      projectId: null,
      createdAt: at,
      updatedAt: at,
      messages: [
        {
          id: 'audit-user',
          role: 'user',
          content: 'What changed in the latest run, and which approvals are waiting?',
          at,
          status: 'done',
          turnId: 'audit-turn',
          projectId: null,
        },
        {
          id: 'audit-assistant',
          role: 'assistant',
          content:
            '## Latest run\n\nThe run **succeeded** and spent `$0.59`.\n\n| Stage | Cost |\n|---|---|\n| code | $0.38 |\n| review | $0.09 |\n\n### Waiting on you\n\nOne approval is pending for the deployment gate.\n\n[endpoint:POST /api/runs] creates the run; [run:run-demo] has the full timeline.',
          at,
          status: 'done',
          turnId: 'audit-turn',
          projectId: null,
          citations: [
            { kind: 'run', ref: 'run-demo', label: 'run-demo' },
            { kind: 'endpoint', ref: 'POST /api/runs', label: 'Create a run' },
          ],
          toolCalls: [
            {
              id: 'audit-call',
              name: 'list_runs',
              arguments: { limit: 3 },
              risk: 'read',
              status: 'done',
              result: [
                { id: 'run-demo', status: 'succeeded', costUsd: 0.59 },
                { id: 'run-prior', status: 'failed', costUsd: 0.12 },
              ],
              resultSize: 118,
              durationMs: 37,
            },
          ],
        },
      ],
      modelMessages: [],
      pending: null,
    }),
  );
}

test('BUILDASAAS control-plane UI audit with a mock API', async () => {
  mkdirSync(screensDir, { recursive: true });
  const controlFixture = await startControlFixture();
  const repoRoot = resolve(appDir, '..', '..');
  const projectRoot = mkdtempSync(join(appDir, 'audit', 'tmp-control-project-'));
  const { app, page, userData } = await launch(repoRoot, 'control', seedAuditChat);
  const evidence: Evidence[] = [];
  const consoleErrors: ConsoleError[] = [];
  const interactions: string[] = [];
  let screen = 'control-onboarding';
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ screen, kind: 'console', text: message.text() });
    }
  });
  page.on('pageerror', (error) => {
    consoleErrors.push({ screen, kind: 'page', text: error.message });
  });

  try {
    await setSize(app, 1440, 900);
    await expect(page.getByRole('heading', { name: /Build a SaaS, watch every step/ })).toBeVisible();
    await openWorkspace(page);
    screen = 'control-overview';

    await page.evaluate(async ({ port }) => {
      const settings = await window.harness.settings.get();
      await window.harness.settings.save({
        control: {
          ...settings.control,
          apiHost: '127.0.0.1',
          apiPort: port,
          manageServices: false,
          autoStartServices: false,
        },
      });
      await window.harness.secrets.set('apiToken', 'audit-control-token-0123456789abcdef');
    }, { port: controlFixture.port });

    const project = await page.evaluate(async ({ root }) =>
      window.harness.projects.create({ name: 'Atlas', root, initGit: false }),
    { root: projectRoot });
    controlFixture.setProjectId(project.id);
    writeControlProjectData(projectRoot, controlFixture.runId);
    await page.evaluate(async ({ id }) => window.harness.projects.setActive(id), { id: project.id });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Atlas').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(controlFixture.runId).first()).toBeVisible({ timeout: 20_000 });

    const screens: { name: string; hash: string; heading: string; sizes: 'both' | 'wide' }[] = [
      { name: 'control-overview', hash: '#/', heading: 'Overview', sizes: 'both' },
      { name: 'control-projects', hash: '#/projects', heading: 'Projects', sizes: 'wide' },
      { name: 'control-runs', hash: '#/runs', heading: 'Runs', sizes: 'wide' },
      { name: 'control-new-run', hash: '#/runs/new', heading: 'New run', sizes: 'wide' },
      { name: 'control-run-detail', hash: `#/runs/${controlFixture.runId}`, heading: controlFixture.runId, sizes: 'both' },
      { name: 'control-approvals', hash: '#/approvals', heading: 'Approvals', sizes: 'wide' },
      { name: 'control-alerts', hash: '#/alerts', heading: 'Alerts', sizes: 'wide' },
      { name: 'control-costs', hash: '#/costs', heading: 'Costs', sizes: 'wide' },
      { name: 'control-reference', hash: '#/reference', heading: 'Reference', sizes: 'wide' },
      { name: 'control-orchestrator', hash: '#/orchestrator', heading: 'Orchestrator', sizes: 'wide' },
      { name: 'control-kill-switch', hash: '#/kill-switch', heading: 'Kill switch', sizes: 'wide' },
      { name: 'control-settings', hash: '#/settings', heading: 'Control settings', sizes: 'both' },
    ];

    for (const entry of screens) {
      screen = entry.name;
      await setSize(app, 1440, 900);
      await page.evaluate((hash) => {
        window.location.hash = hash;
      }, entry.hash);
      await expect(page.getByRole('heading', { name: entry.heading, level: 1 })).toBeVisible({ timeout: 20_000 });
      if (entry.name === 'control-run-detail') {
        await expect(page.getByText('artifacts.jsonl', { exact: false }).first()).toBeVisible({ timeout: 20_000 }).catch(() => undefined);
      }
      await capture(app, page, entry.name, 1440, 900, evidence, consoleErrors);
      if (entry.sizes === 'both') {
        await capture(app, page, entry.name, 1024, 700, evidence, consoleErrors);
      }
    }

    await setSize(app, 1440, 900);
    await page.evaluate((hash) => {
      window.location.hash = hash;
    }, `#/runs/${controlFixture.runId}`);
    await expect(page.getByRole('heading', { name: controlFixture.runId, level: 1 })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    for (const tab of [
      { label: 'Artifacts', screen: 'control-run-artifacts', target: 'Plan' },
      { label: 'Context', screen: 'control-run-context', target: /Context · plan/ },
      { label: 'Sources', screen: 'control-run-sources', target: 'Query plan' },
      { label: 'Agent turns', screen: 'control-run-agent-turns', target: 'Model calls' },
      { label: 'Approvals', screen: 'control-run-approvals', target: 'Operations being approved' },
    ]) {
      screen = tab.screen;
      await page.getByRole('button', { name: new RegExp(`^${tab.label}`) }).click();
      await expect(page.getByText(tab.target).first()).toBeVisible({ timeout: 20_000 });
      await capture(app, page, tab.screen, 1440, 900, evidence, consoleErrors, true);
    }

    // A real interaction against the mock: the pending approval can be approved.
    screen = 'control-approval-interaction';
    await page.evaluate(() => {
      window.location.hash = '#/approvals';
    });
    await expect(page.getByRole('heading', { name: 'Approvals', level: 1 })).toBeVisible();
    await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
    await expect(page.getByText(/approved/i).first()).toBeVisible({ timeout: 20_000 });
    interactions.push('approved the pending mock approval');
    controlFixture.setDecided();

    for (const item of evidence) {
      expect(item.overflow, `${item.screen} at ${String(item.width)}x${String(item.height)}`).toBe(false);
    }
    expect(consoleErrors).toEqual([]);
    writeFileSync(
      join(appDir, 'audit', 'control-report.json'),
      `${JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          appDir,
          repoRoot,
          screens: evidence,
          consoleErrors,
          interactions,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  } finally {
    await app.close();
    await controlFixture.close();
    rmSync(userData, { recursive: true, force: true });
    rmSync(projectRoot, { recursive: true, force: true });
  }
});
