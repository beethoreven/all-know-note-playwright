import type { Page } from '@playwright/test';
import { ADMIN, LIN, MEI, SECOND, addAdmin, asked, consoleLink, enterConsole, expect, font, googleButton, hold, kept, logBundle, newFont, openReport, openTab, opened, row, settle, tab, test, type Tab } from './app.ts';

const home = (page: Page) => page.getByRole('heading', { name: '你的筆記只在你手上' });
const TABS: Tab[] = ['字體', 'App 版本', '意見回饋', '管理員', '操作紀錄', '系統'];

// ---------------------------------------------------------------- 進入與離開

test('沒登入就打開後台，會回到首頁', { tag: '@ADM-1' }, async ({ page, akn }) => {
  await page.goto(`${akn.site.url}admin.html`);
  await expect(home(page)).toBeVisible();
  await expect(googleButton(page)).toBeVisible();
  await expect(tab(page, '字體')).toBeHidden();
});

test('登入狀態作廢後，打開後台會回到首頁；用到一半也一樣', { tag: '@ADM-2' }, async ({ page, akn }) => {
  await enterConsole(page, akn);
  const end = async () => { await akn.sql('DELETE FROM admin_sessions'); await akn.forget(); };
  await end();
  await page.goto(`${akn.site.url}admin.html`);
  await expect(home(page)).toBeVisible();

  await enterConsole(page, akn);
  await end();
  await tab(page, '管理員').click();
  await expect(home(page)).toBeVisible();
  await expect(googleButton(page)).toBeVisible();
});

test('不再是管理員時，打開後台會回到首頁', { tag: '@ADM-2' }, async ({ page, akn }) => {
  await (await akn.admin()).do('POST', '/admins', { email: SECOND });
  await enterConsole(page, akn, SECOND);
  await akn.sql('DELETE FROM admins');
  await akn.forget();
  await page.goto(`${akn.site.url}admin.html`);
  await expect(home(page)).toBeVisible();
  await expect(tab(page, '字體')).toBeHidden();
});

test('連不上後端時留在後台、不登出，恢復後直接能用', { tag: '@ADM-3' }, async ({ page, akn }) => {
  await enterConsole(page, akn);
  akn.offline();
  await page.reload();
  await expect(page.getByText('連不上後端')).toBeVisible();
  await expect(page).toHaveURL(/admin\.html$/);

  akn.online();
  await page.reload();
  await expect(page.getByRole('heading', { name: '字體清單' })).toBeVisible();
  await expect(page.getByText(ADMIN)).toBeVisible();
});

test('登出後回到首頁，原本的登入狀態作廢', { tag: ['@ADM-4', '@API-35'] }, async ({ page, akn }) => {
  await enterConsole(page, akn);
  const [token] = await kept(page);
  await page.getByRole('button', { name: '登出', exact: true }).click();
  await expect(home(page)).toBeVisible();
  await expect(googleButton(page)).toBeVisible();
  await page.goto(`${akn.site.url}admin.html`);
  await expect(home(page)).toBeVisible();

  expect((await (await akn.caller(token)).get('/all-know-note/api/admin/me')).status()).toBe(401);
  expect((await (await akn.caller()).post('/all-know-note/api/admin/logout')).status(), '沒帶登入狀態的登出').toBe(200);
});

test('連不上後端時，照樣登出這個瀏覽器', { tag: '@ADM-5' }, async ({ page, akn }) => {
  await enterConsole(page, akn);
  akn.offline();
  await page.getByRole('button', { name: '登出', exact: true }).click();
  await expect(home(page)).toBeVisible();
  await expect(googleButton(page)).toBeVisible();
  expect(await kept(page)).toEqual([]);
});

test('登出所有裝置：同一個帳號的每個瀏覽器都登出，別人不受影響', { tag: '@ADM-6' }, async ({ page, akn, visitor }) => {
  await (await akn.admin()).do('POST', '/admins', { email: SECOND });
  const [elsewhere, someoneElse] = [await visitor(), await visitor()];
  await enterConsole(page, akn);
  await enterConsole(elsewhere, akn);
  await enterConsole(someoneElse, akn, SECOND);

  await openTab(page, '系統');
  await asked(page, () => page.getByRole('button', { name: '登出所有裝置' }).click());
  await expect(googleButton(page)).toBeVisible();
  await expect(consoleLink(page)).toBeHidden();
  await tab(elsewhere, '管理員').click();
  await expect(googleButton(elsewhere)).toBeVisible();
  await openTab(someoneElse, '管理員');
});

