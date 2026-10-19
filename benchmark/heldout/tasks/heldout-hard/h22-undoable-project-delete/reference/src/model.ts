export interface Workspace {
  readonly id: string;
  name: string;
}

export interface Project {
  readonly id: string;
  readonly workspaceId: string;
  name: string;
  readonly createdAt: Date;
  /** When the project was deleted; `null` while it is not. Everything in a deleted project is deleted with it. */
  deletedAt: Date | null;
}

export interface Task {
  readonly id: string;
  readonly projectId: string;
  title: string;
  done: boolean;
  readonly createdAt: Date;
}

export interface Comment {
  readonly id: string;
  readonly taskId: string;
  readonly author: string;
  readonly body: string;
  readonly at: Date;
}

export interface Attachment {
  readonly id: string;
  readonly taskId: string;
  readonly name: string;
  /** Where the content is kept (`BlobStore`). */
  readonly blobKey: string;
  readonly size: number;
}

/** By name, ignoring case, then by id: a stable order for listings. */
export function byName<T extends { id: string; name: string }>(a: T, b: T): number {
  const left = a.name.toLowerCase();
  const right = b.name.toLowerCase();
  if (left !== right) {
    return left < right ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
