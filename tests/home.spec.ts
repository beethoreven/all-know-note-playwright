import { expect, test } from './app.ts';

test('沒登入、後端不在線上，首頁的內容都看得到', { tag: '@WEB-1' }, async ({ page, akn }) => {
  akn.offline();
  await page.goto(akn.site.url);
  await expect(page.getByText('不會把手機塞滿的筆記本')).toBeVisible();
  for (const name of ['你的筆記只在你手上', '下載', '字體']) await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
});

test('三個頁籤與網址互相對應', { tag: '@WEB-2' }, async ({ page, akn }) => {
  const intro = page.getByRole('heading', { name: '你的筆記只在你手上' });
  const documents = [
    { tab: '使用者條款', doc: 'terms', heading: page.getByRole('heading', { name: '一、本 App 是什麼' }) },
    { tab: '隱私權政策', doc: 'privacy', heading: page.getByRole('heading', { name: '一句話說明' }) },
  ];
  const onlyShows = async (doc: string) => {
    await expect(intro).toBeVisible({ visible: doc === '' });
    for (const d of documents) await expect(d.heading).toBeVisible({ visible: d.doc === doc });
    await expect(page).toHaveURL(akn.site.url + (doc && `?doc=${doc}`));
  };

  await page.goto(akn.site.url);
  await onlyShows('');
  for (const d of documents) {
    await page.getByRole('button', { name: d.tab }).click();
    await onlyShows(d.doc);
  }
  await page.getByRole('button', { name: '介紹' }).click();
  await onlyShows('');

  for (const d of documents) {
    await page.goto(`${akn.site.url}?doc=${d.doc}`);
    await onlyShows(d.doc);
  }
});

test('網址的 doc 是別的值時顯示介紹', { tag: '@WEB-3' }, async ({ page, akn }) => {
  await page.goto(`${akn.site.url}?doc=abc`);
  await expect(page.getByRole('heading', { name: '你的筆記只在你手上' })).toBeVisible();
  await expect(page).toHaveURL(akn.site.url);
});

test('下載按鈕連到對的 Release 檔案', { tag: '@WEB-4' }, async ({ page, akn }) => {
  akn.site.config = { apkVersion: '9.8.7' };
  await page.goto(akn.site.url);
  await expect(page.getByRole('link', { name: '下載最新版全知筆記' })).toHaveAttribute('href', /^https:\/\/github\.com\/[\w-]+\/all-know-note-app\/releases\/download\/v9\.8\.7\/all-know-note-9\.8\.7\.apk$/);
  await expect(page.getByText('版本 9.8.7')).toBeVisible();
  await expect(page.getByText('安裝不明應用程式')).toBeVisible();
  await expect(page.getByText('準備中')).toBeHidden();
});

test('沒有版本號時寫準備中', { tag: '@WEB-5' }, async ({ page, akn }) => {
  akn.site.config = { apkVersion: '' };
  await page.goto(akn.site.url);
  await expect(page.getByText('Android 安裝檔準備中。')).toBeVisible();
  await expect(page.getByRole('link', { name: '下載最新版全知筆記' })).toBeHidden();
});

test('Google Play 的說明或按鈕', { tag: '@WEB-6' }, async ({ page, akn }) => {
  const notYet = page.getByText('目前尚未在 Google Play 上架。');
  const button = page.getByRole('link', { name: '到 Google Play 下載' });
  akn.site.config = { playUrl: '' };
  await page.goto(akn.site.url);
  await expect(notYet).toBeVisible();
  await expect(button).toBeHidden();

  akn.site.config = { playUrl: 'https://play.google.com/store/apps/details?id=example' };
  await page.reload();
  await expect(button).toHaveAttribute('href', 'https://play.google.com/store/apps/details?id=example');
  await expect(notYet).toBeHidden();
});

test('字體清單與授權要求的來源', { tag: '@WEB-7' }, async ({ page, akn }) => {
  await page.goto(akn.site.url);
  await expect(page.getByRole('listitem').filter({ hasText: '內建 Noto Sans TC' })).toBeVisible();
  // 來源這一句是授權要求的原文，一個字都不能改。
  await expect(page.getByRole('listitem').filter({ hasText: '全字庫正楷體' })).toContainText('來源：數位發展部，CNS11643中文標準交換碼全字庫網站，https://www.cns11643.gov.tw');
  await expect(page.getByRole('link', { name: 'https://www.cns11643.gov.tw' })).toHaveAttribute('href', 'https://www.cns11643.gov.tw');
});

test('深色或淺色跟著系統', { tag: '@WEB-8' }, async ({ page, akn }) => {
  await page.goto(akn.site.url);
  const brightness = (property: 'backgroundColor' | 'color') => page.evaluate((name) => {
    const [r, g, b] = getComputedStyle(document.body)[name].match(/\d+/g)!.map(Number);
    return (r + g + b) / 3;
  }, property);
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await brightness('backgroundColor')).toBeLessThan(70);
  expect(await brightness('color')).toBeGreaterThan(180);
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await brightness('backgroundColor')).toBeGreaterThan(180);
  expect(await brightness('color')).toBeLessThan(70);
});
