import { ADMIN, SECOND, addAdmin, asked, consoleLink, enterConsole, expect, googleButton, openTab, row, signIn, tab, test } from './app.ts';

test('新增的管理員馬上能登入', { tag: '@ADM-32' }, async ({ page, akn, visitor }) => {
  const theirs = await visitor();
  await theirs.goto(akn.site.url);
  await signIn(theirs, SECOND);
  await expect(theirs.getByText('這個帳號不是管理員')).toBeVisible();

  await enterConsole(page, akn);
  await openTab(page, '管理員');
  await addAdmin(page, SECOND.toUpperCase(), '新同事');
  await expect(row(page, SECOND)).toContainText('新同事');

  await enterConsole(theirs, akn, SECOND);
});

test('移除的管理員馬上失去權限', { tag: '@ADM-33' }, async ({ page, akn, visitor }) => {
  await (await akn.admin()).do('POST', '/admins', { email: SECOND });
  const theirs = await visitor();
  await enterConsole(theirs, akn, SECOND);
  await openTab(theirs, '管理員');

  await enterConsole(page, akn);
  await openTab(page, '管理員');
  await asked(page, () => row(page, SECOND).getByRole('button', { name: '移除' }).click());
  await expect(row(page, SECOND)).toBeHidden();

  await tab(theirs, '系統').click();
  await expect(googleButton(theirs)).toBeVisible();
  await signIn(theirs, SECOND);
  await expect(theirs.getByText('這個帳號不是管理員')).toBeVisible();
  await expect(consoleLink(theirs)).toBeHidden();
});

test('第一位管理員與自己不能移除', { tag: '@ADM-34' }, async ({ page, akn }) => {
  await (await akn.admin()).do('POST', '/admins', { email: SECOND });
  await enterConsole(page, akn, SECOND);
  await openTab(page, '管理員');
  await expect(row(page, ADMIN)).toContainText('環境變數設定');
  await expect(row(page, ADMIN).getByRole('button', { name: '移除' })).toBeHidden();

  const second = await akn.admin(SECOND);
  expect((await second.call('DELETE', `/admins/${ADMIN}`)).status()).toBe(400);
  await asked(page, () => row(page, SECOND).getByRole('button', { name: '移除' }).click());
  await expect(page.getByText('不能移除自己')).toBeVisible();
  await expect(row(page, SECOND)).toBeVisible();
  await openTab(page, '系統');
});

test('再新增一次會更新備註', { tag: '@ADM-35' }, async ({ page, akn }) => {
  await enterConsole(page, akn);
  await openTab(page, '管理員');
  for (const note of ['原本的備註', '新的備註']) {
    await addAdmin(page, SECOND, note);
    await expect(row(page, SECOND)).toContainText(note);
  }
  await expect(row(page, SECOND)).toHaveCount(1);
  await expect(row(page, SECOND)).not.toContainText('原本的備註');
});

test('第一位管理員的 Email 不能再新增', { tag: '@ADM-42' }, async ({ page, akn }) => {
  await enterConsole(page, akn);
  await openTab(page, '管理員');
  await addAdmin(page, ADMIN, '再新增一次');
  await expect(page.getByText(/已經是.*管理員/)).toBeVisible();
  await openTab(page, '管理員');
  await expect(row(page, ADMIN)).toHaveCount(1);
  await expect(row(page, ADMIN)).toContainText('環境變數設定');
  await expect(row(page, ADMIN)).not.toContainText('再新增一次');
  await expect(row(page, ADMIN).getByRole('button', { name: '移除' })).toBeHidden();
});
