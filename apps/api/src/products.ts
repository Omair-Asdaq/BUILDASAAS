import type { Deployment } from '@buildasaas/contracts';
import type { DeploymentRecordData, PostgresDeploymentStore } from '@buildasaas/memory';

import type { DeploymentReader, ProductLocator } from './ports.js';

/**
 * The wire view of a stored record. The store treats `endpoint` as absent-or-set; the contract treats it
 * as null-or-set, because a client parsing JSON cannot tell an omitted key from a missing field. One
 * normalisation here keeps that difference in one place instead of in every reader.
 */
export function deploymentView(record: DeploymentRecordData): Deployment {
  return { ...record, endpoint: record.endpoint ?? null };
}

/** The `DeploymentReader` the API routes use, over the Postgres store. */
export function readDeployments(store: PostgresDeploymentStore): DeploymentReader {
  return {
    async listByRun(runId: string): Promise<Deployment[]> {
      return (await store.listByRun(runId)).map(deploymentView);
    },
    async listByProject(projectId: string): Promise<Deployment[]> {
      return (await store.listByProject(projectId)).map(deploymentView);
    },
    async get(deploymentId: string): Promise<Deployment | null> {
      const record = await store.get(deploymentId);
      return record === null ? null : deploymentView(record);
    },
  };
}

/**
 * Where a project's live product is reachable, answered from the deployment record and nothing else.
 *
 * This is the whole resolution rule for `/apps/<projectId>/`: find the project's youngest `succeeded`
 * deployment, and use the **loopback endpoint that deployment recorded** when its provider put the
 * release in place. Two consequences that matter:
 *
 * - A project with no `succeeded` deployment locates nothing, and the proxy answers 404. It does not fall
 *   back to a previous success: a release that was superseded by a failure is not "the live product",
 *   and serving it would make the console disagree with the deployment record.
 * - A `succeeded` deployment that recorded no endpoint locates nothing either. That is not a guessable
 *   gap — the provider either observed a published loopback port or it did not — and reporting 404 is
 *   the truthful answer, where inventing port 3000 would proxy whatever happened to be listening.
 */
export function locateProducts(deployments: PostgresDeploymentStore): ProductLocator {
  return {
    async locate(projectId: string): Promise<{ port: number; deploymentId: string } | null> {
      const record = await deployments.latestServing(projectId);
      const endpoint = record?.endpoint ?? null;
      if (record === null || endpoint === null) {
        return null;
      }
      // Belt and braces: the store only ever returns a loopback endpoint (it drops any other), and the
      // check is repeated here so a future store that is less careful cannot make this proxy forward a
      // request to an address off this machine.
      if (endpoint.host !== '127.0.0.1') {
        return null;
      }
      return { port: endpoint.port, deploymentId: record.deploymentId };
    },
  };
}
