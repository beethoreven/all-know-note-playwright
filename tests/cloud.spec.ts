import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { LIN, MEI, OUTSIDER, agree, carryOn, cloudFile, cloudMedia, expect, googleWindow, hold, kept, openCloud, signIn, test, type Akn, type Json } from './app.ts';
import { FAKE_GOOGLE, type CloudFile } from './service.ts';

// ---------------------------------------------------------------- 雲端裡的東西，跟 App 上傳的一樣

const DAY = Date.parse('2026-12-10T04:00:00Z'); // 台北時間 12:00

/** 一則筆記。at：第幾分鐘改的，越大越新。 */
function note(title: string, { at = 0, body = [{ insert: '內文\n' }], id = randomUUID(), props = {}, ...change }: Json & { at?: number; body?: unknown; id?: string; props?: Record<string, string> } = {}): CloudFile {
  const updated = DAY + at * 60_000;
  return cloudFile(`akn_note_${id}.json`, {
    v: 1, id, title, body: JSON.stringify(body), created_at: DAY, updated_at: updated, content_rev: 'c', notebook: 'default', starred: false, tags: [],
    remind_at: null, trashed_at: null, deleted: false, meta_at: updated, meta_rev: 'm', ...change,
  }, { c: 'c', m: 'm', d: '0', u: String(updated), ...props });
}
const book = (id: string, name: string, change: Json = {}): CloudFile =>
  cloudFile(`akn_notebook_${id}.json`, { v: 1, id, name, starred: false, deleted: false, created_at: DAY, changed_at: DAY, rev: 'r', ...change }, { r: 'r', u: String(DAY) });
const embed = (kind: string, data: Json): Json => ({ insert: { [kind]: JSON.stringify(data) } });

const row = (page: Page, title: string) => page.getByRole('region', { name: '筆記清單' }).getByRole('link', { name: title });
const entry = (page: Page) => page.getByRole('region', { name: '筆記內容' });
const found = (page: Page) => page.locator('#found');
/** 讀過哪些檔案的內容，照順序。 */
const reads = (akn: Akn): string[] => akn.drive.seen.filter((r) => r.url.includes('alt=media')).map((r) => /files\/([^?]+)/.exec(r.url)![1]);

// ---------------------------------------------------------------- 登入

test('首頁有「看我的筆記」，不用先登入，也不用後端', { tag: ['@WEB-28', '@WEB-29'] }, async ({ page, akn }) => {
  akn.offline();
  akn.drive.accounts[MEI] = [note('買菜清單', { body: [{ insert: '雞蛋、牛奶\n' }] })];
  await page.goto(akn.site.url);
  await page.getByRole('link', { name: '看我的筆記' }).click();
  await expect(page).toHaveURL(`${akn.site.url}cloud.html`);
  await expect(page.getByText('只能看，不能改')).toBeVisible();
  await expect(page.getByText('內容不經過我們的伺服器')).toBeVisible();
  await page.getByRole('button', { name: '用 Google 登入' }).click();
  await agree(page, MEI);
  await row(page, '買菜清單').click();
  await expect(entry(page).getByText('雞蛋、牛奶')).toBeVisible();
  expect(akn.relay.seen, '完全沒有連後端').toEqual([]);
});

test('登入沒有完成時說明原因，可以再按一次', { tag: '@WEB-30' }, async ({ page, akn }) => {
  akn.drive.accounts[MEI] = [note('買菜清單')];
  const button = page.getByRole('button', { name: '用 Google 登入' });
  akn.site.rule = ({ url }) => (url.includes(FAKE_GOOGLE) ? 'drop' : undefined);
  await page.goto(`${akn.site.url}cloud.html`);
  await expect(page.getByText('無法載入 Google 的登入元件')).toBeVisible();
  akn.site.rule = () => undefined;

  await button.click();
  await googleWindow(page).getByRole('button', { name: '關掉視窗' }).click();
  await expect(page.getByText('Google 的視窗關掉了，還沒有登入。')).toBeVisible();

  await page.evaluate(() => { Object.assign(window, { google_window: 'blocked' }); });
  await button.click();
  await expect(page.getByText('瀏覽器擋下了 Google 的視窗')).toBeVisible();
  await page.evaluate(() => { Object.assign(window, { google_window: undefined }); });

  for (const scope of ['drive.appdata', 'drive.file']) {
    await button.click();
    await agree(page, MEI, scope);
    await expect(page.getByText('兩個權限都要勾選')).toBeVisible();
    expect(await kept(page)).toEqual([]);
  }
  await button.click();
  await agree(page, MEI);
  await expect(row(page, '買菜清單')).toBeVisible();
});

