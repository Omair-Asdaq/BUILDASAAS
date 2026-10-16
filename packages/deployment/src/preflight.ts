import { ENVIRONMENTS } from './types.js';
import type {
  DeploymentTarget,
  PreflightFinding,
  PreflightReport,
  ReleaseIdentity,
} from './types.js';
import type { DeploymentProvider } from './provider.js';

/**
 * Revisions that are not revisions. Preflight refuses these rather than resolving them: resolving a
 * mutable reference is what makes the deployed identity unknowable afterwards, and an append-only
 * audit that cannot say what was deployed is not audit.
 */
const MUTABLE_REFS = new Set([
  'latest',
  'main',
  'master',
  'head',
  'current',
  'trunk',
  'develop',
  'dev',
  'staging',
  'production',
  'prod',
]);

const SHA256_HEX = /^[0-9a-f]{64}$/;

export interface PreflightInput {
  target: DeploymentTarget;
  release: ReleaseIdentity;
  provider: Pick<DeploymentProvider, 'capabilities' | 'refuseTarget'>;
  /**
   * For a rollback: the release being reverted to. Its identity is checked exactly as strictly as the
   * release being deployed, and the provider must actually support returning to it.
   */
  rollbackTo?: ReleaseIdentity;
}

function releaseFindings(prefix: string, release: ReleaseIdentity): PreflightFinding[] {
  const findings: PreflightFinding[] = [];
  const source = release.source.trim();
  const lower = source.toLowerCase();

  findings.push({
    check: `${prefix}.release-id`,
    ok: release.releaseId.trim().length > 0,
    detail: `release id must not be empty (got '${release.releaseId}')`,
  });
  findings.push({
    check: `${prefix}.artifact-id`,
    ok: release.artifactId.trim().length > 0,
    detail: `artifact id must not be empty (got '${release.artifactId}')`,
  });
  findings.push({
    check: `${prefix}.digest`,
    ok: SHA256_HEX.test(release.digest),
    detail: `the artifact digest must be a sha256 hex digest, which is what makes the release immutable (got '${release.digest}')`,
  });
  findings.push({
    check: `${prefix}.source-immutable`,
    ok: source.length > 0 && !MUTABLE_REFS.has(lower) && !lower.endsWith(':latest'),
    detail: `the source must name an immutable revision (a commit SHA or an image digest), not '${release.source}'`,
  });
  findings.push({
    check: `${prefix}.verification`,
    ok: release.verification.passed === true && release.verification.reference.trim().length > 0,
    detail: release.verification.passed
      ? 'the release must carry a reference to the verification it passed, so the deployment can cite it'
      : 'the release has not passed verification, so it must not be deployed',
  });
  return findings;
}

/**
 * Phase 5. Pure, synchronous, and it consumes the Build subsystem's verification rather than repeating
 * it (the `verification` reference on the release is cited, never re-run).
 *
 * It checks what this repository can actually check. It does **not** invent checks it cannot perform:
 * "the artifact exists" is a claim about a storage system this repository does not have, so existence
 * is expressed by the identity being well-formed and verified, and the gap is documented rather than
 * faked.
 */
export function preflight(input: PreflightInput): PreflightReport {
  const findings: PreflightFinding[] = [];

  findings.push(...releaseFindings('release', input.release));

  if (input.rollbackTo !== undefined) {
    findings.push(...releaseFindings('rollback-target', input.rollbackTo));
  }

  findings.push({
    check: 'target.project',
    ok: input.target.projectId.trim().length > 0,
    detail: 'a deployment needs a project: deployment records are project-scoped and must stay so',
  });
  findings.push({
    check: 'target.service',
    ok: input.target.service.trim().length > 0,
    detail: `service must not be empty (got '${input.target.service}')`,
  });
  findings.push({
    check: 'target.environment',
    ok: (ENVIRONMENTS as readonly string[]).includes(input.target.environment),
    detail: `unknown environment '${input.target.environment}'; known environments are ${ENVIRONMENTS.join(', ')}`,
  });

  // Only a provider bound to particular targets declares this, so the check is named only then.
  if (input.provider.refuseTarget !== undefined) {
    const refusal = input.provider.refuseTarget(input.target);
    findings.push({
      check: 'provider.target',
      ok: refusal === null,
      detail: refusal ?? 'the provider can address this target',
    });
  }

  const capabilities = input.provider.capabilities();
  if (input.rollbackTo !== undefined) {
    findings.push({
      check: 'provider.rollback',
      ok: capabilities.rollback !== 'none',
      detail:
        capabilities.rollback === 'none'
          ? 'the provider exposes no rollback mechanism, so a rollback cannot be performed here'
          : `the provider can return to a previous release by '${capabilities.rollback}'`,
    });
  }

  return { ok: findings.every((finding) => finding.ok), findings };
}
