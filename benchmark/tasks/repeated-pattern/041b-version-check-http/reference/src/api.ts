// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface Doc {
  id: string;
  version: number;
  body: string;
}

export interface HttpRequest {
  method: 'GET' | 'PUT';
  path: string;
  /** Header names are lower-case. */
  headers: Record<string, string>;
  body?: { body: string };
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body?: Doc | { currentVersion: number };
}

const etagOf = (doc: Doc): string => `"${String(doc.version)}"`;

export function createApi(docs: Map<string, Doc>): (request: HttpRequest) => HttpResponse {
  return (request): HttpResponse => {
    const match = /^\/documents\/([^/]+)$/.exec(request.path);
    const doc = match === null ? undefined : docs.get(match[1]);
    if (doc === undefined) {
      return { status: 404, headers: {} };
    }
    if (request.method === 'GET') {
      return { status: 200, headers: { etag: etagOf(doc) }, body: { ...doc } };
    }
    const ifMatch = request.headers['if-match'];
    if (ifMatch === undefined) {
      return { status: 428, headers: {} };
    }
    if (ifMatch !== etagOf(doc)) {
      return { status: 412, headers: { etag: etagOf(doc) }, body: { currentVersion: doc.version } };
    }
    doc.body = request.body?.body ?? doc.body;
    doc.version += 1;
    return { status: 200, headers: { etag: etagOf(doc) }, body: { ...doc } };
  };
}
