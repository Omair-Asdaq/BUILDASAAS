import type { Entitlements } from './entitlements.js';
import { AppError } from './errors.js';
import type { WorkspaceDirectory } from './workspaces.js';

export interface SsoConfig {
  workspaceId: string;
  /** The identity provider's issuer URL: https only. */
  issuer: string;
  /** Whether members must sign in through it. */
  enforced: boolean;
}

/** Single sign-on settings, one per workspace. */
export class SsoService {
  private readonly configs = new Map<string, SsoConfig>();

  constructor(
    private readonly workspaces: WorkspaceDirectory,
    private readonly entitlements: Entitlements,
  ) {}

  configure(workspaceId: string, issuer: string, enforced = false): SsoConfig {
    this.workspaces.get(workspaceId);
    this.entitlements.require(workspaceId, 'sso');
    let url: URL;
    try {
      url = new URL(issuer);
    } catch {
      throw new AppError('invalid_input', `not a URL: ${issuer}`);
    }
    if (url.protocol !== 'https:') {
      throw new AppError('invalid_input', `an issuer is an https URL: ${issuer}`);
    }
    const config: SsoConfig = { workspaceId, issuer: url.href, enforced };
    this.configs.set(workspaceId, config);
    return { ...config };
  }

  get(workspaceId: string): SsoConfig | null {
    this.workspaces.get(workspaceId);
    const config = this.configs.get(workspaceId);
    return config === undefined ? null : { ...config };
  }
}