test('一小時內重新整理、關掉分頁、重開瀏覽器，都直接顯示內容', { tag: '@WEB-31' }, async ({ playwright, akn, launchOptions }, testInfo) => {
  akn.drive.accounts[MEI] = [note('買菜清單')];
  const open = () => playwright.chromium.launchPersistentContext(testInfo.outputPath('browser'), launchOptions);
  const first = await open();
  let page = first.pages()[0];
  await openCloud(page, akn.site);
  await page.reload();
  await expect(row(page, '買菜清單')).toBeVisible();
  const another = await first.newPage();
  await page.close();
  await another.goto(`${akn.site.url}cloud.html`);
  await expect(row(another, '買菜清單')).toBeVisible();
  await first.close();

  const second = await open();
  page = second.pages()[0];
  await page.goto(`${akn.site.url}cloud.html`);
  await expect(row(page, '買菜清單')).toBeVisible();
  await expect(page.getByRole('button', { name: '用 Google 登入' })).toBeHidden();
  await second.close();
});

test('滿一小時後還記得是誰，按一下「繼續」就接著讀', { tag: '@WEB-32' }, async ({ page, akn }) => {
  akn.drive.accounts[MEI] = [note('有圖', { body: [embed('note_image', { id: 'i1', w: 400, h: 300 }), { insert: '\n' }] }), cloudMedia('i1.jpg')];
  await page.clock.install();
  await openCloud(page, akn.site);
  await expect(row(page, '有圖')).toBeVisible();

  // 時間到了：重新整理也還記得帳號，不會變回沒登入。
  await page.clock.fastForward('01:00:00');
  await page.reload();
  await expect(carryOn(page)).toBeVisible();
  await expect(page.locator('#who')).toHaveText(MEI);
  await expect(page.getByRole('button', { name: '用 Google 登入' })).toBeHidden();
  await carryOn(page).click();
  await expect(row(page, '有圖')).toBeVisible();
  await expect(googleWindow(page), '不用重選帳號').toBeHidden();
  await expect(carryOn(page)).toBeHidden();

  // 看到一半 Google 說授權無效：已經顯示的留著，繼續之後圖片自己接著載入。
  akn.drive.endTokens();
  await row(page, '有圖').click();
  await expect(entry(page).getByText('按上面的「繼續」就會接著載入')).toBeVisible();
  await expect(row(page, '有圖')).toBeVisible();
  await carryOn(page).click();
  await expect(entry(page).locator('img')).toBeVisible();
});

test('登出後不留下任何東西，其他分頁也一起登出', { tag: '@WEB-33' }, async ({ page, context, akn }) => {
  akn.drive.accounts[MEI] = [note('買菜清單')];
  await openCloud(page, akn.site);
  await row(page, '買菜清單').click();
  const second = await context.newPage();
  await second.goto(`${akn.site.url}cloud.html`);
  await expect(row(second, '買菜清單')).toBeVisible();

  await page.getByRole('button', { name: '登出' }).click();
  for (const tab of [page, second]) {
    await expect(tab.getByRole('button', { name: '用 Google 登入' })).toBeVisible();
    await expect(tab.getByText('買菜清單')).toHaveCount(0);
    await expect(tab.getByText(MEI)).toHaveCount(0);
  }
  await expect(page, '網址也不留下是哪一則').toHaveURL(`${akn.site.url}cloud.html`);
  expect(await kept(page)).toEqual([]);
});

test('「繼續」時選了別的帳號，就改讀新的帳號', { tag: '@WEB-34' }, async ({ page, akn }) => {
  akn.drive.accounts[MEI] = [note('小美的筆記')];
  akn.drive.accounts[LIN] = [note('小林的筆記')];
  await page.addInitScript(() => { Object.assign(window, { google_window: 'choose' }); });
  await openCloud(page, akn.site);
  await expect(row(page, '小美的筆記')).toBeVisible();
  akn.drive.endTokens();
  await page.reload();
  await carryOn(page).click();
  await agree(page, LIN);
  await expect(row(page, '小林的筆記')).toBeVisible();
  await expect(page.getByText('小美的筆記')).toHaveCount(0);
  await expect(page.locator('#who')).toHaveText(LIN);
});