// ---------------------------------------------------------------- 每個分頁都一樣的

test('六個分頁各有自己的內容，同時只顯示一個', { tag: '@ADM-7' }, async ({ page, akn }) => {
  await enterConsole(page, akn);
  const signs: Record<Tab, string> = { 字體: '目前發布', 'App 版本': '強制更新的原因', 意見回饋: '個資刪除請求', 管理員: '新增管理員', 操作紀錄: '只能看，不能改或刪', 系統: '重新載入快取' };
  for (const name of [...TABS.slice(1), TABS[0]]) {
    await openTab(page, name);
    for (const other of TABS) await expect(page.getByRole('main').getByText(signs[other]).first(), `在「${name}」看「${other}」的內容`).toBeVisible({ visible: other === name });
  }
});

test('慢的舊回應不會蓋掉新的畫面', { tag: '@ADM-8' }, async ({ page, akn }) => {
  await (await akn.phone(MEI)).sent({ description: '這是建議' });
  await (await akn.phone(LIN)).sent({ kind: 'problem', description: '這是問題' });
  await enterConsole(page, akn);
  await openTab(page, '意見回饋');
  const release = hold(akn.relay, (_method, url) => url.includes('kind=suggestion'));
  await page.getByLabel('類型').selectOption('提供建議');
  await page.getByLabel('類型').selectOption('遇到問題');
  await expect(row(page, '這是問題')).toBeVisible();
  await expect(row(page, '這是建議')).toBeHidden();

  const late = page.waitForEvent('requestfinished', (request) => request.url().includes('kind=suggestion'));
  release();
  await late;
  await settle(page);
  await expect(row(page, '這是問題')).toBeVisible();
  await expect(row(page, '這是建議')).toBeHidden();
  await expect(page.getByLabel('類型')).toHaveValue('problem');
});

test('失敗時顯示原因，打的內容留著', { tag: '@ADM-9' }, async ({ page, akn }) => {
  await (await akn.phone(MEI)).sent({ description: '要處理的' });
  await enterConsole(page, akn);
  const form = newFont(page);
  const long = '字'.repeat(41);
  await form.name.fill(long);
  await form.statement.fill('來源：某個網站');
  await form.add.click();
  await expect(page.getByText('字體名稱要是 1～40 個字')).toBeVisible();
  await expect(form.name).toHaveValue(long);
  await expect(form.statement).toHaveValue('來源：某個網站');

  await openTab(page, 'App 版本');
  await page.getByLabel('更新連結').fill('https://example.com/');
  await page.getByLabel('公告').fill('週末維護');
  await asked(page, () => page.getByRole('button', { name: '儲存' }).click());
  await expect(page.getByText('更新連結只能是')).toBeVisible();
  await expect(page.getByLabel('更新連結')).toHaveValue('https://example.com/');
  await expect(page.getByLabel('公告')).toHaveValue('週末維護');

  await openTab(page, '管理員');
  await addAdmin(page, '不是信箱', '新同事');
  await expect(page.getByText('Email 格式不對')).toBeVisible();
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('不是信箱');
  await expect(page.getByLabel('備註')).toHaveValue('新同事');

  await openTab(page, '意見回饋');
  const report = await openReport(page, '要處理的');
  const note = '備'.repeat(2001);
  await report.getByRole('textbox').fill(note);
  await report.getByRole('button', { name: '儲存' }).click();
  await expect(page.getByText('2000 字以內')).toBeVisible();
  await expect(report.getByRole('textbox')).toHaveValue(note);
});

