/** Returns the grid release to fetch, unless it has already been requested by this page URL. */
export function versionRefreshTarget(
  browserVersion: string,
  serverVersion: string | undefined,
  pageQuery: string,
): string | null {
  const version = serverVersion?.trim();
  if (!version || version === browserVersion) return null;
  const params = new URLSearchParams(pageQuery);
  return params.get('v') === version && params.has('t') ? null : version;
}
