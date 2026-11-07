import type { ReactElement } from 'react';

import { Button, Card, Chip, KeyValue, Page, Section } from '../components/ui.js';
import { useAppInfo, useRepo } from '../hooks.js';

export function About(): ReactElement {
  const info = useAppInfo();
  const repo = useRepo();

  const openDocs = async (): Promise<void> => {
    if (repo.data === undefined) {
      return;
    }
    const path = `${repo.data.root.replace(/\\/g, '/')}/docs/API.md`;
    await window.harness.shell.openPath(path);
  };

  return (
    <Page
      eyebrow="Local control plane"
      title="About BUILDASAAS"
      description="A desktop control plane for projects, runs, the agentic mesh, approvals, costs and the harness lab."
      actions={
        <Button icon="book" disabled={repo.data === undefined} onClick={() => void openDocs()}>
          Open API docs
        </Button>
      }
    >
      <div className="grid-2">
        <Card>
          <h2>What BUILDASAAS runs</h2>
          <ul className="about-list">
            <li>
              <strong>Projects</strong> you choose: a folder with a run workspace, plan, builds,
              verification, context manifests and the promoted repository.
            </li>
            <li>
              <strong>The real local control plane</strong>: Postgres, Redis, the API and the worker,
              started and observed from this window.
            </li>
            <li>
              <strong>The agent path</strong>: plan → code → test → review, with per-turn context,
              model usage, independent review and approval gates.
            </li>
            <li>
              <strong>Harness Lab</strong>: the harness tree, composition probes, experience library and
              benchmark results under <code>benchmark/.out</code>.
            </li>
          </ul>
          <p className="muted small">
            The UI reads only the repository and project paths you choose. It never invents a run, a
            spend figure or a verification result.
          </p>
        </Card>

        <Card>
          <h2>Privacy and safety</h2>
          <div className="privacy-row">
            <Chip tone="ok" icon="shield">
              No telemetry
            </Chip>
            <Chip tone="ok" icon="shield">
              OS keychain
            </Chip>
            <Chip tone="ok" icon="shield">
              Local stack
            </Chip>
          </div>
          <p className="muted small">
            The renderer has no Node access, no network connection and no filesystem access. The API
            token stays in the main process; provider keys are encrypted with Electron safeStorage when
            the OS keychain is available and are never shown in the UI.
          </p>
          <p className="muted small">
            Runs execute through the real worker and its policy engine. Approvals, the kill switch and
            promotion into a project are explicit human actions; a promotion keeps a backup of replaced
            files before committing.
          </p>
        </Card>
      </div>

      <Section title="Keyboard shortcuts" description="The app is operable without a pointer.">
        <div className="table-wrap" tabIndex={0}>
          <table>
            <caption className="visually-hidden">Keyboard shortcuts</caption>
            <thead>
              <tr>
                <th scope="col">Shortcut</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <kbd className="kbd">Ctrl</kbd> / <kbd className="kbd">⌘</kbd> + <kbd className="kbd">K</kbd>
                </td>
                <td>Open the command palette; ↑/↓ and Enter choose, Esc closes and returns focus.</td>
              </tr>
              <tr>
                <td>
                  <kbd className="kbd">Ctrl</kbd> / <kbd className="kbd">⌘</kbd> + <kbd className="kbd">R</kbd>
                </td>
                <td>Refresh all data without reloading the window.</td>
              </tr>
              <tr>
                <td>
                  <kbd className="kbd">Esc</kbd>
                </td>
                <td>Close a dialog or the palette; focus returns to the control that opened it.</td>
              </tr>
              <tr>
                <td>
                  <kbd className="kbd">Tab</kbd> / <kbd className="kbd">Shift</kbd> + <kbd className="kbd">Tab</kbd>
                </td>
                <td>Move through controls in reading order. Every focused control has a visible ring.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="This build">
        <KeyValue
          items={[
            { label: 'App', value: info.data?.name ?? 'BUILDASAAS' },
            { label: 'Version', value: info.data?.version ?? '0.1.0' },
            { label: 'Electron', value: info.data?.electron ?? '—' },
            { label: 'Chromium', value: info.data?.chrome ?? '—' },
            { label: 'Node', value: info.data?.node ?? '—' },
            { label: 'Platform', value: info.data?.platform ?? '—' },
            { label: 'Repository', value: repo.data?.root ?? 'not selected' },
          ]}
        />
      </Section>
    </Page>
  );
}
