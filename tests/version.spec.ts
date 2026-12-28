import type { Dialog, Page } from '@playwright/test';
import { ADMIN, MEI, SECOND, asked, enterConsole, expect, openTab, settle, test } from './app.ts';

const save = (page: Page) => asked(page, () => page.getByRole('button', { name: '儲存' }).click());

test('四個設定儲存後，手機馬上拿到新的', { tag: ['@ADM-25', '@API-14', '@API-15'] }, async ({ page, akn }) => {
  await akn.release('2.0.1');
  const phone = await akn.phone(MEI);
  await enterConsole(page, akn);
  await openTab(page, 'App 版本');
  await page.getByLabel('最低可用 App 版本').fill('1.4.0');
  await page.getByLabel('強制更新的原因').fill('修正會弄丟筆記的問題');
  await page.getByLabel('更新連結').fill('https://all-know-note.github.io/all-know-note-web/');
  await page.getByLabel('公告').fill('週末維護');
  await asked(page, () => page.getByRole('button', { name: '儲存' }).click());
  await expect(page.getByText('已儲存')).toBeVisible();
  await expect(page.getByText(/最後修改：\d{4}-\d\d-\d\d \d\d:\d\d GMT\+8/)).toContainText(ADMIN);

  const old = await phone.checked({ app_version: '1.3.9' });
  expect(old).toEqual({
    min_app_version: '1.4.0', force_update: true, force_reason: '修正會弄丟筆記的問題', update_url: 'https://all-know-note.github.io/all-know-note-web/',
    latest_version: '2.0.1', announcement: '週末維護', checks_left: 9, server_time: expect.any(String), fonts: { status: 'none' },
  });
  expect(Math.abs(Date.parse(old.server_time) - Date.now())).toBeLessThan(60_000);
  for (const app_version of ['1.4.0', '1.10.0']) expect(await phone.checked({ app_version }), app_version).toMatchObject({ force_update: false, force_reason: '' });
});

test('強制更新的原因最多 300 字', { tag: '@ADM-25' }, async ({ akn }) => {
  const admin = await akn.admin();
  for (const field of ['force_reason', 'announcement']) {
    await admin.do('PUT', '/app-config', { [field]: '字'.repeat(300) });
    expect((await admin.call('PUT', '/app-config', { [field]: '字'.repeat(301) })).status(), field).toBe(400);
    expect((await admin.do('GET', '/app-config'))[field], field).toBe('字'.repeat(300));
  }
});

test('內容太長時，用畫面上的名稱說明是哪一個欄位', { tag: '@ADM-57' }, async ({ page, akn }) => {
  await enterConsole(page, akn);
  await openTab(page, 'App 版本');
  await page.getByLabel('更新連結').fill(`https://all-know-note.github.io/all-know-note-web/${'x'.repeat(501)}`);
  await save(page);
  const message = page.getByText('字以內的文字');
  await expect(message).toContainText('「更新連結」');
  await expect(message, '沒有英文的欄位代號').not.toContainText(/[a-z]+_[a-z]+/);

  // 另外兩個欄位在畫面上打不進第 301 個字，直接送給後端。
  const admin = await akn.admin();
  for (const [field, name] of [['force_reason', '強制更新的原因'], ['announcement', '公告']]) {
    const { error } = await (await admin.call('PUT', '/app-config', { [field]: '字'.repeat(301) })).json();
    expect(error).toBe(`「${name}」要是 300 字以內的文字`);
  }
});

/** 按「儲存」，回傳依序問了什麼。前面幾次按「確定」，問到第 cancelAt 次時按「取消」。 */
async function questionsOnSave(page: Page, cancelAt = Infinity): Promise<string[]> {
  const questions: string[] = [];
  const answer = (dialog: Dialog) => (questions.push(dialog.message()) === cancelAt ? dialog.dismiss() : dialog.accept());
  page.on('dialog', answer);
  await page.getByRole('button', { name: '儲存' }).click();
  await settle(page);
  page.off('dialog', answer);
  return questions;
}

