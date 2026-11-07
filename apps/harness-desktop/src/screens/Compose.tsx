import { useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';

import type { HarnessLearningInput } from '@buildasaas/benchmark/harness-learning';

import type { HarnessComposeResult } from '../../shared/ipc.js';
import { Icon } from '../components/icons.js';
import {
  Button,
  Card,
  Chip,
  Dialog,
  ErrorState,
  Field,
  InlineNote,
  Page,
  Section,
  Tabs,
  Textarea,
  useToast,
} from '../components/ui.js';
import { shortPath } from '../format.js';
import { useSettings } from '../hooks.js';

type InputMode = 'file' | 'paste';

const EXAMPLE = `{
  "reference": {
    "taskId": "task-1",
    "outcome": "failed",
    "stages": ["plan", "code", "test"],
    "toolCalls": 4,
    "toolErrors": 0,
    "failure": "the hidden suite failed",
    "costUsd": 0.1,
    "artifactDigest": null
  },
  "probes": [
    {
      "candidate": {
        "scope": "invariant",
        "notes": "reopen every output",
        "edits": [
          {
            "op": "write",
            "path": "guardrails.md",
            "content": "Reopen every produced output before finishing.\\n"
          }
        ]
      },
      "report": {
        "taskId": "task-1",
        "outcome": "succeeded",
        "stages": ["plan", "code", "test"],
        "toolCalls": 4,
        "toolErrors": 0,
        "failure": null,
        "costUsd": 0.11,
        "artifactDigest": "abc"
      }
    }
  ]
}`;

const DRAFT_KEY = 'harness-studio:compose-draft';

interface ComposeDraft {
  baseDir: string;
  inputMode: InputMode;
  inputPath: string;
  inputText: string;
  outDir: string;
}

function readDraft(): Partial<ComposeDraft> {
  try {
    const raw = window.sessionStorage.getItem(DRAFT_KEY);
    if (raw === null) {
      return {};
    }
    const parsed = JSON.parse(raw) as Partial<ComposeDraft>;
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function pathStep(status: 'done' | 'active' | 'todo', number: number, label: string, path: string): ReactElement {
  return (
    <div className={`compose-step ${status}`}>
      <span className="step-no">{status === 'done' ? <Icon name="check" size={13} /> : String(number)}</span>
      <div>
        <strong>{label}</strong>
        <span className="muted small">{path === '' ? 'not chosen' : shortPath(path, 58)}</span>
      </div>
    </div>
  );
}

export function Compose(): ReactElement {
  const settings = useSettings();
  const { notify } = useToast();
  const draft = useMemo(readDraft, []);
  const [baseDir, setBaseDir] = useState(draft.baseDir ?? '');
  const [inputMode, setInputMode] = useState<InputMode>(draft.inputMode === 'paste' ? 'paste' : 'file');
  const [inputPath, setInputPath] = useState(draft.inputPath ?? '');
  const [inputText, setInputText] = useState(draft.inputText ?? '');
  const [outDir, setOutDir] = useState(draft.outDir ?? '');
  const [preview, setPreview] = useState<HarnessComposeResult | null>(null);
  const [conflict, setConflict] = useState<readonly string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (baseDir === '' && settings.data?.harnessDir != null) {
      setBaseDir(settings.data.harnessDir);
    }
  }, [baseDir, settings.data?.harnessDir]);

  useEffect(() => {
    const value: ComposeDraft = { baseDir, inputMode, inputPath, inputText, outDir };
    try {
      window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(value));
    } catch {
      // Storage can be unavailable in a locked-down renderer; the form still works for this window.
    }
  }, [baseDir, inputMode, inputPath, inputText, outDir]);

  const chooseBase = async (): Promise<void> => {
    const picked = await window.harness.dialog.directory('Choose the base harness folder');
    if (picked !== null) {
      setBaseDir(picked);
    }
  };
  const chooseInput = async (): Promise<void> => {
    const picked = await window.harness.dialog.file('Choose the probe JSON', [
      { name: 'JSON', extensions: ['json'] },
    ]);
    if (picked !== null) {
      setInputPath(picked);
    }
  };
  const chooseOut = async (): Promise<void> => {
    const picked = await window.harness.dialog.directory('Choose the output folder');
    if (picked !== null) {
      setOutDir(picked);
    }
  };

  const buildRequest = (dryRun: boolean, overwrite: boolean) => {
    if (baseDir === '') {
      throw new Error('Choose a base harness folder.');
    }
    if (outDir === '') {
      throw new Error('Choose an output folder.');
    }
    if (inputMode === 'file' && inputPath === '') {
      throw new Error('Choose a probe JSON file, or switch to Paste.');
    }
    if (inputMode === 'paste' && inputText.trim() === '') {
      throw new Error('Paste the probe JSON, or switch to File.');
    }
    const request = {
      baseDir,
      outDir,
      dryRun,
      overwrite,
      ...(inputMode === 'file'
        ? { inputPath }
        : { input: JSON.parse(inputText) as HarnessLearningInput }),
    };
    return request;
  };

  const run = async (dryRun: boolean, overwrite: boolean): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      const result = await window.harness.harness.compose(buildRequest(dryRun, overwrite));
      setPreview(result);
      if (result.conflict !== null) {
        setConflict(result.conflict.entries);
        return;
      }
      if (!dryRun) {
        notify({
          title: result.keptBase ? 'Composed: KEEP_BASE' : 'Harness composed',
          message: `${String(result.written.length)} file(s) written to ${result.outDir}`,
          tone: 'ok',
        });
      }
    } catch (caught) {
      if (caught instanceof SyntaxError) {
        setError(`The pasted JSON is not valid JSON: ${caught.message}`);
      } else {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      setBusy(false);
    }
  };

  const openOut = async (): Promise<void> => {
    const target = preview?.outDir ?? outDir;
    if (target === '') {
      return;
    }
    const message = await window.harness.shell.openPath(target);
    if (message !== '') {
      notify({ title: 'Could not open the folder', message, tone: 'danger' });
    }
  };

  const probeVerdict = (verdict: string): 'ok' | 'warn' | 'danger' | 'neutral' =>
    verdict === 'helped' ? 'ok' : verdict === 'hurt' ? 'danger' : verdict === 'confounded' ? 'warn' : 'neutral';

  const probesReady = inputMode === 'file' ? inputPath !== '' : inputText.trim() !== '';
  const stepOne: 'done' | 'active' = baseDir === '' ? 'active' : 'done';
  const stepTwo: 'done' | 'active' | 'todo' = probesReady ? 'done' : baseDir === '' ? 'todo' : 'active';
  const stepThree: 'done' | 'active' | 'todo' = outDir !== '' ? 'done' : probesReady ? 'active' : 'todo';

  return (
    <Page
      eyebrow="Propose · Probe · Compose"
      title="Compose"
      description="Compose only the edits a probe supports. Preview validates everything; Compose writes the tree."
      actions={
        <>
          <Button icon="search" disabled={busy} onClick={() => void run(true, false)}>
            Preview
          </Button>
          <Button icon="wand" variant="primary" loading={busy} onClick={() => void run(false, false)}>
            Compose
          </Button>
        </>
      }
    >
      <div className="compose-steps">
        {pathStep(stepOne, 1, 'Base harness', baseDir)}
        {pathStep(stepTwo, 2, 'Probes', inputMode === 'file' ? inputPath : 'pasted JSON')}
        {pathStep(stepThree, 3, 'Output', outDir)}
      </div>

      {error !== null ? <ErrorState title="Compose did not run" message={error} /> : null}

      <div className="grid-3">
        <Card>
          <div className="panel-head">
            <h2>1. Base harness</h2>
            <Button size="sm" icon="folder" onClick={() => void chooseBase()}>
              Choose…
            </Button>
          </div>
          <p className="path-line" title={baseDir}>
            {baseDir === '' ? 'No folder chosen.' : shortPath(baseDir, 80)}
          </p>
          <p className="muted small">
            The eight components are read from this folder and validated before any probe is applied.
          </p>
        </Card>

        <Card>
          <div className="panel-head">
            <h2>2. Probes</h2>
            <Tabs
              label="Probe input"
              items={[
                { id: 'file', label: 'File' },
                { id: 'paste', label: 'Paste' },
              ]}
              value={inputMode}
              onChange={(mode) => setInputMode(mode)}
            />
          </div>
          {inputMode === 'file' ? (
            <>
              <div className="row">
                <Button size="sm" icon="file" onClick={() => void chooseInput()}>
                  Choose JSON…
                </Button>
              </div>
              <p className="path-line" title={inputPath}>
                {inputPath === '' ? 'No probe file chosen.' : shortPath(inputPath, 80)}
              </p>
            </>
          ) : (
            <Field
              label="Probe JSON"
              hint="The reference run and one or more candidates, each with the report from its probe."
            >
              {(props) => (
                <Textarea
                  {...props}
                  rows={9}
                  value={inputText}
                  placeholder={EXAMPLE}
                  onChange={(event) => setInputText(event.target.value)}
                  spellCheck={false}
                />
              )}
            </Field>
          )}
        </Card>

        <Card>
          <div className="panel-head">
            <h2>3. Output</h2>
            <Button size="sm" icon="folder" onClick={() => void chooseOut()}>
              Choose…
            </Button>
          </div>
          <p className="path-line" title={outDir}>
            {outDir === '' ? 'No folder chosen.' : shortPath(outDir, 80)}
          </p>
          <InlineNote tone="warn">
            An existing output folder is never overwritten until you confirm it in the next step.
          </InlineNote>
        </Card>
      </div>

      <InlineNote>
        A candidate is refused before it runs if its harness is invalid. A multi-component change is
        marked <strong>confounded</strong> and is not adopted. <strong>KEEP_BASE</strong> is a valid
        outcome.
      </InlineNote>

      {preview === null ? (
        <Section title="Preview" description="Preview parses the input, applies every candidate and computes the contrast. Nothing is written.">
          <p className="muted">No preview yet. Choose a base, probes and output, then press Preview.</p>
        </Section>
      ) : (
        <>
          <Section
            title="Probe results"
            description={`Reference ${preview.reference.taskId}: ${preview.reference.outcome}.`}
            actions={
              preview.written.length > 0 ? (
                <Button size="sm" variant="ghost" icon="external" onClick={() => void openOut()}>
                  Open output
                </Button>
              ) : undefined
            }
          >
            <div className="probe-grid">
              {preview.probes.map((probe, index) => (
                <Card key={`${probe.scope}-${String(index)}`} className="probe-card" as="article">
                  <div className="panel-head">
                    <strong>
                      {index + 1}. {probe.scope}
                    </strong>
                    <Chip tone={probeVerdict(probe.verdict)} icon={probe.verdict === 'helped' ? 'check' : 'alert'}>
                      {probe.verdict}
                    </Chip>
                  </div>
                  <p className="muted small">{probe.notes}</p>
                  <p className="mono small">{probe.changedPaths.join(', ')}</p>
                  <ul className="evidence-list">
                    {probe.evidence.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </Card>
              ))}
            </div>
          </Section>

          <Section
            title="Decisions"
            description={
              preview.keptBase
                ? 'No edit was supported; the base is kept.'
                : `${String(preview.decisions.filter((decision) => decision.action === 'kept').length)} component(s) kept.`
            }
          >
            <ul className="decision-list">
              {preview.decisions.length === 0 ? (
                <li className="muted">No decision was recorded.</li>
              ) : (
                preview.decisions.map((decision) => (
                  <li key={`${decision.path}-${decision.action}`}>
                    <Chip tone={decision.action === 'kept' ? 'ok' : 'neutral'} icon={decision.action === 'kept' ? 'check' : 'x'}>
                      {decision.action}
                    </Chip>
                    <span className="mono">{decision.path}</span>
                    <span className="muted small">{decision.evidence}</span>
                  </li>
                ))
              )}
            </ul>
            {preview.written.length > 0 ? (
              <p className="muted small">
                Wrote {String(preview.written.length)} file(s) to <span className="mono">{preview.outDir}</span>.
              </p>
            ) : null}
          </Section>
        </>
      )}

      <Dialog
        open={conflict !== null}
        title="The output folder is not empty"
        description="Nothing has been written. Confirm to replace the files below."
        onClose={() => setConflict(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConflict(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={busy}
              onClick={() => {
                setConflict(null);
                void run(false, true);
              }}
            >
              Overwrite and compose
            </Button>
          </>
        }
      >
        <ul className="ops">
          {(conflict ?? []).map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
        </ul>
      </Dialog>
    </Page>
  );
}