// ---------------------------------------------------------------- 只讀取，也不留下內容

test('對雲端硬碟只送讀取的請求，讀到的內容不存進瀏覽器', { tag: ['@WEB-35', '@WEB-36'] }, async ({ page, akn }) => {
  akn.drive.accounts[MEI] = [
    note('秘密的標題', { body: [{ insert: '秘密的內文\n' }, embed('note_image', { id: 'i1', w: 400, h: 300, original: { id: 'o1', ext: 'png', bytes: 9 } }), { insert: '\n' }] }),
    book('b1', '工作'), cloudFile('akn_profile.json', { v: 1, user_name: '小美' }), cloudMedia('i1.jpg'), cloudMedia('o1.png'),
  ];
  await openCloud(page, akn.site);
  await row(page, '秘密的標題').click();
  await entry(page).getByRole('button', { name: '圖片，點開放大' }).click();
  await expect(page.getByRole('dialog', { name: '圖片' })).toBeVisible();
  await expect.poll(() => reads(akn).length).toBe(5);
  await page.keyboard.press('Escape');
  await page.getByLabel('搜尋').fill('秘密');
  await page.getByLabel('記事本').selectOption('垃圾桶');

  expect([...new Set(akn.drive.seen.map((r) => r.method))]).toEqual(['GET']);
  const stored = await page.evaluate(async () => ({ databases: (await indexedDB.databases()).length, caches: (await caches.keys()).length, keys: Object.keys(localStorage) }));
  expect(stored).toEqual({ databases: 0, caches: 0, keys: ['akn_cloud'] });
  expect((await kept(page)).join()).not.toContain('秘密');
});

// ---------------------------------------------------------------- 讀了什麼

test('寫出雲端有幾則、最後一次修改的時間；沒有備份時說明', { tag: '@WEB-37' }, async ({ page, akn }) => {
  akn.drive.accounts[MEI] = [note('舊的', { at: 1 }), note('新的', { at: 5 }), note('刪掉的', { at: 9, deleted: true, props: { d: '1' } })];
  await openCloud(page, akn.site);
  await expect(found(page)).toHaveText('雲端有 2 則筆記，最後一次修改 2026/12/10 12:05。');
  await page.getByRole('button', { name: '登出' }).click();

  await page.getByRole('button', { name: '用 Google 登入' }).click();
  await agree(page, LIN);
  await expect(page.getByText('這個帳號的雲端硬碟裡沒有筆記的備份。')).toBeVisible();
  await expect(page.getByText('在手機 App 的設定打開「筆記與雲端同步」')).toBeVisible();
});

test('正在看的先讀，再來是最近改過的，邊讀邊顯示', { tag: '@WEB-38' }, async ({ page, akn }) => {
  const files = Array.from({ length: 40 }, (_, i) => note(`第 ${i} 則`, { at: i }));
  akn.drive.accounts[MEI] = files;
  akn.drive.page = 15; // 清單分成好幾頁
  await openCloud(page, akn.site);
  await expect(found(page)).toContainText('雲端有 40 則筆記');
  await expect(page.locator('#count')).toHaveText('40 則筆記');

  // 重新打開最舊的那一則：它要第一批就讀，其他的先不放行也看得到它。
  const oldest = files[0];
  akn.drive.seen = [];
  await page.goto(`${akn.site.url}cloud.html#note/${oldest.name.slice(9, -5)}`);
  await page.reload();
  await expect(entry(page).getByRole('heading', { name: '第 0 則' })).toBeVisible();
  await expect(page.locator('#count')).toHaveText('40 則筆記');
  const order = reads(akn).filter((id) => files.some((f) => f.id === id)).slice(-40);
  expect(order.indexOf(oldest.id), `在第一批裡：${order.map((id) => files.findIndex((f) => f.id === id))}`).toBeLessThan(16);
  expect(order.indexOf(files[39].id)).toBeLessThan(order.indexOf(files[5].id));
});

