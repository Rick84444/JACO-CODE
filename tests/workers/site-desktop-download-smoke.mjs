import { pathToFileURL } from 'node:url';
export const VERSION = '0.25.31';
export const SHA256 = '61936e1f8a5e279449c2915d2e5ee7a4aded0b8b0e40d816c328faecb92d337d';
export const SIZE = 191756287;
export const FILE = `JACO-Setup-${VERSION}-win-x64.exe`;
export const ASSET = `https://github.com/Rick84444/JACO-CODE/releases/download/v${VERSION}/${FILE}`;
export const ALIASES = ['/download/jaco-setup.exe','/download/JACO-Setup.exe'];
const ORIGINS = new Set(['https://jacocode.com','https://github.com','https://release-assets.githubusercontent.com','https://objects.githubusercontent.com']);
const check = (v,reason) => { if (!v) throw new Error(reason); };
async function follow(url,method,fetcher,expectedFirst) {
  for (let hop=0;hop<7;hop++) {
    check(ORIGINS.has(new URL(url).origin),'UNEXPECTED_REDIRECT_ORIGIN');
    const r=await fetcher(url,{method,redirect:'manual'});
    if (hop===0 && expectedFirst) check(r.status===302 && r.headers.get('location')===expectedFirst,'WRONG_INSTALLER_REDIRECT');
    if (r.status>=300 && r.status<400) {
      const location=r.headers.get('location');
      check(location,'MISSING_REDIRECT_LOCATION');
      url=new URL(location,url).href;
    } else {
      check(r.status===200,'FINAL_TARGET_HTTP_'+r.status);
      return r;
    }
  }
  throw new Error('TOO_MANY_REDIRECTS');
}
export async function verifyBinary(url, fetcher=fetch, expectedFirst) {
  const r=await follow(url,'HEAD',fetcher,expectedFirst);
  check(/^(application\/octet-stream|application\/x-msdownload)(;|$)/i.test(r.headers.get('content-type')||''),'FINAL_TARGET_NOT_BINARY');
  check(Number(r.headers.get('content-length'))===SIZE,'FINAL_TARGET_WRONG_LENGTH');
}
export async function verifyRelease(fetcher=fetch) {
  await verifyBinary(ASSET,fetcher);
  const c=await follow(ASSET+'.sha256','GET',fetcher);
  check((await c.text()).trim()===SHA256+'  '+FILE,'CHECKSUM_MISMATCH');
  const r=await follow(ASSET+'.receipt.json','GET',fetcher);
  const receipt=await r.json();
  check(receipt.sha256===SHA256 && receipt.file===FILE && receipt.version===VERSION,'RECEIPT_MISMATCH');
}
export async function verifyLive(fetcher=fetch) {
  await verifyRelease(fetcher);
  for(const path of ALIASES) await verifyBinary('https://jacocode.com'+path,fetcher,ASSET);
  const page=await fetcher('https://jacocode.com/link/install.html');
  check(page.status===200,'INSTALL_PAGE_HTTP_'+page.status);
  const html=await page.text();
  check(html.includes('href="/download/JACO-Setup.exe"') && html.includes(ASSET+'.sha256') && html.includes(ASSET+'.receipt.json'),'INSTALL_PAGE_RELEASE_LINK_MISMATCH');
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const mode=process.argv[2];
  check(['--asset-only','--live'].includes(mode),'EXPECTED_VERIFICATION_MODE');
  await (mode==='--live'?verifyLive():verifyRelease());
  console.log('Verified Desktop',VERSION,FILE,SIZE,SHA256,mode);
}
