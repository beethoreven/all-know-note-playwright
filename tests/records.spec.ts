import { randomUUID } from 'node:crypto';
import { ADMIN, MEI, SECOND, enterConsole, expect, fontFile, openTab, test } from './app.ts';

test('操作紀錄的內容與分頁，只能看', { tag: '@ADM-36' }, async ({ page, akn }) => {
  const admin = await akn.admin();
  await akn.sql(`INSERT INTO admin_audit_log (at, actor, action, target, result)
                 SELECT now() - interval '1 hour' - n * interval '1 minute', 'old@example.com', 'note_admin.update_font', 'font_id=' || (1000 + n), 'ok' FROM generate_series(1, 55) n`);
  // 編號越大越新：把上面 55 筆排回時間順序。
  await akn.sql('UPDATE admin_audit_log SET id = id + 10000');
  await akn.sql("UPDATE admin_audit_log a SET id = r.n FROM (SELECT id, row_number() OVER (ORDER BY at) AS n FROM admin_audit_log) r WHERE a.id = r.id");
  await akn.sql("SELECT setval(pg_get_serial_sequence('admin_audit_log', 'id'), 20000)");
  await admin.do('POST', '/admins', { email: SECOND });
  const second = await akn.admin(SECOND);
  expect((await admin.call('PUT', '/app-config', { update_url: 'https://example.com/' })).status()).toBe(400);
  await akn.sql('DELETE FROM admins');
  await akn.forget();
  expect((await second.call('GET', '/admins')).status()).toBe(403);

  await enterConsole(page, akn);
  await openTab(page, '操作紀錄');
  const rows = page.getByRole('row').filter({ has: page.getByRole('cell') });
  await expect(rows).toHaveCount(50);
  const newest = await rows.evaluateAll((all) => all.slice(0, 6).map((tr) => [...(tr as HTMLTableRowElement).cells].map((cell) => cell.innerText.trim())));
  expect(newest[0]).toEqual([expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d GMT\+8$/), ADMIN, '登入', '-', '成功']);
  expect(newest.slice(1).map(([, ...rest]) => rest)).toEqual([
    [SECOND, expect.any(String), '-', '被拒'],
    [ADMIN, '修改 App 版本設定', '-', '失敗'],
    [SECOND, '登入', '-', '成功'],
    [ADMIN, '新增管理員', SECOND, '成功'],
    [ADMIN, '登入', '-', '成功'],
  ]);

  await page.getByRole('button', { name: '載入更早的' }).click();
  await expect(rows).toHaveCount(61);
  await expect(rows.last()).toContainText('font_id=1055');
  await expect(page.getByRole('button', { name: '載入更早的' })).toBeHidden();
  await expect(page.getByRole('main').getByRole('button', { name: /刪除|修改|編輯|清除/ })).toHaveCount(0);
});

test('每一種修改、登入與查看意見回饋都有紀錄', { tag: '@API-36' }, async ({ akn }) => {
  const admin = await akn.admin();
  const { id } = await (await akn.phone(MEI)).sent();
  const font = await admin.font('甲字體');
  const actions: [string, string, string, unknown?][] = [
    ['reload_cache', 'POST', '/cache/reload'], ['update_font', 'PATCH', `/fonts/${font}`, { sort: 1 }], ['put_app_config', 'PUT', '/app-config', { announcement: '維護' }],
    ['list_feedback', 'GET', '/feedback'], ['get_feedback', 'GET', `/feedback/${id}`], ['update_feedback', 'PATCH', `/feedback/${id}`, { status: 'done' }],
    ['delete_feedback', 'DELETE', `/feedback/${id}`], ['delete_feedback_by_email', 'POST', '/feedback/delete-by-email', { email: MEI }],
    ['add_admin', 'POST', '/admins', { email: SECOND }], ['remove_admin', 'DELETE', `/admins/${SECOND}`],
  ];
  for (const [, method, path, data] of actions) await admin.do(method, path, data);
  expect((await admin.upload(font, fontFile())).ok()).toBe(true);
  await admin.publish();
  await admin.do('DELETE', `/fonts/${await admin.font('乙字體')}`);
  expect((await admin.call('PATCH', `/feedback/${randomUUID()}`, { status: 'done' })).status()).toBe(404);
  await admin.do('POST', '/logout-all');

  const found = (await (await akn.admin()).audit()).map(({ actor, action, result }) => `${actor} ${action.split('.').pop()} ${result}`);
  const wanted = [...actions.map(([name]) => name), 'login', 'create_font', 'upload_font_file', 'publish_fonts', 'delete_font', 'logout_all'];
  for (const name of wanted) expect.soft(found, name).toContain(`${ADMIN} ${name} ok`);
  expect.soft(found).toContain(`${ADMIN} update_feedback failed`);
});

