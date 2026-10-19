import { ApiError } from './errors.js';

export interface Project {
  id: string;
  name: string;
  ownerId: string;
  archived: boolean;
}

const NAME_MAX = 60;

function checkName(name: string): string {
  const label = name.trim();
  if (label === '' || label.length > NAME_MAX) {
    throw new ApiError('invalid_input', `a project name is 1 to ${String(NAME_MAX)} characters`);
  }
  return label;
}

/** The workspace's projects. Archiving keeps a project, out of the list. */
export class ProjectService {
  private readonly projects = new Map<string, Project>();
  private sequence = 0;

  create(ownerId: string, name: string): Project {
    const label = checkName(name);
    this.refuseTaken(label);
    this.sequence += 1;
    const project: Project = { id: `p_${String(this.sequence)}`, name: label, ownerId, archived: false };
    this.projects.set(project.id, project);
    return { ...project };
  }

  get(id: string): Project {
    return { ...this.require(id) };
  }

  /** The projects not archived, by name. */
  list(): Project[] {
    return [...this.projects.values()]
      .filter((project) => !project.archived)
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map((project) => ({ ...project }));
  }

  rename(id: string, name: string): Project {
    const project = this.require(id);
    const label = checkName(name);
    if (label !== project.name) {
      this.refuseTaken(label);
    }
    project.name = label;
    return { ...project };
  }

  archive(id: string): Project {
    const project = this.require(id);
    project.archived = true;
    return { ...project };
  }

  private refuseTaken(name: string): void {
    if ([...this.projects.values()].some((project) => !project.archived && project.name === name)) {
      throw new ApiError('duplicate', `a project is already named "${name}"`);
    }
  }

  private require(id: string): Project {
    const project = this.projects.get(id);
    if (project === undefined) {
      throw new ApiError('not_found', `no project ${id}`);
    }
    return project;
  }
}