test('有的讀取失敗、有的看不懂：寫出幾則，可以重試，其他照常', { tag: '@WEB-39' }, async ({ page, akn }) => {
  const broken = note('一開始讀不到的');
  akn.drive.accounts[MEI] = [note('好的'), broken, note('比較新的 App 寫的', { v: 2 })];
  akn.drive.rule = ({ url }) => (url.includes(broken.id) ? 500 : undefined);
  await openCloud(page, akn.site);
  await expect(row(page, '好的')).toBeVisible();
  await expect(found(page)).toContainText('有 1 則看不懂，可能是比較新的 App 寫的。');
  await expect(found(page)).toContainText('有 1 則沒有讀到。', { timeout: 15_000 });
  akn.drive.rule = () => undefined;
  await found(page).getByRole('button', { name: '重試' }).click();
  await expect(row(page, '一開始讀不到的')).toBeVisible();
  await expect(found(page)).not.toContainText('沒有讀到');
});

test('連不上雲端硬碟時說明，可以重試', { tag: '@WEB-39' }, async ({ page, akn }) => {
  akn.drive.accounts[MEI] = [note('買菜清單')];
  akn.drive.rule = ({ url }) => (url.includes('spaces=') ? 'drop' : undefined);
  await openCloud(page, akn.site);
  await expect(found(page)).toContainText('連不上 Google 雲端硬碟', { timeout: 15_000 });
  akn.drive.rule = () => undefined;
  await found(page).getByRole('button', { name: '重試' }).click();
  await expect(row(page, '買菜清單')).toBeVisible();
});

// ---------------------------------------------------------------- 內容

test('內文照 App 的格式顯示，寫的東西只當文字', { tag: '@WEB-40' }, async ({ page, akn }) => {
  const evil = '<img src=x onerror="window.hacked=1"><b>粗</b>';
  akn.drive.accounts[MEI] = [note(evil, {
    tags: ['<i>標籤</i>'],
    body: [
      { insert: '大標題' }, { insert: '\n', attributes: { header: 1 } },
      { insert: evil + '\n' },
      { insert: '粗體', attributes: { bold: true } }, { insert: '斜體', attributes: { italic: true } }, { insert: '大字', attributes: { size: '20' } },
      { insert: '紅字', attributes: { color: '#B00020' } }, { insert: '底色', attributes: { background: '#FFF3B0' } }, { insert: '\n' },
      { insert: '第一' }, { insert: '\n', attributes: { list: 'ordered' } }, { insert: '裡面' }, { insert: '\n', attributes: { list: 'bullet', indent: 1 } }, { insert: '第二' }, { insert: '\n', attributes: { list: 'ordered' } },
      { insert: '引用的話' }, { insert: '\n', attributes: { blockquote: true } },
      { insert: '置中' }, { insert: '\n', attributes: { align: 'center' } },
      { insert: '好連結', attributes: { link: 'https://example.com/a' } }, { insert: '壞連結', attributes: { link: 'javascript:window.hacked=1' } }, { insert: '\n' },
      { insert: { note_divider: '' } }, { insert: '\n' },
      { insert: { note_future: '{}' } }, { insert: '\n' },
    ],
  })];
  await openCloud(page, akn.site);
  await page.getByRole('region', { name: '筆記清單' }).getByRole('link').click();
  const e = entry(page);
  await expect(e.getByRole('heading', { name: '大標題' })).toBeVisible();
  await expect(e.getByRole('heading', { name: evil })).toBeVisible();
  await expect(e.getByText(`#<i>標籤</i>`)).toBeVisible();
  await expect(e.locator('strong')).toHaveText('粗體');
  await expect(e.locator('em')).toHaveText('斜體');
  await expect(e.getByText('大字')).toHaveCSS('font-size', /^26\.6/);
  await expect(e.getByText('紅字')).toHaveCSS('color', 'rgb(176, 0, 32)');
  await expect(e.getByText('底色')).toHaveCSS('background-color', 'rgb(255, 243, 176)');
  await expect(e.locator('ol > li')).toHaveText([/^第一\s*裡面$/, '第二']);
  await expect(e.locator('ol ul > li')).toHaveText('裡面');
  await expect(e.locator('blockquote')).toHaveText('引用的話');
  await expect(e.getByText('置中')).toHaveCSS('text-align', 'center');
  await expect(e.getByRole('link', { name: '好連結' })).toHaveAttribute('href', 'https://example.com/a');
  await expect(e.getByText('壞連結')).toBeVisible();
  await expect(e.getByRole('link', { name: '壞連結' })).toHaveCount(0);
  await expect(e.locator('hr')).toHaveCount(1);
  await expect(e.getByText('這裡的內容要更新網站才能顯示')).toBeVisible();
  expect(await page.evaluate(() => 'hacked' in window)).toBe(false);
});

