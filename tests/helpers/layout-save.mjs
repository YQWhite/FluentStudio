// Existing business tests take a fresh edit lease; conflict tests send their own leases.
export async function withLayoutSaveGuard(base, route, body) {
  const match = /^\/api\/layouts\/([^/]+)\/save$/.exec(route);
  if (!match || !body || typeof body !== 'object') return body;
  const response = await fetch(base + '/api/layouts');
  const library = await response.json();
  const item = library.items.find(item => item.id === decodeURIComponent(match[1]));
  return { ...body, expectedWorkCopy: library.workCopy.token, expectedRevision: item?.revision };
}
