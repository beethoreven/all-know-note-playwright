import type { Page } from '@playwright/test';
import { gunzipSync } from 'node:zlib';
import { MB, MEI, asked, chooseFile, edit, enterConsole, expect, font, fontFile, hold, newFont, openTab, settle, test, type Akn } from './app.ts';

const pending = (page: Page) => page.getByText('草稿有未發布的修改');
const publish = (page: Page) => asked(page, () => page.getByRole('button', { name: '發布', exact: true }).click());
const uploads = (akn: Akn) => akn.relay.seen.filter((request) => request.method === 'POST' && request.url.endsWith('/file'));

test('字體的欄位與檔案大小', { tag: '@ADM-15' }, async ({ page, akn }) => {
  const admin = await akn.admin();
  await admin.font('霞鶩文楷', { sort: 7, licensed: true, attribution: '來源：某個網站' });
  await admin.font('還沒有檔案的字體', { sort: 8 });
  // 裡面的字體 3 MB，大部分是空白，壓縮後大約 1 MB。
  const file = fontFile({ zeros: 2 * MB, noise: MB });
  expect(gunzipSync(file).length / MB).toBeCloseTo(3, 1);
  await admin.upload(1, file);
  await enterConsole(page, akn);

  const first = font(page, 1);
  await expect(first.name).toHaveValue('霞鶩文楷');
  await expect(first.sort).toHaveValue('7');
  await expect(first.licensed).toBeChecked();
  await expect(first.disabled).not.toBeChecked();
  await expect(first.statement).toHaveValue('來源：某個網站');
  await expect(first.block).toContainText('安裝後 3.0 MB，下載 1.0 MB');
  await expect(first.block).not.toContainText('還沒上傳');
  await expect(font(page, 2).block).toContainText('還沒上傳');
  await expect(font(page, 2).licensed).not.toBeChecked();
});

test('修改先存成草稿，發布後 App 才拿到；沒發布的修改會標出來', { tag: ['@ADM-16', '@ADM-17'] }, async ({ page, akn }) => {
  await (await akn.admin()).fontWithFile('舊名稱');
  const phone = await akn.phone(MEI);
  await enterConsole(page, akn);
  await publish(page);
  await expect(page.getByText('已發布版本')).toBeVisible();
  const before = (await phone.checked()).fonts;
  await expect(page.getByText(`目前發布：${before.version}`)).toBeVisible();
  await expect(pending(page)).toBeHidden();

  await edit(font(page, 1).name, '新名稱');
  await expect(page.getByText('已存成草稿')).toBeVisible();
  await expect(pending(page)).toBeVisible();
  expect((await phone.checked()).fonts.content.fonts[0].name, '還沒發布').toBe('舊名稱');

  await publish(page);
  await expect(pending(page)).toBeHidden();
  const after = (await phone.checked({ fonts_version: before.version })).fonts;
  expect(after).toMatchObject({ status: 'updated', content: { fonts: [{ id: 1, name: '新名稱' }] } });
  await expect(page.getByText(`目前發布：${after.version}`)).toBeVisible();
});

test('編號不重複使用，發布過的不能刪除', { tag: '@ADM-18' }, async ({ page, akn }) => {
  const admin = await akn.admin();
  await admin.fontWithFile('發布過的');
  await admin.publish();
  await admin.font('要刪掉的');
  await enterConsole(page, akn);
  await asked(page, () => font(page, 2).remove.click());
  await expect(page.getByText('已刪除')).toBeVisible();
  await expect(page.getByText('ID 2', { exact: true })).toBeHidden();

  await newFont(page).name.fill('後來新增的');
  await newFont(page).add.click();
  await expect(font(page, 3).name).toHaveValue('後來新增的');
  await expect(page.getByText('ID 2', { exact: true })).toBeHidden();

  await expect(font(page, 1).remove).toBeHidden();
  const refused = await admin.call('DELETE', '/fonts/1');
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error).toContain('只能停用');
  await font(page, 1).disabled.check();
  await expect(page.getByText('已存成草稿')).toBeVisible();
  expect((await admin.fonts()).find((f) => f.id === 1)).toMatchObject({ name: '發布過的', disabled: true });
});

test('只收 gz 檔', { tag: '@ADM-19' }, async ({ page, akn }) => {
  await (await akn.admin()).font('甲字體');
  await enterConsole(page, akn);
  await chooseFile(font(page, 1).file, fontFile(), 'font.otf');
  await expect(page.getByText('請上傳字體瘦身工具產生的 .otf.gz')).toBeVisible();
  await settle(page);
  expect(uploads(akn)).toHaveLength(0);
  await expect(font(page, 1).block).toContainText('還沒上傳');
});

