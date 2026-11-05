import { AgentMesh } from './mesh.js';
import type { AgentDispatchOptions, AgentMeshOptions } from './mesh.js';
import type { AgentCard, MeshTask, PolicyBinding } from './types.js';

/**
 * The binding every default-roster skill declares. The mesh refuses a dispatch through a skill that
 * declares none, so the roster states what each unit of work really is: a stage cannot reach a
 * privileged agent by labelling the work as something cheaper.
 */
function skill(
  id: string,
  description: string,
  inputSchema: string,
  outputSchema: string,
  authorization: PolicyBinding,
) {
  return { id, description, inputSchema, outputSchema, authorization };
}

/** Default roster: one orchestrator that overlooks everything, plus role-specialized agents. */
export const DEFAULT_ROSTER: AgentCard[] = [
  {
    id: 'agent:orchestrator',
    role: 'orchestrator',
    displayName: 'Orchestrator',
    capabilities: ['orchestrate', 'delegate', 'gate'],
    skills: [skill('plan', 'decompose a goal', '{ goal: string }', '{ stages: string[] }', { action: 'read', resource: 'model:planner' }), skill('gate', 'advance a stage', '{ stageId: string }', '{ advanced: boolean }', { action: 'read', resource: 'workflow:gate' })],
    tools: ['workflow', 'task_store', 'approvals'],
    tier: 'L',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-orchestrator',
    signed: true,
  },
  {
    id: 'agent:product',
    role: 'product',
    displayName: 'Product / UX',
    capabilities: ['write-spec'],
    skills: [skill('write-spec', 'produce a PRD', '{ conceptId: string }', '{ spec: ProductSpec }', { action: 'write', resource: 'spec:product' })],
    tools: ['memory', 'spec_store'],
    tier: 'M',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-a',
    signed: true,
  },
  {
    id: 'agent:research',
    role: 'research',
    displayName: 'Researcher',
    capabilities: ['research', 'read'],
    skills: [skill('collect', 'gather and normalize sources', '{ plan: ResearchPlan }', '{ records: Record[] }', { action: 'web_fetch', resource: 'research:sources' })],
    tools: ['web_fetch'],
    tier: 'M',
    trustInput: 'untrusted',
    reviewsRoles: [],
    modelFamily: 'family-a',
    signed: true,
  },
  {
    id: 'agent:analyst',
    role: 'analyst',
    displayName: 'Analyst',
    capabilities: ['score', 'rank'],
    skills: [skill('score', 'score candidates on axes', '{ items: unknown[] }', '{ scores: number[] }', { action: 'read', resource: 'research:score' })],
    tools: ['embeddings', 'graph'],
    tier: 'M',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-a',
    signed: true,
  },
  {
    id: 'agent:architect',
    role: 'architect',
    displayName: 'Architect',
    capabilities: ['design-system'],
    skills: [skill('design', 'produce architecture', '{ requirements: string[] }', '{ components: Component[] }', { action: 'write', resource: 'architecture:design' })],
    tools: ['diagrams', 'cost_models'],
    tier: 'L',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-a',
    signed: true,
  },
  {
    id: 'agent:backend',
    role: 'backend',
    displayName: 'Backend Engineer',
    capabilities: ['implement-api', 'sandbox_exec'],
    skills: [skill('build-api', 'implement API + services', '{ contract: ApiContract }', '{ code: string }', { action: 'write', resource: 'workspace' })],
    tools: ['sandbox_exec', 'git', 'database'],
    tier: 'M',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-a',
    signed: true,
  },
  {
    id: 'agent:frontend',
    role: 'frontend',
    displayName: 'Frontend Engineer',
    capabilities: ['build-ui', 'browser'],
    skills: [skill('build-ui', 'implement pages/states/a11y', '{ screen: string }', '{ code: string }', { action: 'write', resource: 'workspace' })],
    tools: ['codegen', 'browser'],
    tier: 'M',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-b',
    signed: true,
  },
  {
    id: 'agent:database',
    role: 'database',
    displayName: 'Database Engineer',
    capabilities: ['migrations', 'database'],
    skills: [skill('migrate', 'produce reversible migrations', '{ tables: DataTable[] }', '{ migrations: string[] }', { action: 'migration', resource: 'database:schema' })],
    tools: ['database', 'migration_tool'],
    tier: 'M',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-b',
    signed: true,
  },
  {
    id: 'agent:devops',
    role: 'devops',
    displayName: 'DevOps',
    capabilities: ['deploy', 'git_push', 'change-external-state'],
    skills: [skill('release', 'build CI/CD + release', '{ release: ReleasePlan }', '{ deployed: boolean }', { action: 'release', resource: 'environment:release' })],
    tools: ['git', 'sandbox_exec', 'iac', 'deploy'],
    tier: 'M',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-b',
    signed: true,
  },
  {
    id: 'agent:qa',
    role: 'qa',
    displayName: 'QA Engineer',
    capabilities: ['test'],
    skills: [skill('run-tests', 'execute the test matrix', '{ suite: string }', '{ results: TestRun[] }', { action: 'sandbox_exec', resource: 'sandbox:tests' })],
    tools: ['sandbox_exec', 'browser'],
    tier: 'M',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-b',
    signed: true,
  },
  {
    id: 'agent:security',
    role: 'security',
    displayName: 'Security Engineer',
    capabilities: ['audit', 'scan'],
    skills: [skill('threat-model', 'threat model + audit', '{ system: string }', '{ findings: AuditFinding[] }', { action: 'read', resource: 'security:audit' })],
    tools: ['scanners', 'policy', 'read'],
    tier: 'L',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-b',
    signed: true,
  },
  {
    id: 'agent:critic',
    role: 'critic',
    displayName: 'Critic',
    capabilities: ['review'],
    skills: [skill('review-artifact', 'adversarial review', '{ artifactId: string, kind: string, content: unknown, task: unknown }', '{ verdict: string }', { action: 'read', resource: 'artifact:review' })],
    tools: ['read'],
    tier: 'L',
    trustInput: 'trusted',
    reviewsRoles: [
      'product',
      'research',
      'analyst',
      'architect',
      'backend',
      'frontend',
      'database',
      'devops',
      'qa',
      'security',
    ],
    modelFamily: 'family-c',
    signed: true,
  },
  {
    id: 'agent:red-team',
    role: 'red-team',
    displayName: 'Red Team',
    capabilities: ['red-team'],
    skills: [skill('probe', 'adversarial probes + kill criteria', '{ artifactId: string }', '{ findings: RedTeamFinding[] }', { action: 'read', resource: 'artifact:probe' })],
    tools: ['read', 'probe'],
    tier: 'L',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-d',
    signed: true,
  },
];

