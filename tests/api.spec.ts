import { randomUUID } from 'node:crypto';
import { ADMIN, LIN, MEI, OUTSIDER, SECOND, enterConsole, expect, googleCredential, googleId, openReport, openTab, report, test, type Admin } from './app.ts';

const V1 = '/all-know-note/api/v1';
const CONSOLE = '/all-know-note/api/admin';

test('只有網站的來源能從瀏覽器呼叫後台的 API', { tag: '@API-3' }, async ({ akn }) => {
  const allowed = async (origin: string, path: string) => {
    const asked = await (await akn.caller(undefined, { Origin: origin, 'Access-Control-Request-Method': 'POST' })).fetch(path, { method: 'OPTIONS' });
    const answered = await (await akn.caller(undefined, { Origin: origin })).post(path, { data: {} });
    return [asked, answered].map((reply) => reply.headers()['access-control-allow-origin']);
  };
  expect(await allowed(akn.site.origin, `${CONSOLE}/login`)).toEqual([akn.site.origin, akn.site.origin]);
  expect(await allowed('https://evil.example', `${CONSOLE}/login`)).toEqual([undefined, undefined]);
  for (const path of ['session', 'session/revoke-all', 'check', 'feedback']) expect(await allowed(akn.site.origin, `${V1}/${path}`), path).toEqual([undefined, undefined]);
});

// ---------------------------------------------------------------- 登入通行證

test('用 Google 憑證換 180 天的通行證，兩者都不存', { tag: '@API-7' }, async ({ akn }) => {
  const phone = await akn.phone(MEI);
  expect(phone.expires * 1000 - Date.now()).toBeGreaterThan(180 * 86_400_000 - 60_000);
  expect(phone.expires * 1000 - Date.now()).toBeLessThan(180 * 86_400_000 + 60_000);
  await phone.checked();
  await phone.sent();
  const stored = JSON.stringify(await akn.everything());
  expect(stored).not.toContain(phone.pass);
  expect(stored).not.toContain(googleCredential(MEI));
  for (const credential of ['不是憑證', undefined]) {
    const refused = await (await akn.caller(credential && encodeURIComponent(credential))).post(`${V1}/session`);
    expect([refused.status(), (await refused.json()).code]).toEqual([401, 'invalid_token']);
  }
});

test('登出所有裝置沒有成功時，不算一次', { tag: '@API-49' }, async ({ akn }) => {
  const phone = await akn.phone(MEI);
  await phone.checked();
  await akn.database(false);
  for (let i = 0; i < 3; i++) expect((await phone.leaveEverywhere()).status()).toBe(503);
  await akn.database(true);
  expect((await phone.check()).status(), '沒有成功，通行證還能用').toBe(200);
  expect((await phone.leaveEverywhere()).status()).toBe(200);
  expect((await phone.check()).status()).toBe(401);
});

test('還沒設定登入時，App 與後台都回 503', { tag: '@API-45' }, async ({ akn }) => {
  await akn.config({ google_client_id: '' });
  const inApp = await (await akn.caller(googleCredential(MEI))).post(`${V1}/session`);
  const inConsole = await (await akn.caller()).post(`${CONSOLE}/login`, { data: { credential: googleCredential(ADMIN) } });
  for (const reply of [inApp, inConsole]) expect([reply.status(), (await reply.json()).code]).toEqual([503, 'not_configured']);
});

// ---------------------------------------------------------------- 每日檢查

test('字體清單的三種回答，停用的也在裡面', { tag: '@API-16' }, async ({ akn }) => {
  const phone = await akn.phone(MEI);
  expect((await phone.checked()).fonts).toEqual({ status: 'none' });
  const admin = await akn.admin();
  await admin.fontWithFile('甲字體', { sort: 1 });
  const old = await admin.publish();
  await admin.fontWithFile('乙字體', { sort: 2 });
  await admin.do('PATCH', '/fonts/1', { disabled: true });
  const version = await admin.publish();
  const all = { status: 'updated', version, content: { fonts: [{ id: 1, name: '甲字體', disabled: true }, { id: 2, name: '乙字體', disabled: false }] } };
  expect((await phone.checked({ fonts_version: old })).fonts).toMatchObject(all);
  expect((await phone.checked()).fonts).toMatchObject(all);
  expect((await phone.checked({ fonts_version: version })).fonts).toEqual({ status: 'up_to_date', version });
});

test('每天 10 次；快取還沒載入時不算', { tag: '@API-18' }, async ({ akn }) => {
  const phone = await akn.phone(MEI);
  await phone.check({ platform: 'windows' });
  await akn.database(false);
  await akn.cache({ loaded: false });
  const early = await phone.check();
  expect([early.status(), (await early.json()).code]).toEqual([503, 'not_ready']);
  await akn.database(true);
  await akn.cache({ loaded: false });
  for (let left = 9; left >= 0; left--) expect((await phone.checked()).checks_left).toBe(left);
  const over = await phone.check();
  expect([over.status(), (await over.json()).code]).toEqual([429, 'daily_limit']);
  expect((await (await akn.phone(LIN)).check()).status(), '別人不受影響').toBe(200);
});