test('圖片、原圖、GIF 與影片：看到才載入，點了才下載大的', { tag: '@WEB-41' }, async ({ page, akn }) => {
  const small = cloudMedia('i1.jpg'), original = cloudMedia('o1.png'), gif = cloudMedia('g1.gif'), video = cloudMedia('v1.mp4', Buffer.alloc(5000));
  akn.drive.accounts[MEI] = [small, original, gif, video, cloudMedia('c1.jpg'), cloudMedia('c2.jpg'), note('有圖有影片', {
    body: [
      embed('note_image', { id: 'i1', w: 400, h: 300, original: { id: 'o1', ext: 'png', bytes: 9 } }), { insert: '\n' },
      embed('note_image', { id: 'missing', w: 400, h: 300 }), { insert: '\n' },
      embed('note_animation', { id: 'g1', ext: 'gif', cover: 'c1', w: 400, h: 300, bytes: 2 * 1024 * 1024 }), { insert: '\n' },
      embed('note_video', { id: 'v1', cover: 'c2', w: 400, h: 300, ms: 83000, bytes: 5000 }), { insert: '\n' },
    ],
  })];
  await openCloud(page, akn.site);
  await row(page, '有圖有影片').click();
  const e = entry(page);
  await expect(e.getByRole('button', { name: '圖片，點開放大' }).first().locator('img')).toBeVisible();
  await expect(e.getByText('還沒有備份到雲端')).toBeVisible();
  await expect(e.getByText('▶ GIF 2.0 MB')).toBeVisible();
  await expect(e.getByText('▶ 1:23')).toBeVisible();
  await expect.poll(() => reads(akn)).toContain(small.id);
  for (const big of [original, gif, video]) expect(reads(akn), '還沒點就不下載').not.toContain(big.id);

  const release = hold(akn.drive, (_method, url) => url.includes(original.id));
  await e.getByRole('button', { name: '圖片，點開放大' }).first().click();
  const viewer = page.getByRole('dialog', { name: '圖片' });
  await expect(viewer.getByRole('img'), '先顯示縮小的').toBeVisible();
  await expect(viewer.getByText('正在載入原圖…')).toBeVisible();
  release();
  await expect(viewer.getByText('原圖')).toBeHidden();
  expect(reads(akn)).toContain(original.id);
  await viewer.getByRole('button', { name: '關閉' }).click();

  await e.getByRole('button', { name: /^會動的圖片/ }).click();
  await expect.poll(() => reads(akn)).toContain(gif.id);
  await e.getByRole('button', { name: /^影片，長度 1:23/ }).click();
  await expect(e.locator('video')).toHaveAttribute('src', /^blob:/);
  expect(reads(akn)).toContain(video.id);
});

test('原圖的格式瀏覽器看不懂時說明，留著縮小的', { tag: '@WEB-41' }, async ({ page, akn }) => {
  akn.drive.accounts[MEI] = [cloudMedia('i1.jpg'), cloudMedia('o1.heic', Buffer.from('not a picture')), note('有原圖', { body: [embed('note_image', { id: 'i1', w: 400, h: 300, original: { id: 'o1', ext: 'heic', bytes: 9 } }), { insert: '\n' }] })];
  await openCloud(page, akn.site);
  await row(page, '有原圖').click();
  await entry(page).getByRole('button', { name: '圖片，點開放大' }).click();
  await expect(page.getByText('這個瀏覽器無法顯示這種格式的原圖，這是縮小的圖片。')).toBeVisible();
  await expect(page.getByRole('dialog', { name: '圖片' }).getByRole('img')).toBeVisible();
});

// ---------------------------------------------------------------- 找與看

test('重新整理停在同一則，上一頁回到清單', { tag: '@WEB-42' }, async ({ page, akn }) => {
  akn.drive.accounts[MEI] = [note('甲'), note('乙')];
  await openCloud(page, akn.site);
  await row(page, '甲').click();
  await expect(entry(page).getByRole('heading', { name: '甲' })).toBeVisible();
  await page.reload();
  await expect(entry(page).getByRole('heading', { name: '甲' })).toBeVisible();
  await row(page, '乙').click();
  await expect(entry(page).getByRole('heading', { name: '乙' })).toBeVisible();
  await page.goBack();
  await expect(entry(page).getByRole('heading', { name: '甲' })).toBeVisible();
  await page.goBack();
  await expect(entry(page).getByText('選一則筆記來看。')).toBeVisible();
  await page.goto(`${akn.site.url}cloud.html#note/${randomUUID()}`);
  await expect(entry(page).getByText('找不到這則筆記，可能已經刪除了。')).toBeVisible();
});

