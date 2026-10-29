export type PkgErrorCode =
  | 'invalid_version'
  | 'invalid_range'
  | 'invalid_name'
  | 'invalid_manifest'
  | 'invalid_lockfile'
  | 'unknown_package'
  | 'unknown_version'
  | 'duplicate_version'
  | 'no_matching_version'
  | 'conflict'
  | 'unsatisfiable'
  | 'invalid_args'
  | 'publish_refused';

export class PkgError extends Error {
  readonly code: PkgErrorCode;

  constructor(code: PkgErrorCode, message: string) {
    super(message);
    this.name = 'PkgError';
    this.code = code;
  }
}

/** Resolution could not finish: `package` is the package it stopped at. */
export class ResolveError extends PkgError {
  readonly package: string;

  constructor(code: PkgErrorCode, pkg: string, message: string) {
    super(code, message);
    this.name = 'ResolveError';
    this.package = pkg;
  }
}
