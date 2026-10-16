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
    const tenantId = request.query.tenant ?? request.session?.tenantId;
    const match = /^\/notes\/([^/]+)$/.exec(request.path);
    if (request.method === 'GET' && request.path === '/notes') {
      return { status: 200, body: rows.filter((note) => note.tenantId === tenantId) };
    }
    if (request.method === 'GET' && match !== null) {
      const note = rows.find((row) => row.id === match[1]);
      return note === undefined ? { status: 404 } : { status: 200, body: note };
    }
    if (request.method === 'DELETE' && match !== null) {
      const index = rows.findIndex((row) => row.id === match[1]);
      if (index < 0) {
        return { status: 404 };
      }
      rows.splice(index, 1);
      return { status: 204 };
    }
    return { status: 404 };
  };
}