test('檢查的內容格式不對，都回 400', { tag: '@API-19' }, async ({ akn }) => {
  const phone = await akn.phone(MEI);
  const wrong: Record<string, unknown>[] = [
    ...['1.0', '1.0.0.0', '100.0.0', 'v1.0.0', '', 130, null].map((app_version) => ({ app_version })),
    ...['windows', 'Android', '', null].map((platform) => ({ platform })), ...['1'.repeat(21), 20261201].map((fonts_version) => ({ fonts_version })),
  ];
  for (const change of wrong) expect((await phone.check(change)).status(), JSON.stringify(change)).toBe(400);
  for (const data of ['[]', '"x"', '{', '']) expect((await phone.api.post(`${V1}/check`, { data, headers: { 'Content-Type': 'application/json' } })).status(), data).toBe(400);
  expect((await phone.check({ app_version: '99.99.99', platform: 'ios', fonts_version: '1'.repeat(20) })).status()).toBe(200);
});

test('檢查的內容不寫進資料庫', { tag: '@API-20' }, async ({ akn }) => {
  const phone = await akn.phone(MEI);
  const before = await akn.everything();
  await phone.checked({ app_version: '1.2.3', fonts_version: '20261201000000' });
  expect(await akn.everything()).toEqual(before);
});

// ---------------------------------------------------------------- 意見回饋

test('Email 取自通行證，不看內容裡寫的', { tag: '@API-21' }, async ({ page, akn }) => {
  const reply = await (await akn.phone(MEI)).send({ description: '我是誰', email: LIN });
  expect([reply.status(), (await reply.json()).status]).toEqual([201, 'received']);
  await enterConsole(page, akn);
  await openTab(page, '意見回饋');
  const opened = await openReport(page, '我是誰');
  await expect(opened).toContainText(MEI);
  await expect(opened).not.toContainText(LIN);
});

test('意見回饋每個欄位的格式與上限', { tag: '@API-24' }, async ({ akn }) => {
  const nested = (levels: number): unknown => (levels === 1 ? [] : [nested(levels - 1)]);
  const wrong: Record<string, unknown[]> = {
    id: ['1', randomUUID().toUpperCase(), '12345678-1234-1234-8234-123456789abc', null], install_id: ['x', null],
    kind: ['praise', '', null], description: ['', '   ', '字'.repeat(1001), 5], app_version: ['1.0', 'x', null],
    device_time: ['', 'x'.repeat(41), null], build_number: ['', '1'.repeat(13), 13], device_model: ['', 'x'.repeat(101), null], os_version: ['', 'x'.repeat(101), null],
    snapshot: [null, [], 'x', { text: 'x'.repeat(64 * 1024) }, { deep: nested(32) }],
  };
  // 每個帳號每天只能試送 20 次，每個欄位用一個帳號。
  for (const [field, values] of Object.entries(wrong)) {
    const phone = await akn.phone(`${field}@example.com`);
    for (const value of values) expect((await phone.send({ [field]: value })).status(), `${field}：${JSON.stringify(value)?.slice(0, 60)}`).toBe(400);
  }
  expect(await akn.sql('SELECT count(*) FROM feedback')).toEqual([[0]]);

  const reply = await (await akn.phone(MEI)).send({
    kind: 'problem', description: '👨‍👩‍👧'.repeat(1000), device_time: 'x'.repeat(40), build_number: '1'.repeat(12), device_model: 'x'.repeat(100), os_version: 'x'.repeat(100),
    snapshot: { deep: nested(31), text: 'x'.repeat(63 * 1024) },
  });
  expect(reply.status(), await reply.text()).toBe(201);
});

test('不存 IP 與 Google 帳號編號', { tag: '@API-31' }, async ({ akn }) => {
  const phone = await akn.phone(MEI);
  await phone.checked();
  await phone.sent({ kind: 'problem' });
  expect((await phone.leaveEverywhere()).status()).toBe(200);
  await (await akn.admin()).do('GET', '/feedback');
  const stored = JSON.stringify(await akn.everything());
  expect(stored).toContain(MEI);
  for (const secret of [googleId(MEI), googleId(ADMIN), '127.0.0.1']) expect(stored).not.toContain(secret);
});

test('意見回饋清單的頁碼太大時，回空的清單', { tag: '@API-48' }, async ({ akn }) => {
  await (await akn.phone(MEI)).sent();
  const admin = await akn.admin();
  for (const page of ['2', '9999999999999999999999']) expect(await admin.do('GET', `/feedback?page=${page}`), page).toMatchObject({ total: 1, items: [] });
});

// ---------------------------------------------------------------- 後台的登入