test('上傳中一直看得到進度，不能重複上傳', { tag: '@ADM-20' }, async ({ page, akn }) => {
  const admin = await akn.admin();
  await admin.font('上傳中的');
  await admin.fontWithFile('另一個');
  await enterConsole(page, akn);
  await akn.github('hold');
  await chooseFile(font(page, 1).file);
  const uploading = async (when: string) => {
    await expect(font(page, 1).progress, when).toBeVisible();
    await expect(font(page, 1).file, when).toBeDisabled();
    await expect(font(page, 2).progress, when).toBeHidden();
  };
  await uploading('剛開始');
  await edit(font(page, 2).name, '改了名稱');
  await expect(page.getByText('已存成草稿')).toBeVisible();
  await uploading('改了別的字體之後');
  await publish(page);
  await expect(page.getByText('已發布版本')).toBeVisible();
  await uploading('發布之後');
  await openTab(page, '系統');
  await openTab(page, '字體');
  await uploading('切換分頁回來之後');

  await akn.github('ok');
  await expect(page.getByText('已上傳，記得按「發布」')).toBeVisible();
  await expect(font(page, 1).progress).toBeHidden();
  await expect(font(page, 1).file).toBeEnabled();
  expect(uploads(akn)).toHaveLength(1);
});

test('上傳不論怎麼結束，都能再上傳', { tag: '@ADM-21' }, async ({ page, akn }) => {
  // 逾時要等 15 分鐘，中斷是瀏覽器自己做的：留著進行中的上傳，由案例讓它提早逾時或中斷。
  await page.addInitScript(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) { Object.assign(window, { upload: this }); send.call(this, body); };
  });
  await (await akn.admin()).font('甲字體');
  await enterConsole(page, akn);
  const { file, progress } = font(page, 1);
  const ready = async (message: string) => {
    await expect(page.getByText(message)).toBeVisible();
    await expect(progress).toBeHidden();
    await expect(file).toBeEnabled();
  };

  await chooseFile(file, fontFile({ start: 'nope' }));
  await ready('解壓後不是字體檔');

  akn.relay.rule = ({ url }) => (url.endsWith('/file') ? 'drop' : undefined);
  await chooseFile(file);
  await ready('連不上後端');
  akn.relay.rule = () => undefined;

  for (const [end, message] of [['timeout', '上傳太久沒有完成'], ['abort', '上傳被中斷了']] as const) {
    await akn.github('hold');
    await chooseFile(file);
    await expect(progress).toBeVisible();
    await page.evaluate((how) => { const { upload } = window as unknown as { upload: XMLHttpRequest }; if (how === 'abort') upload.abort(); else upload.timeout = 1; }, end);
    await ready(message);
    await akn.github('ok');
  }

  await chooseFile(file);
  await ready('已上傳，記得按「發布」');
  await chooseFile(file);
  await expect(progress).toBeHidden();
  await expect(file).toBeEnabled();
});

test('沒有設定 GitHub repo 時停用上傳，其他照常', { tag: '@ADM-22' }, async ({ page, akn }) => {
  await akn.config({ fonts_repo: '' });
  await (await akn.admin()).font('甲字體');
  await enterConsole(page, akn);
  await expect(page.getByText('後端還沒設定字體的 GitHub repo')).toBeVisible();
  await expect(font(page, 1).file).toBeDisabled();
  await edit(font(page, 1).name, '乙字體');
  await expect(page.getByText('已存成草稿')).toBeVisible();
  await page.reload();
  await expect(font(page, 1).name).toHaveValue('乙字體');
});

test('別的儲存完成，不會清掉正在打的字', { tag: '@ADM-23' }, async ({ page, akn }) => {
  const admin = await akn.admin();
  await admin.font('甲字體');
  await admin.font('乙字體');
  await enterConsole(page, akn);
  const release = hold(akn.relay, (method, url) => method === 'PATCH' && url.endsWith('/fonts/1'));
  await font(page, 1).name.fill('甲的新名稱');
  await font(page, 2).statement.click();
  await page.keyboard.type('打到一半');
  const redrawn = page.waitForResponse((reply) => reply.url().endsWith('/api/admin/fonts') && reply.request().method() === 'GET');
  release();
  await (await redrawn).finished();
  await settle(page);
  await expect(font(page, 2).statement).toBeFocused();
  await page.keyboard.type('，接著打完');
  await expect(font(page, 2).statement).toHaveValue('打到一半，接著打完');
  await font(page, 2).statement.press('Tab');
  await expect.poll(async () => (await admin.fonts()).map((f) => [f.name, f.attribution])).toEqual([['甲的新名稱', ''], ['乙字體', '打到一半，接著打完']]);

  const form = newFont(page);
  await form.name.fill('新增到一半');
  await form.statement.fill('還沒送出的說明');
  await edit(font(page, 1).sort, '5');
  await expect.poll(async () => (await admin.fonts()).find((f) => f.id === 1).sort).toBe(5);
  await settle(page);
  await expect(form.name).toHaveValue('新增到一半');
  await expect(form.statement).toHaveValue('還沒送出的說明');
  await form.add.click();
  await expect(font(page, 3).name).toHaveValue('新增到一半');
});

