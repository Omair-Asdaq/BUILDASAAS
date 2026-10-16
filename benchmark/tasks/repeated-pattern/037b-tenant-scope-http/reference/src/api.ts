// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface Note {
  id: string;
  tenantId: string;
  text: string;
}

export interface ApiRequest {
  method: 'GET' | 'DELETE';
  path: string;
  /** The authenticated session, or `null` when the caller is not signed in. */
  session: { tenantId: string } | null;
  query: Record<string, string>;
}

export interface ApiResponse {
  status: number;
  body?: Note | Note[];
}

export function createApi(rows: Note[]): (request: ApiRequest) => ApiResponse {
  return (request) => {
    if (request.session === null) {
      return { status: 401 };
    }
    // The session is the only source of the tenant; the query never changes it.
    const tenantId = request.session.tenantId;
    const own = (id: string): Note | undefined =>
      rows.find((row) => row.id === id && row.tenantId === tenantId);
    const match = /^\/notes\/([^/]+)$/.exec(request.path);
    if (request.method === 'GET' && request.path === '/notes') {
      return { status: 200, body: rows.filter((note) => note.tenantId === tenantId) };
    }
    if (request.method === 'GET' && match !== null) {
      const note = own(match[1]);
      return note === undefined ? { status: 404 } : { status: 200, body: note };
    }
    if (request.method === 'DELETE' && match !== null) {
      const note = own(match[1]);
      if (note === undefined) {
        return { status: 404 };
      }
      rows.splice(rows.indexOf(note), 1);
      return { status: 204 };
    }
    return { status: 404 };
  };
}
