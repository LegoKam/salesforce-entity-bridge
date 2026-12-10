/**
 * App Builder (Adobe I/O Runtime) URL check shared by the authoring plugin and
 * the sf-form block. Only https URLs on a plain Runtime hostname under the web
 * action path are accepted: no credentials, custom port, query or fragment.
 */

const RUNTIME_HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:adobeioruntime\.net|adobeio-static\.net)$/;
const WEB_ACTION_PATH = /^\/api\/v1\/web\/[A-Za-z0-9_.@-]+(?:\/[A-Za-z0-9_.@-]+)*\/?$/;

/** @returns {URL|null} the parsed URL when it is an allowed Runtime web action URL. */
export function parseRuntimeUrl(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (url.search || url.hash) return null;
  if (!RUNTIME_HOST.test(url.hostname)) return null;
  if (!WEB_ACTION_PATH.test(url.pathname)) return null;
  return url;
}

export function isRuntimeUrl(value) {
  return parseRuntimeUrl(value) !== null;
}
