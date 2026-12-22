/** The address a read is made at. Undefined and empty params are dropped, so
 *  `?status=undefined` never reaches the server as a literal string. */
export function requestKey(url: string, params?: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v !== undefined && v !== "") search.set(k, v);
  }
  const qs = search.toString();
  return qs ? `${url}?${qs}` : url;
}

/** The same read whatever order its params were written in. */
export function seedKey(key: string): string {
  const [path, qs] = key.split("?");
  if (!qs) return path;
  const search = new URLSearchParams(qs);
  search.sort();
  return `${path}?${search}`;
}
