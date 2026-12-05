import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { readArtifact } from '@buildasaas/runtime';
import type { ArtifactKind, ArtifactOf, ArtifactStore, StageArtifact } from '@buildasaas/runtime';

/**
 * A run's stage artifacts (ADR 0016), kept as JSON lines beside its workspace, so a worker that lost the
 * run's session — a restart, a redelivered job, an evicted path — resumes the recorded plan and build
 * instead of starting blind.
 *
 * Beside the workspace, not on the event log: a build artifact carries every file the candidate wrote with
 * its baseline, and the event log is permanent, hash-chained and served whole by the API. A resume needs the
 * workspace anyway, so the record lives where the workspace does. The file sits outside the workspace
 * directory, which is the only place a candidate's writes and the sandbox's mount can reach.
 */
export const ARTIFACTS_FILE = 'artifacts.jsonl';

export class FileArtifactStore implements ArtifactStore {
  constructor(
    private readonly file: string,
    /** The one run this file belongs to; another run's id is refused rather than mixed in. */
    private readonly runId: string,
  ) {}

  async append(runId: string, artifact: StageArtifact): Promise<void> {
    this.assertRun(runId);
    // The directory is created on the first write, not assumed. A run that never wrote a workspace —
    // a release run, whose `build-image` stage packages another run's work and only files the image it
    // built — would otherwise fail its first append with ENOENT, and the deploy would end `unresolved`
    // for a reason that has nothing to do with the deploy.
    await mkdir(dirname(this.file), { recursive: true });
    await appendFile(this.file, `${JSON.stringify(artifact)}\n`, 'utf8');
  }

  async latest<K extends ArtifactKind>(runId: string, kind: K): Promise<ArtifactOf<K> | null> {
    this.assertRun(runId);
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      // No file is no artifact yet; any other read failure is the caller's to see.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
    for (const line of text.split('\n').reverse()) {
      const artifact = parseLine(line);
      if (artifact !== null && artifact.kind === kind) {
        return artifact as ArtifactOf<K>;
      }
    }
    return null;
  }

  private assertRun(runId: string): void {
    if (runId !== this.runId) {
      throw new Error(
        `artifact store for run '${this.runId}' was asked about run '${runId}'; each run keeps its own`,
      );
    }
  }
}

/**
 * One recorded artifact, or `null` for a line that is not one: a write torn by a crash, or an artifact of a
 * version this build does not read. Neither is resumed.
 */
function parseLine(line: string): StageArtifact | null {
  if (line.trim() === '') {
    return null;
  }
  try {
    return readArtifact(JSON.parse(line) as unknown);
  } catch {
    return null;
  }
}