const SURE = '儲存後立即生效。確定？';
const NO_REASON = '沒有寫強制更新的原因，手機上的更新畫面會沒有說明。還是要儲存嗎？';
/** 打開時的版本與原因，以及改成什麼。 */
const REASON_CASES: { what: string; before: [string, string]; now: [string, string]; asksAgain: boolean }[] = [
  { what: '版本調高，原因空白', before: ['2.9.0', ''], now: ['2.10.0', ''], asksAgain: true },
  { what: '版本調高，原因只打了空格', before: ['2.9.0', ''], now: ['2.9.1', '  '], asksAgain: true },
  { what: '清掉原本的原因', before: ['2.9.0', '修正會弄丟筆記的問題'], now: ['2.9.0', ''], asksAgain: true },
  { what: '版本調低，也清掉原本的原因', before: ['2.10.0', '修正會弄丟筆記的問題'], now: ['2.9.0', ''], asksAgain: true },
  { what: '只把版本調低', before: ['2.10.0', ''], now: ['2.9.0', ''], asksAgain: false },
  { what: '版本調高，寫了原因', before: ['2.9.0', ''], now: ['2.10.0', '修正會弄丟筆記的問題'], asksAgain: false },
  { what: '版本調高，本來就有原因', before: ['2.9.0', '修正會弄丟筆記的問題'], now: ['2.10.0', '修正會弄丟筆記的問題'], asksAgain: false },
  { what: '這兩個都沒改', before: ['2.9.0', ''], now: ['2.9.0', ''], asksAgain: false },
];
for (const { what, before, now, asksAgain } of REASON_CASES) {
  test(`強制更新的原因${asksAgain ? '沒有寫時再問一次' : '不用多問'}：${what}`, { tag: '@ADM-60' }, async ({ page, akn }) => {
    const admin = await akn.admin();
    const saved = async () => { const c = await admin.do('GET', '/app-config'); return [c.min_app_version, c.force_reason, c.announcement]; };
    await admin.do('PUT', '/app-config', { min_app_version: before[0], force_reason: before[1], announcement: '原本的公告' });
    await enterConsole(page, akn);
    await openTab(page, 'App 版本');
    const fields = [page.getByLabel('最低可用 App 版本'), page.getByLabel('強制更新的原因'), page.getByLabel('公告')];
    const typed = [...now, '改過的公告'];
    for (const [i, field] of fields.entries()) await field.fill(typed[i]);
    if (asksAgain) {
      expect(await questionsOnSave(page, 2), '多問一次').toEqual([SURE, NO_REASON]);
      expect(akn.relay.seen.filter((request) => request.method === 'PUT'), '取消就不儲存').toEqual([]);
      for (const [i, field] of fields.entries()) await expect(field, '填的內容都還在').toHaveValue(typed[i]);
    }
    expect(await questionsOnSave(page), '儲存時問的').toEqual(asksAgain ? [SURE, NO_REASON] : [SURE]);
    await expect(page.getByText('已儲存')).toBeVisible();
    expect(await saved()).toEqual([now[0], now[1].trim(), '改過的公告']);
  });
}

test('別人剛改過的設定不會被蓋掉', { tag: '@ADM-44' }, async ({ page, akn, visitor }) => {
  const admin = await akn.admin();
  await admin.do('POST', '/admins', { email: SECOND });
  const theirs = await visitor();
  await enterConsole(page, akn);
  await enterConsole(theirs, akn, SECOND);
  const both = [page, theirs];
  for (const each of both) await openTab(each, 'App 版本');
  await theirs.getByLabel('最低可用 App 版本').fill('2.8.0');
  await questionsOnSave(theirs); // 調高版本卻沒寫原因，會多問一次
  await expect(theirs.getByText('已儲存')).toBeVisible();
  await page.getByLabel('公告').fill('週末維護');
  await save(page);
  await expect(page.getByText('已儲存')).toBeVisible();
  expect(await admin.do('GET', '/app-config'), '各改各的').toMatchObject({ min_app_version: '2.8.0', announcement: '週末維護' });

  for (const each of both) await openTab(each, 'App 版本');
  await theirs.getByLabel('公告').fill('維護改到下週');
  await save(theirs);
  await expect.poll(async () => (await admin.do('GET', '/app-config')).announcement).toBe('維護改到下週');
  await page.getByLabel('公告').fill('不維護了');
  await page.getByLabel('強制更新的原因').fill('還在打的原因');
  await save(page);
  await expect(page.getByText(/公告.*沒有儲存/)).toBeVisible();
  await expect(page.getByLabel('公告')).toHaveValue('不維護了');
  await expect(page.getByLabel('強制更新的原因')).toHaveValue('還在打的原因');
  expect(await admin.do('GET', '/app-config'), '改到同一個').toMatchObject({ announcement: '維護改到下週', force_reason: '' });
});