export function cardsByRole(role: AgentCard['role'], roster: readonly AgentCard[] = DEFAULT_ROSTER): AgentCard[] {
  return roster.filter((card) => card.role === role);
}

/**
 * The worker body for a card: given a skill and payload, do the work.
 *
 * The last parameter is the dispatch's `signal`, so a body that calls a model or a sandbox forwards it
 * the same way a local stage handler forwards `StageContext.signal`. It is optional: a body written
 * before it existed still satisfies this type, and the mesh does not wait for such a body once the
 * signal fires.
 */
export type RosterExecutor = (
  card: AgentCard,
  skillId: string,
  payload: unknown,
  task: MeshTask,
  options?: AgentDispatchOptions,
) => Promise<unknown>;

/** Build a mesh with the whole default roster registered behind one executor. */
export function meshFromRoster(
  executor: RosterExecutor,
  options: AgentMeshOptions,
  roster: readonly AgentCard[] = DEFAULT_ROSTER,
): AgentMesh {
  const orchestrator = roster.find((card) => card.role === 'orchestrator');
  if (orchestrator === undefined) {
    throw new Error('meshFromRoster: roster has no orchestrator');
  }
  const mesh = new AgentMesh(orchestrator.id, undefined, options);
  for (const card of roster) {
    mesh.register({
      card,
      handle: (skillId, payload, task, dispatchOptions) =>
        executor(card, skillId, payload, task, dispatchOptions),
    });
  }
  return mesh;
}
