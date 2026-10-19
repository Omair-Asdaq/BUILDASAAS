import { TrackerError } from './errors.js';
import { byName } from './model.js';
import type { Store } from './store.js';

export interface SearchHit {
  kind: 'project' | 'task' | 'comment';
  id: string;
  projectId: string;
  text: string;
}

const QUERY_MIN = 2;

/**
 * Everything in a workspace whose text holds the query, ignoring case: the projects by name, then their tasks,
 * then the tasks' comments, each in listing order. A deleted project and everything in it is left out.
 */
export function search(store: Store, workspaceId: string, query: string): SearchHit[] {
  const needle = query.trim().toLowerCase();
  if (needle.length < QUERY_MIN) {
    throw new TrackerError('invalid_input', `a search needs at least ${String(QUERY_MIN)} characters`);
  }
  const projects = store.liveProjectsOf(workspaceId).sort(byName);
  const hits: SearchHit[] = [];
  for (const project of projects) {
    if (project.name.toLowerCase().includes(needle)) {
      hits.push({ kind: 'project', id: project.id, projectId: project.id, text: project.name });
    }
  }
  const tasks = projects.flatMap((project) => store.tasksOf(project.id));
  for (const task of tasks) {
    if (task.title.toLowerCase().includes(needle)) {
      hits.push({ kind: 'task', id: task.id, projectId: task.projectId, text: task.title });
    }
  }
  for (const task of tasks) {
    for (const comment of store.commentsOf(task.id)) {
      if (comment.body.toLowerCase().includes(needle)) {
        hits.push({ kind: 'comment', id: comment.id, projectId: task.projectId, text: comment.body });
      }
    }
  }
  return hits;
}