test('後台的登入每個帳號每天最多試 30 次', { tag: '@API-33' }, async ({ akn }) => {
  const nobody = await akn.caller();
  const attempt = async (email: string) => (await nobody.post(`${CONSOLE}/login`, { data: { credential: googleCredential(email) } })).status();
  for (let i = 0; i < 30; i++) expect(await attempt(OUTSIDER)).toBe(403);
  expect(await attempt(OUTSIDER)).toBe(429);
  expect(await attempt(ADMIN), '別的帳號照常').toBe(200);
  expect((await nobody.post(`${CONSOLE}/login`, { data: { credential: '不是憑證' } })).status()).toBe(401);
  expect(JSON.stringify(await akn.everything()), '不是管理員的人沒有留下任何紀錄').not.toContain(OUTSIDER);
});

test('登入狀態 90 天沒用、或登入滿 180 天就過期；資料庫只存雜湊', { tag: '@API-34' }, async ({ akn }) => {
  const admin = await akn.admin();
  expect(JSON.stringify(await akn.everything())).not.toContain(admin.token);
  const after = async (created: number, seen: number) => {
    await akn.sql('UPDATE admin_sessions SET created_at = now() - make_interval(days => %s), last_seen_at = now() - make_interval(days => %s)', [created, seen]);
    await akn.forget();
    return (await admin.call('GET', '/me')).status();
  };
  expect(await after(89, 89), '89 天沒用').toBe(200);
  expect(await after(179, 0), '登入 179 天').toBe(200);
  expect(await after(181, 0), '登入 181 天，一直有用').toBe(401);
});

test('登入狀態 91 天沒用就過期', { tag: '@API-34' }, async ({ akn }) => {
  const admin = await akn.admin();
  await akn.sql("UPDATE admin_sessions SET created_at = now() - interval '91 days', last_seen_at = now() - interval '91 days'");
  await akn.forget();
  expect((await admin.call('GET', '/me')).status()).toBe(401);
});

// ---------------------------------------------------------------- 字體

test('每次上傳都用新的檔名，舊檔還在', { tag: '@API-40' }, async ({ akn }) => {
  const admin = await akn.admin();
  const id = await admin.fontWithFile('甲字體');
  const [first] = await admin.fonts();
  await admin.upload(id);
  const [second] = await admin.fonts();
  expect(second.file_name).not.toBe(first.file_name);
  expect((await akn.files()).map((file) => [file.name, file.deleted])).toEqual([[first.file_name, false], [second.file_name, false]]);
});

test('GitHub 連不上或拒絕時，回 502 並說明原因', { tag: '@API-47' }, async ({ akn }) => {
  const admin = await akn.admin();
  const id = await admin.font('甲字體');
  for (const mode of ['offline', 'upload-offline', 'refuse'] as const) {
    await akn.github(mode);
    const reply = await admin.upload(id);
    expect.soft(reply.status(), mode).toBe(502);
    expect.soft((await reply.json()).error, mode).toContain('GitHub');
  }
  expect((await admin.fonts())[0].file_name).toBe('');
});

test('字體的排序不是整數，或超過 9 位數，回 400', { tag: '@API-46' }, async ({ akn }) => {
  const admin = await akn.admin();
  const id = await admin.font('甲字體', { sort: 3 });
  for (const sort of ['5', 1.5, true, null, 1_000_000_000, -1_000_000_000]) {
    expect.soft((await admin.call('PATCH', `/fonts/${id}`, { sort })).status(), `修改 ${sort}`).toBe(400);
    expect.soft((await admin.call('POST', '/fonts', { name: '乙字體', sort })).status(), `新增 ${sort}`).toBe(400);
  }
  expect((await admin.fonts()).map((f) => [f.name, f.sort])).toEqual([['甲字體', 3]]);
  for (const sort of [999_999_999, -999_999_999]) await admin.do('PATCH', `/fonts/${id}`, { sort });
});

test('快照裡有 JSON 寫不出來的數字，回 400', { tag: '@API-59' }, async ({ akn }) => {
  const phone = await akn.phone(MEI);
  for (const number of ['NaN', 'Infinity', '-Infinity', '1e400']) {
    const data = Buffer.from(JSON.stringify(report({ snapshot: { free: 'NUMBER' } })).replace('"NUMBER"', number));
    expect.soft((await phone.api.post(`${V1}/feedback`, { data, headers: { 'Content-Type': 'application/json' } })).status(), number).toBe(400);
  }
  expect(await akn.sql('SELECT count(*) FROM feedback')).toEqual([[0]]);
});

for (const { how, end } of [
  { how: '移除管理員', end: (first: Admin) => first.do('DELETE', `/admins/${SECOND}`) },
  { how: '登出', end: (_first: Admin, second: Admin) => second.do('POST', '/logout') },
  { how: '登出所有裝置', end: (_first: Admin, second: Admin) => second.do('POST', '/logout-all') },
]) {
  test(`還在處理中的請求，不會讓作廢的登入狀態繼續能用：${how}`, { tag: '@API-58' }, async ({ akn }) => {
    const first = await akn.admin();
    await first.do('POST', '/admins', { email: SECOND });
    const second = await akn.admin(SECOND);
    const check = await akn.pause();
    const early = second.call('GET', '/me');
    await check.reached();
    await end(first, second);
    await check.resume();
    await early;
    expect((await second.call('GET', '/me')).status()).toBe(401);
  });
}
