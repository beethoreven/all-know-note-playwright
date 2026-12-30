import type { Page } from '@playwright/test';
import http from 'node:http';
import { ADMIN, consoleLink, expect, openCloud, openTab, signIn, test, type Akn } from './app.ts';
import { FAKE_GOOGLE } from './service.ts';

/** 在網頁裡試著連別的地方、載入別的程式、執行行內程式，回傳哪些成功了、哪些被頁面的設定擋下。 */
const probe = (page: Page, other: string, backend: string) => page.evaluate(async ([other, backend]) => {
  const blocked: string[] = [];
  document.addEventListener('securitypolicyviolation', (event) => { blocked.push(event.effectiveDirective); });
  const connects = (url: string) => fetch(url, { mode: 'no-cors' }).then(() => true, () => false);
  const loads = (fill: (script: HTMLScriptElement) => void) => new Promise<boolean>((done) => {
    const script = document.createElement('script');
    script.onload = () => done(true);
    script.onerror = () => done(false);
    fill(script);
    document.head.append(script);
    setTimeout(() => done('ranInline' in window), 1000);
  });
  return {
    other: await connects(`${other}/x`), backend: await connects(`${backend}/all-know-note/ready`),
    script: await loads((script) => { script.src = `${other}/x.js`; }), inline: await loads((script) => { script.textContent = 'window.ranInline = true'; }),
    blocked,
  };
}, [other, backend]);

test('每一頁只能連允許的地方，不能執行行內程式', { tag: '@WEB-23' }, async ({ page, akn }) => {
  // 真的有在聽、什麼都答應的另一個網站：連不上一定是頁面自己擋的。
  const other = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*' }).end('window.fromOutside = true'); });
  await new Promise<void>((done) => { other.listen(0, '127.0.0.1', done); });
  const address = `http://127.0.0.1:${(other.address() as { port: number }).port}`;
  try {
    await page.goto(akn.site.url);
    await signIn(page, ADMIN);
    await expect(consoleLink(page)).toBeVisible();
    const pages = { 'index.html': true, 'legal.html?doc=terms': false, 'admin.html': true, 'cloud.html': false };
    for (const [name, backend] of Object.entries(pages)) {
      await page.goto(akn.site.url + name);
      const result = await probe(page, address, akn.relay.origin);
      expect(result, name).toMatchObject({ other: false, script: false, inline: false, backend });
      expect(result.blocked, name).toEqual(expect.arrayContaining(['connect-src', 'script-src-elem']));
    }
  } finally {
    other.close();
  }
});

test('沒有廣告與分析工具：每一頁只連自己的網站、後端與 Google 登入', { tag: '@WEB-24' }, async ({ page, context, akn }) => {
  const who = (url: string, { site, relay, drive }: Akn) => {
    if (url.startsWith(relay.origin)) return '後端';
    if (url.startsWith(drive.origin)) return 'Google 雲端硬碟';
    if (!url.startsWith(site.origin)) return url;
    const name = site.nameOf(url);
    return name === FAKE_GOOGLE ? 'Google 登入' : site.original(name) ? '網站' : `網站上沒有的檔案 ${name}`;
  };
  let seen = new Set<string>();
  context.on('request', (request) => { if (!request.url().startsWith('data:')) seen.add(who(request.url(), akn)); });
  const visited = async (action: () => Promise<unknown>) => { seen = new Set(); await action(); await page.waitForLoadState('networkidle'); return [...seen].sort(); };

  expect(await visited(async () => { await page.goto(akn.site.url); await signIn(page, ADMIN); await expect(consoleLink(page)).toBeVisible(); }), '首頁').toEqual(['Google 登入', '後端', '網站'].sort());
  expect(await visited(() => page.goto(`${akn.site.url}legal.html?doc=privacy`)), '條款頁').toEqual(['網站']);
  expect(await visited(async () => {
    await page.goto(`${akn.site.url}admin.html`);
    for (const name of ['App 版本', '意見回饋', '管理員', '操作紀錄', '系統', '字體'] as const) await openTab(page, name);
  }), '後台').toEqual(['後端', '網站'].sort());
  expect(await visited(() => openCloud(page, akn.site)), '看筆記').toEqual(['Google 登入', 'Google 雲端硬碟', '網站'].sort());
  expect(await context.cookies()).toEqual([]);
});
