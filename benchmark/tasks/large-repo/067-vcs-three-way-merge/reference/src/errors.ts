export type GitErrorCode =
  | 'invalid_path'
  | 'invalid_ref'
  | 'invalid_args'
  | 'unknown_revision'
  | 'ambiguous_revision'
  | 'unknown_object'
  | 'wrong_object_type'
  | 'nothing_to_commit'
  | 'no_commits'
  | 'not_fast_forward'
  | 'unmerged_paths'
  | 'merge_in_progress'
  | 'no_merge'
  | 'would_overwrite'
  | 'branch_exists'
  | 'unknown_branch'
  | 'current_branch'
  | 'not_merged'
  | 'patch_failed'
  | 'empty_stash'
  | 'stale_ref'
  | 'invalid_config';

export class GitError extends Error {
  readonly code: GitErrorCode;

  constructor(code: GitErrorCode, message: string) {
    super(message);
    this.name = 'GitError';
    this.code = code;
  }
}