test('登出後台也記一筆', { tag: '@API-50' }, async ({ akn }) => {
  await (await akn.admin()).do('POST', '/logout');
  expect((await (await akn.admin()).audit()).map(({ actor, action, result }) => [actor, action.split('.').pop(), result])).toEqual([[ADMIN, 'login', 'ok'], [ADMIN, 'logout', 'ok'], [ADMIN, 'login', 'ok']]);
});

test('快取與資料庫的版本，重新載入快取', { tag: '@ADM-37' }, async ({ page, akn }) => {
  const phone = await akn.phone(MEI);
  const admin = await akn.admin();
  await admin.fontWithFile('甲字體');
  const version = await admin.publish();
  await enterConsole(page, akn);
  await openTab(page, '系統');
  await expect(page.getByText('一致', { exact: true })).toBeVisible();
  await expect(page.getByText(`快取的字體清單版本：${version}`)).toBeVisible();
  await expect(page.getByText(`資料庫的字體清單版本：${version}`)).toBeVisible();

  await akn.sql("UPDATE app_config SET announcement = '直接改資料庫', updated_at = '2026-12-01T00:00:00Z'");
  await openTab(page, '系統');
  await expect(page.getByText('不一致', { exact: true })).toBeVisible();
  await expect(page.getByText('資料庫的 App 版本設定：2026-12-01 08:00 GMT+8')).toBeVisible();
  await openTab(page, '字體');
  await expect(page.getByText('快取版本和資料庫版本不一致')).toBeVisible();
  expect((await phone.checked()).announcement).toBe('');

  await openTab(page, '系統');
  await page.getByRole('button', { name: '重新載入快取' }).click();
  await expect(page.getByText('一致', { exact: true })).toBeVisible();
  await expect(page.getByText('快取的 App 版本設定：2026-12-01 08:00 GMT+8')).toBeVisible();
  expect((await phone.checked()).announcement).toBe('直接改資料庫');
});

test('意見回饋的資料量與則數', { tag: '@ADM-38' }, async ({ page, akn }) => {
  const phone = await akn.phone(MEI);
  await phone.sent();
  const { id } = await phone.sent();
  await phone.sent();
  await (await akn.admin()).do('PATCH', `/feedback/${id}`, { status: 'done' });
  await akn.sql('UPDATE feedback SET attachment_bytes = 5 * 1024 * 1024 WHERE id = %s', [id]);
  await enterConsole(page, akn);
  await openTab(page, '系統');
  await expect(page.getByText('意見回饋資料量：5 MB（上限 150 MB）')).toBeVisible();
  await expect(page.getByText('新的意見回饋 2 則')).toBeVisible();
});

test('資料量到上限時顯示警告', { tag: '@ADM-41' }, async ({ page, akn }) => {
  const warning = page.getByText(/意見回饋.*上限.*不收記錄檔/);
  await (await akn.phone(MEI)).sent();
  await enterConsole(page, akn);
  await openTab(page, '系統');
  await expect(warning).toBeHidden();
  await akn.config({ feedback_table_limit_mb: 0 });
  await openTab(page, '系統');
  await expect(warning).toBeVisible();
});