test('七個動作會先問一次，取消就什麼都不做', { tag: '@ADM-10' }, async ({ page, akn }) => {
  const admin = await akn.admin();
  await admin.do('POST', '/admins', { email: SECOND });
  await admin.fontWithFile('甲字體');
  await admin.font('乙字體');
  await (await akn.phone(MEI)).sent({ description: '一則意見' });
  await enterConsole(page, akn);
  const writes = () => akn.relay.seen.filter((request) => !['GET', 'OPTIONS'].includes(request.method)).length;
  const before = writes();

  const click = (name: string) => () => page.getByRole('main').getByRole('button', { name, exact: true }).click();
  const actions: { where: Tab; what: string; ready?: () => Promise<unknown>; act: () => Promise<void> }[] = [
    { where: '字體', what: '發布字體', act: click('發布') },
    { where: '字體', what: '刪除字體', act: () => font(page, 2).remove.click() },
    { where: 'App 版本', what: '儲存 App 版本設定', act: click('儲存') },
    { where: '意見回饋', what: '刪除一則意見回饋', ready: () => openReport(page, '一則意見'), act: () => opened(page).getByRole('button', { name: '刪除' }).click() },
    { where: '意見回饋', what: '依 Email 刪除意見回饋', ready: () => page.getByPlaceholder('email@example.com').fill(MEI), act: click('全部刪除') },
    { where: '管理員', what: '移除管理員', act: click('移除') },
    { where: '系統', what: '登出所有裝置', act: click('登出所有裝置') },
  ];
  for (const { where, what, ready, act } of actions) {
    await openTab(page, where);
    await ready?.();
    expect(await asked(page, act, '取消'), what).toBeTruthy();
    await settle(page);
    expect(writes(), `${what}：取消後沒有送出修改`).toBe(before);
  }
});

test.describe('瀏覽器在紐約', () => {
  test.use({ timezoneId: 'America/New_York' });
  test('時間一律是台北時間', { tag: '@ADM-11' }, async ({ page, akn }) => {
    const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    const next = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
    await akn.stored({ description: '下午收到的', received_at: `${day}T08:22:00Z` });
    await akn.stored({ description: '半夜收到的', received_at: `${day}T20:30:00Z` });
    await enterConsole(page, akn);
    await openTab(page, '意見回饋');
    await expect(row(page, '下午收到的')).toContainText(`${day} 16:22 GMT+8`);
    await expect(row(page, '半夜收到的')).toContainText(`${next} 04:30 GMT+8`);
    await expect(await openReport(page, '半夜收到的')).toContainText(`${next} 04:30 GMT+8`);
  });
});

test('別人寫的內容只當文字顯示', { tag: '@ADM-12' }, async ({ page, akn }) => {
  const evil = '<img src=x onerror=window.hacked=1><b>粗</b>';
  const script = '"><script>window.hacked=1</script>';
  const admin = await akn.admin();
  await admin.do('POST', '/admins', { email: SECOND, note: evil });
  await admin.font(evil.slice(0, 40), { attribution: evil + script });
  await admin.do('PUT', '/app-config', { force_reason: script, announcement: evil });
  await (await akn.phone(MEI)).sent({
    kind: 'problem', description: `${evil}描述${script}`, device_model: evil, os_version: script, snapshot: { [evil]: script },
    attachment: logBundle({ logs: [{ t: evil, lv: script, c: evil, more: script }], logcat: evil, exit_reasons: [evil], native_crash: script }),
  });
  await enterConsole(page, akn);
  const clean = async (where: string) => {
    await settle(page);
    expect(await page.evaluate(() => 'hacked' in window), `${where}：沒有執行`).toBe(false);
    expect(await page.getByRole('main').locator('img, b, script').count(), `${where}：沒有變成元素`).toBe(0);
  };
  await expect(font(page, 1).name).toHaveValue(evil.slice(0, 40));
  await expect(font(page, 1).statement).toHaveValue(evil + script);
  await clean('字體');
  await openTab(page, 'App 版本');
  await expect(page.getByLabel('強制更新的原因')).toHaveValue(script);
  await expect(page.getByLabel('公告')).toHaveValue(evil);
  await clean('App 版本');
  await openTab(page, '意見回饋');
  await expect(row(page, '描述')).toContainText(evil);
  const report = await openReport(page, '描述');
  await expect(report).toContainText(`${evil}描述${script}`);
  await report.getByRole('textbox').fill(script);
  await report.getByRole('button', { name: '儲存' }).click();
  await expect(page.getByText('已儲存')).toBeVisible();
  await expect((await openReport(page, '描述')).getByRole('textbox')).toHaveValue(script);
  await clean('意見回饋');
  await openTab(page, '管理員');
  await expect(row(page, SECOND)).toContainText(evil);
  await clean('管理員');
  await openTab(page, '操作紀錄');
  await clean('操作紀錄');
});

