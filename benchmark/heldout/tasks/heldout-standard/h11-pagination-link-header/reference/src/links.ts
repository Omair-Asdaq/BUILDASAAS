// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
function urlFor(baseUrl: string, page: number, perPage: number): string {
  const question = baseUrl.indexOf('?');
  const path = question === -1 ? baseUrl : baseUrl.slice(0, question);
  const query = question === -1 ? '' : baseUrl.slice(question + 1);
  const kept = query
    .split('&')
    .filter((pair) => pair !== '')
    .filter((pair) => {
      const name = pair.split('=')[0];
      return name !== 'page' && name !== 'per_page';
    });
  return `${path}?${[...kept, `page=${String(page)}`, `per_page=${String(perPage)}`].join('&')}`;
}

export function paginationLinks(baseUrl: string, page: number, perPage: number, total: number): string {
  if (!Number.isInteger(page) || page < 1) {
    throw new RangeError(`page must be an integer of at least 1 (got ${String(page)})`);
  }
  if (!Number.isInteger(perPage) || perPage < 1) {
    throw new RangeError(`perPage must be an integer of at least 1 (got ${String(perPage)})`);
  }
  if (!Number.isInteger(total) || total < 0) {
    throw new RangeError(`total must be an integer of at least 0 (got ${String(total)})`);
  }
  const last = Math.max(1, Math.ceil(total / perPage));
  if (page > last) {
    throw new RangeError(`page ${String(page)} is past the last page, ${String(last)}`);
  }
  const links: [number, string][] = [];
  if (page > 1) {
    links.push([1, 'first'], [page - 1, 'prev']);
  }
  if (page < last) {
    links.push([page + 1, 'next'], [last, 'last']);
  }
  return links.map(([target, rel]) => `<${urlFor(baseUrl, target, perPage)}>; rel="${rel}"`).join(', ');
}
