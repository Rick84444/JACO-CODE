// Read-only public portal smoke test. Does not authenticate or verify a hosted IDE.
import { pathToFileURL } from 'node:url';

const entry = 'https://jacocode.com/cloud';
const preview = 'https://jaco-cloud-relay-validation.onrender.com/link/remote.html';

export async function verifyCloudEntry(fetcher = fetch) {
  async function get(url) {
    return fetcher(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(15000), credentials: 'omit' });
  }
  let portal = 'UNREACHABLE', relay = 'UNREACHABLE';
  try {
    const response = await get(entry);
    portal = response.status === 302 && response.headers.get('location') === preview
      ? 'PASS' : response.status === 302 ? 'WRONG_DESTINATION' : 'HTTP_' + response.status;
    await response.body?.cancel();
  } catch { /* Fail closed without logging URLs or response contents. */ }
  try {
    const response = await get(preview);
    if (response.status !== 200) {
      relay = 'HTTP_' + response.status;
      await response.body?.cancel();
    } else if (!/^text\/html(?:;|$)/i.test(response.headers.get('content-type') || '')) {
      relay = 'UNEXPECTED_CONTENT';
      await response.body?.cancel();
    } else {
      const body = await response.text();
      relay = /<title>JACO Remote[^<]*<\/title>/i.test(body) &&
        /src="\/link\/remote\.js"/.test(body) ? 'PASS' : 'UNEXPECTED_CONTENT';
    }
  } catch { /* Independent result, even if the portal failed. */ }
  return { ok: portal === 'PASS' && relay === 'PASS', portal, relay, authenticatedRuntime: 'NOT_TESTED' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await verifyCloudEntry();
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
