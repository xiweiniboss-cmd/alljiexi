// Production only. A token issued for one hostname is not valid on the other.
const origins = new Set(['https://alljiexi.pages.dev', 'https://mifan.loc.cc']);
export function productionHost(request) {
  const url = new URL(request.url);
  return origins.has(url.origin) && !url.username && !url.password ? url.hostname : null;
}