test('每個欄位都有名稱', { tag: '@ADM-13' }, async ({ page, akn }) => {
  await (await akn.admin()).font('甲字體');
  await (await akn.phone(MEI)).sent({ description: '一則意見' });
  await enterConsole(page, akn);
  const unnamed: string[] = [];
  for (const name of [...TABS.slice(1), TABS[0]]) {
    await openTab(page, name);
    if (name === '意見回饋') await openReport(page, '一則意見');
    // 欄位裡的提示字一打字就不見，不算名稱。
    for (const field of await page.getByRole('main').locator('input, select, textarea').filter({ visible: true }).all()) {
      const [label, hint, what] = await field.evaluate((element: HTMLInputElement) => [
        [...(element.labels ?? [])].map((l) => l.textContent).join('') || element.getAttribute('aria-label') || '', element.placeholder ?? '', element.outerHTML.slice(0, 90)]);
      if (!label.trim()) unnamed.push(`${name}：${what}${hint && `（只有提示字「${hint}」）`}`);
    }
  }
  expect(unnamed).toEqual([]);
});

test('窄的螢幕不用左右捲動，每一欄都看得到', { tag: '@ADM-13' }, async ({ page, akn }) => {
  const admin = await akn.admin();
  // 中間沒有可以換行的地方。
  const address = `${'verylongname'.repeat(4)}@example.com`;
  const link = `https://example.com/${'x'.repeat(200)}`;
  await admin.do('POST', '/admins', { email: address, note: '備註'.repeat(30) });
  await (await akn.admin(address)).do('PUT', '/app-config', { announcement: '週末維護' });
  await admin.font('字'.repeat(40), { attribution: link });
  await (await akn.phone(address)).sent({ description: `沒有空白的長字串 ${link}`, device_model: 'Model-'.repeat(12) });
  await enterConsole(page, akn, address);
  const wants: [Tab, string[]][] = [
    ['App 版本', [address]],
    ['系統', []],
    ['字體', []],
    ['意見回饋', ['提供建議', '新的', '沒有空白的長字串', 'App 1.3.0', 'Model-', 'GMT+8']],
    ['管理員', [address, '備註備註', '移除', '環境變數設定']],
    ['操作紀錄', [ADMIN, '新增管理員', address, '成功', 'GMT+8']],
  ];
  for (const width of [880, 360]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [name, texts] of wants) {
      await openTab(page, name);
      for (const text of texts) await expect(page.getByRole('main').getByText(text).filter({ visible: true }).first(), `${width}：${name}的「${text}」`).toBeVisible();
      if (name === '意見回饋') await expect(await openReport(page, '沒有空白的長字串')).toContainText(address);
      const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('main, main *')]
        .filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && (e === document.documentElement || ['auto', 'scroll'].includes(getComputedStyle(e).overflowX)))
        .map((e) => `${e.tagName}.${e.className} ${e.scrollWidth} > ${e.clientWidth}`));
      expect.soft(wide, `${width}：${name}要左右捲動的地方`).toEqual([]);
    }
  }
});

test('快取沒有跟著更新時要說明，重新載入後 App 拿到新的', { tag: '@ADM-14' }, async ({ page, akn }) => {
  const phone = await akn.phone(MEI);
  await (await akn.admin()).fontWithFile('甲字體');
  await enterConsole(page, akn);
  await akn.cache({ works: false });
  const stale = /App 還會拿到舊的.*重新載入快取/;
  await asked(page, () => page.getByRole('button', { name: '發布', exact: true }).click());
  await expect(page.getByText(/已發布/).and(page.getByText(stale))).toBeVisible();
  await openTab(page, 'App 版本');
  await page.getByLabel('公告').fill('週末維護');
  await asked(page, () => page.getByRole('button', { name: '儲存' }).click());
  await expect(page.getByText(/已儲存/).and(page.getByText(stale))).toBeVisible();
  expect(await phone.checked()).toMatchObject({ announcement: '', fonts: { status: 'none' } });

  await akn.cache({ works: true });
  await openTab(page, '系統');
  await page.getByRole('button', { name: '重新載入快取' }).click();
  await expect(page.getByText('已重新載入')).toBeVisible();
  expect(await phone.checked()).toMatchObject({ announcement: '週末維護', fonts: { status: 'updated' } });
});

test('按下登出就馬上不是登入狀態，不等後端', { tag: '@ADM-50' }, async ({ page, akn }) => {
  await page.clock.install();
  await enterConsole(page, akn);
  akn.relay.rule = ({ url }) => (url.endsWith('/api/admin/logout') ? 'hang' : undefined);
  await page.getByRole('button', { name: '登出', exact: true }).click();
  expect(await kept(page), '按下去的那一刻').toEqual([]);
  await page.clock.runFor(10_000);
  await expect(home(page)).toBeVisible();
  await expect(googleButton(page)).toBeVisible();
});