test('同名的檔案用較新的那一份，刪除的不顯示', { tag: '@WEB-43' }, async ({ page, akn }) => {
  const id = randomUUID();
  akn.drive.accounts[MEI] = [note('新的那份', { id, at: 9 }), note('舊的那份', { id, at: 1 }), note('刪掉的', { deleted: true, props: { d: '1' } })];
  await openCloud(page, akn.site);
  await expect(page.locator('#count')).toHaveText('1 則筆記');
  await expect(row(page, '新的那份')).toBeVisible();
});

test('記事本、星號、垃圾桶與搜尋', { tag: '@WEB-44' }, async ({ page, akn }) => {
  akn.drive.accounts[MEI] = [
    book('b1', '工作'), book('b2', '刪掉的本子', { deleted: true }),
    note('會議', { at: 5, notebook: 'b1', body: [{ insert: 'Project Alpha 的進度\n' }] }), note('旅行', { at: 4, starred: true, remind_at: DAY }), note('原本在別本', { at: 3, notebook: 'b2' }),
    note('', { at: 2, body: [{ insert: '\n第一行\n第二行\n' }] }), note('丟掉的', { at: 9, trashed_at: DAY }),
  ];
  await openCloud(page, akn.site);
  const titles = page.locator('#rows .item-head');
  await expect(titles).toHaveText(['會議', '旅行 ★', '原本在別本', '第一行']);
  await expect(row(page, '旅行')).toContainText('提醒');
  await expect(row(page, '會議')).toContainText('工作');
  await expect(row(page, '原本在別本'), '記事本刪掉了，歸到預設的').toContainText('我的記事本');
  const pick = page.getByLabel('記事本');
  await pick.selectOption('工作');
  await expect(titles).toHaveText(['會議']);
  await pick.selectOption('有星號的');
  await expect(titles).toHaveText(['旅行 ★']);
  await pick.selectOption('垃圾桶');
  await expect(titles).toHaveText(['丟掉的']);
  await pick.selectOption('全部筆記');
  await page.getByLabel('搜尋').fill('project ALPHA');
  await expect(titles).toHaveText(['會議']);
  await page.getByLabel('搜尋').fill('旅');
  await expect(titles).toHaveText(['旅行 ★']);
});

test('寬螢幕並排；手機寬度一次一個，不用左右捲動', { tag: '@WEB-45' }, async ({ page, akn }) => {
  const long = 'https://example.com/' + 'a'.repeat(200);
  akn.drive.accounts[MEI] = [cloudMedia('i1.jpg'), note(long, { tags: [long.slice(0, 60)], body: [{ insert: `${long}\n` }, embed('note_image', { id: 'i1', w: 3000, h: 800 }), { insert: '\n' }] })];
  await openCloud(page, akn.site);
  const list = page.getByRole('region', { name: '筆記清單' }), sideways = () => page.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => el.getBoundingClientRect().right > innerWidth + 1 && el.closest('dialog') === null).map((el) => `${el.tagName}.${el.className}`).slice(0, 5));
  await page.setViewportSize({ width: 1280, height: 800 });
  await list.getByRole('link').click();
  await expect(list).toBeVisible();
  await expect(entry(page)).toBeVisible();
  expect(await sideways(), '沒有東西超出右邊').toEqual([]);

  await page.setViewportSize({ width: 360, height: 740 });
  await expect(list).toBeHidden();
  await expect(entry(page).locator('img')).toBeVisible();
  expect(await sideways(), '沒有東西超出右邊').toEqual([]);
  await entry(page).getByRole('link', { name: '← 回清單' }).click();
  await expect(list).toBeVisible();
  await expect(entry(page)).toBeHidden();
  expect(await sideways(), '沒有東西超出右邊').toEqual([]);
});

test('首頁的登入說明去哪裡看自己的筆記', { tag: '@WEB-14' }, async ({ page, akn }) => {
  await page.goto(akn.site.url);
  await signIn(page, OUTSIDER);
  await expect(page.getByText('要看自己的筆記，請按「看我的筆記」。')).toBeVisible();
});
