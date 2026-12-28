import type { Page } from '@playwright/test';
import { ADMIN, MEI, SECOND, asked, enterConsole, expect, openTab, test } from './app.ts';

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

test('別人剛改過的設定不會被蓋掉', { tag: '@ADM-44' }, async ({ page, akn, visitor }) => {
  const admin = await akn.admin();
  await admin.do('POST', '/admins', { email: SECOND });
  const theirs = await visitor();
  await enterConsole(page, akn);
  await enterConsole(theirs, akn, SECOND);
  const both = [page, theirs];
  for (const each of both) await openTab(each, 'App 版本');
  await theirs.getByLabel('最低可用 App 版本').fill('2.8.0');
  await save(theirs);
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
