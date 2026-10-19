import { createApi } from './api.js';
import { CommentStore } from './comments.js';
import { exportTree } from './export.js';
import { PageStore } from './pages.js';
import { renderPage } from './render.js';
import { RevisionLog } from './revisions.js';
import { SearchIndex } from './search.js';
import { WikiService } from './service.js';
import { ViewCounter } from './views.js';

/** The wiki, wired together on one clock. */
export function createWiki(clock: () => Date = () => new Date()) {
  const pages = new PageStore();
  const revisions = new RevisionLog(clock);
  const comments = new CommentStore(clock);
  const views = new ViewCounter();
  const search = new SearchIndex();
  const service = new WikiService({ pages, revisions, comments, views, search, clock });
  return {
    service,
    revisions,
    comments,
    views,
    search,
    handle: createApi(service, revisions, search),
    render: (id: string): string => renderPage(service.breadcrumbs(id), comments.forPage(id), views.count(id)),
    exportTree: (id: string): string => exportTree(service, id),
  };
}

export type Wiki = ReturnType<typeof createWiki>;