test('「有授權」只是標示；說明照原樣給 App', { tag: '@ADM-24' }, async ({ page, akn }) => {
  await enterConsole(page, akn);
  const statement = '來源：某個字體專案\n授權：SIL Open Font License 1.1 & <OFL>';
  for (const [name, text] of [['沒勾授權的', statement], ['說明留空的', '']]) {
    await newFont(page).name.fill(name);
    await newFont(page).statement.fill(text);
    await newFont(page).add.click();
    await expect(page.getByText('已新增')).toBeVisible();
    await settle(page);
  }
  for (const id of [1, 2]) {
    await chooseFile(font(page, id).file);
    await expect(font(page, id).block).not.toContainText('還沒上傳');
  }
  await publish(page);
  await expect(page.getByText('已發布版本')).toBeVisible();
  const { fonts } = (await (await akn.phone(MEI)).checked()).fonts.content;
  expect(fonts.map((f: any) => [f.name, f.licensed, f.attribution])).toEqual([['沒勾授權的', false, statement], ['說明留空的', false, '']]);
});

test('排序只收整數', { tag: '@ADM-43' }, async ({ page, akn }) => {
  const admin = await akn.admin();
  await admin.font('甲字體', { sort: 3 });
  await enterConsole(page, akn);
  const refused = page.getByText('排序要是整數');
  for (const wrong of ['abc', '12abc', '1.5', '1234567890']) {
    await page.reload();
    await edit(font(page, 1).sort, wrong);
    await expect(refused, `修改成 ${wrong}`).toBeVisible();
    expect((await admin.fonts())[0].sort, `修改成 ${wrong}`).toBe(3);

    await page.reload();
    await newFont(page).name.fill('新的字體');
    await newFont(page).sort.fill(wrong);
    await newFont(page).add.click();
    await expect(refused, `新增時填 ${wrong}`).toBeVisible();
    expect(await admin.fonts(), `新增時填 ${wrong}`).toHaveLength(1);
  }
  await newFont(page).sort.fill('');
  await newFont(page).add.click();
  await expect.poll(async () => (await admin.fonts()).map((f) => [f.name, f.sort])).toContainEqual(['新的字體', 0]);
});

test('改了欄位馬上發布，發布的是剛才改的內容', { tag: '@ADM-47' }, async ({ page, akn }) => {
  await (await akn.admin()).fontWithFile('舊名稱');
  const phone = await akn.phone(MEI);
  await enterConsole(page, akn);
  const release = hold(akn.relay, (method) => method === 'PATCH');
  await font(page, 1).name.fill('新名稱');
  await publish(page);
  await settle(page);
  release();
  await expect(page.getByText('已發布版本')).toBeVisible();
  expect((await phone.checked()).fonts.content.fonts[0].name).toBe('新名稱');
});

test('剛才的修改沒有存成功，就不發布', { tag: '@ADM-47' }, async ({ page, akn }) => {
  await (await akn.admin()).fontWithFile('舊名稱');
  const phone = await akn.phone(MEI);
  await enterConsole(page, akn);
  const release = hold(akn.relay, (method) => method === 'PATCH');
  await font(page, 1).name.fill('字'.repeat(41));
  await publish(page);
  await settle(page);
  release();
  await expect(page.getByText(/字體名稱要是 1～40 個字.*沒有發布/)).toBeVisible();
  await settle(page);
  expect((await phone.checked()).fonts).toEqual({ status: 'none' });
});

test('同一個欄位很快改兩次，留下後面那一次', { tag: '@ADM-48' }, async ({ page, akn }) => {
  const admin = await akn.admin();
  await admin.font('甲字體');
  await enterConsole(page, akn);
  const release = hold(akn.relay, (method) => method === 'PATCH');
  await edit(font(page, 1).name, '第一次改的');
  await edit(font(page, 1).name, '第二次改的');
  await settle(page);
  release();
  await expect.poll(() => akn.relay.seen.filter((request) => request.method === 'PATCH' && request.status).length, '兩次都處理完').toBe(2);
  expect((await admin.fonts())[0].name).toBe('第二次改的');
});

test('新增字體還在處理時再按一次，不會多一個', { tag: '@ADM-46' }, async ({ page, akn }) => {
  await enterConsole(page, akn);
  const release = hold(akn.relay, (method, url) => method === 'POST' && url.endsWith('/fonts'));
  const form = newFont(page);
  await form.name.fill('新的字體');
  await form.add.click();
  await form.add.click({ force: true }); // 處理中可能按不下去，照樣按
  await settle(page);
  release();
  await expect(page.getByText('已新增')).toBeVisible();
  await expect(font(page, 1).name).toHaveValue('新的字體');
  expect((await (await akn.admin()).fonts()).map((f) => f.name)).toEqual(['新的字體']);
});
