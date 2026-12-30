// 案例共用的東西：每個案例一份全新的後端（Akn），以及使用者在網站、後台、手機上做得到的動作。

import { expect, test as base, type APIRequestContext, type APIResponse, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { BackendProcess, Drive, Relay, Site, type CloudFile, type Rule } from './service.ts';

export { expect };

/** 第一位管理員，由後端的設定指定。 */
export const ADMIN = 'admin@example.com';
export const SECOND = 'second@example.com';
/** 不是管理員的人。 */
export const OUTSIDER = 'someone@example.com';
/** Google 的憑證已經過期的人。 */
export const EXPIRED = 'expired-login@example.com';
/** 用 App 的兩個人。 */
export const MEI = 'mei@example.com';
export const LIN = 'lin@example.com';

export const MB = 1024 * 1024;
const APP = '/all-know-note';

export type Json = Record<string, unknown>;

// ---------------------------------------------------------------- 測試用的內容

/** 字體瘦身工具產生的那種檔案：開頭像 OpenType 字體，整份用 gzip 壓縮。 */
export function fontFile({ zeros = 0, noise = 4096, start = 'OTTO' } = {}): Buffer {
  return gzipSync(Buffer.concat([Buffer.from(start), Buffer.alloc(zeros), randomBytes(noise)]));
}

/** App 送出的一則意見回饋。 */
export function report(change: Json = {}): Json {
  return {
    id: randomUUID(), kind: 'suggestion', description: '很好用', device_time: '2026-12-01T12:00:00+08:00', install_id: randomUUID(),
    app_version: '1.3.0', build_number: '13', device_model: 'Pixel 9', os_version: 'Android 16', snapshot: { settings: { theme: 'system' }, notes: 3 }, ...change,
  };
}

/** App 附的記錄檔。 */
export const logBundle = (bundle: unknown = { logs: [{ t: '2026-12-01T12:00:00', lv: 'info', c: 'auth.signed_in' }], logcat: '', exit_reasons: [], native_crash: null }): string =>
  gzipSync(typeof bundle === 'string' ? bundle : JSON.stringify(bundle)).toString('base64');

// ---------------------------------------------------------------- 直接呼叫 API 的人

async function answer(reply: APIResponse, what: string): Promise<any> {
  expect(reply.ok(), `${what}：${reply.status()} ${await reply.text()}`).toBe(true);
  return reply.json();
}

/** 登入了 App 的一支手機。 */
export class Phone {
  constructor(readonly api: APIRequestContext, readonly pass: string, readonly expires: number) {}

  /** 每日檢查。 */
  check(change: Json = {}): Promise<APIResponse> {
    return this.api.post(`${APP}/api/v1/check`, { data: { app_version: '1.3.0', platform: 'android', fonts_version: null, ...change } });
  }

  /** 每日檢查的回答。 */
  async checked(change: Json = {}): Promise<any> { return answer(await this.check(change), '每日檢查'); }

  /** 送出一則意見回饋。 */
  send(change: Json = {}): Promise<APIResponse> { return this.api.post(`${APP}/api/v1/feedback`, { data: report(change) }); }
  async sent(change: Json = {}): Promise<any> { return answer(await this.send(change), '送出意見回饋'); }

  /** 登出所有裝置。 */
  leaveEverywhere(): Promise<APIResponse> { return this.api.post(`${APP}/api/v1/session/revoke-all`); }
}

/** 直接呼叫後台 API 的管理員，準備資料用。 */
export class Admin {
  constructor(readonly api: APIRequestContext, readonly token: string) {}

  call(method: string, path: string, data?: unknown): Promise<APIResponse> { return this.api.fetch(`${APP}/api/admin${path}`, { method, data }); }
  async do(method: string, path: string, data?: unknown): Promise<any> { return answer(await this.call(method, path, data), `${method} ${path}`); }

  async font(name: string, more: Json = {}): Promise<number> { return (await this.do('POST', '/fonts', { name, ...more })).id; }
  upload(id: number, file: Buffer = fontFile()): Promise<APIResponse> {
    return this.api.post(`${APP}/api/admin/fonts/${id}/file`, { data: file, headers: { 'Content-Type': 'application/gzip' } });
  }

  /** 新增一個有檔案的字體。 */
  async fontWithFile(name: string, more: Json = {}): Promise<number> {
    const id = await this.font(name, more);
    await answer(await this.upload(id), '上傳字體');
    return id;
  }

  async publish(): Promise<string> { return (await this.do('POST', '/fonts/publish')).version; }
  async fonts(): Promise<any[]> { return (await this.do('GET', '/fonts')).fonts; }
  async audit(): Promise<{ actor: string; action: string; target: string; result: string }[]> { return (await this.do('GET', '/audit')).items; }
}

// ---------------------------------------------------------------- 一份全新的後端

type Requests = { newContext(options: object): Promise<APIRequestContext> };

export class Akn {
  #port = 0;
  #contexts: APIRequestContext[] = [];

  constructor(readonly site: Site, readonly relay: Relay, readonly drive: Drive, readonly backend: BackendProcess, readonly requests: Requests) {}

  async open(): Promise<void> {
    this.#port = (await this.backend.ask<{ port: number }>({ do: 'reset' })).port;
    Object.assign(this.relay, { seen: [], rule: () => undefined, target: this.#port });
    Object.assign(this.site, { seen: [], rule: () => undefined, files: {}, config: {} });
    this.drive.reset();
  }

  async close(): Promise<void> { for (const context of this.#contexts) await context.dispose(); }

  // ------------------------------------------------------------ 後端的狀況

  /** 下一個確認管理員身分的請求，查完資料庫、還沒回答之前先停住。 */
  async pause(): Promise<{ reached: () => Promise<void>; resume: () => Promise<void> }> {
    await this.backend.ask({ do: 'pause' });
    return { reached: async () => { await this.backend.ask({ do: 'paused' }); }, resume: async () => { await this.backend.ask({ do: 'resume' }); } };
  }

  /** 後端連不上：瀏覽器連過去就斷線。 */
  offline(): void { this.relay.target = null; }
  online(): void { this.relay.target = this.#port; }
  async config(change: Json): Promise<void> { await this.backend.ask({ do: 'config', change }); }
  async database(up: boolean): Promise<void> { await this.backend.ask({ do: 'database', up }); }
  async cache(state: { loaded?: boolean; works?: boolean }): Promise<void> { await this.backend.ask({ do: 'cache', ...state }); }
  async github(mode: 'ok' | 'offline' | 'upload-offline' | 'refuse' | 'hold'): Promise<void> { await this.backend.ask({ do: 'github', mode }); }
  /** 假的 GitHub 上收到的字體檔。 */
  async files(): Promise<{ name: string; bytes: number; sha256: string; deleted: boolean }[]> { return (await this.backend.ask<{ files: any[] }>({ do: 'files' })).files; }
  /** App 最新的 Release。 */
  async release(version: string): Promise<void> { await this.backend.ask({ do: 'release', version }); }

  // ------------------------------------------------------------ 直接看資料庫

  async sql(text: string, values: unknown[] = []): Promise<any[][]> { return (await this.backend.ask<{ rows: any[][] }>({ do: 'sql', text, values })).rows; }

  /** 直接改了資料庫之後，讓後端不要再用記得的登入狀態。 */
  async forget(): Promise<void> { await this.backend.ask({ do: 'forget' }); }

  /** 每一張表的全部內容。 */
  async everything(): Promise<Record<string, string[]>> {
    const tables = await this.sql("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1");
    const found: Record<string, string[]> = {};
    for (const [name] of tables) found[name] = (await this.sql(`SELECT t::text FROM "${name}" t ORDER BY 1`)).map(([row]) => row);
    return found;
  }

  /** 直接放一則意見回饋：很久以前收下的，或內容不正常的。 */
  async stored(row: { id?: string; received_at?: string; email?: string; kind?: string; description?: string; app_version?: string; device_model?: string; snapshot?: string; attachment?: Buffer | null }): Promise<string> {
    const { id = randomUUID(), received_at = new Date().toISOString(), email = MEI, kind = 'problem', description = '舊資料', app_version = '1.0.0', device_model = '舊手機', snapshot = '{}', attachment = null } = row;
    await this.sql(
      `INSERT INTO feedback (id, received_at, email, kind, description, device_time, install_id, app_version, build_number, device_model, os_version, snapshot, attachment, attachment_bytes)
       VALUES (%s, %s, %s, %s, %s, 'x', 'x', %s, '1', %s, 'x', %s::jsonb, decode(%s, 'hex'), %s)`,
      [id, received_at, email, kind, description, app_version, device_model, snapshot, attachment?.toString('hex') ?? null, attachment?.length ?? 0]);
    return id;
  }

  // ------------------------------------------------------------ 直接呼叫後端

  /** 帶著某個憑證呼叫；什麼都不給就是沒登入的人。 */
  async caller(token?: string, headers: Record<string, string> = {}): Promise<APIRequestContext> {
    const context = await this.requests.newContext({
      baseURL: `http://127.0.0.1:${this.#port}`,
      extraHTTPHeaders: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      storageState: { cookies: [], origins: [] },
    });
    this.#contexts.push(context);
    return context;
  }

  /** 在 App 用 Google 登入。 */
  async phone(email: string): Promise<Phone> {
    const reply = await (await this.caller(googleCredential(email))).post(`${APP}/api/v1/session`);
    const { token, expires_at } = await answer(reply, `${email} 在 App 登入`);
    return new Phone(await this.caller(token), token, expires_at);
  }

  /** 管理員登入後台，不經過畫面。 */
  async admin(email = ADMIN): Promise<Admin> {
    const reply = await (await this.caller()).post(`${APP}/api/admin/login`, { data: { credential: googleCredential(email) } });
    const { token } = await answer(reply, `${email} 登入後台`);
    return new Admin(await this.caller(token), token);
  }
}

/** 假的 Google 憑證，跟網頁上那個假按鈕給的一樣。 */
export const googleId = (email: string): string => `google-id-${email}`;
export const googleCredential = (email: string): string => `tok:${googleId(email)}:${email}`;

// ---------------------------------------------------------------- 準備步驟

type Fixtures = {
  akn: Akn;
  /** 瀏覽器連到這台電腦以外的網址。一個都不該有。 */
  outside: string[];
  /** 另外一個人的瀏覽器（登入狀態各自獨立）。 */
  visitor: () => Promise<Page>;
};
type Shared = { stage: { site: Site; relay: Relay; drive: Drive; backend: BackendProcess } };

function watch(context: BrowserContext, outside: string[]): void {
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (/^(https?|wss?):$/.test(url.protocol) && url.hostname !== '127.0.0.1') outside.push(request.url());
  });
}

export const test = base.extend<Fixtures, Shared>({
  stage: [async ({}, use) => {
    const relay = new Relay();
    const drive = new Drive();
    const site = new Site(relay, drive);
    await relay.open();
    await drive.open();
    await site.open();
    const backend = new BackendProcess(site.origin);
    await use({ site, relay, drive, backend });
    await backend.end();
    await site.close();
    await relay.close();
    await drive.close();
  }, { scope: 'worker' }],
  akn: [async ({ stage, playwright }, use) => {
    const akn = new Akn(stage.site, stage.relay, stage.drive, stage.backend, playwright.request);
    await akn.open();
    await use(akn);
    await akn.close();
  }, { auto: true }],
  outside: async ({}, use) => {
    const outside: string[] = [];
    await use(outside);
    expect(outside, '瀏覽器不能連到這台電腦以外的網址').toEqual([]);
  },
  context: async ({ context, outside, akn: _akn }, use) => {
    watch(context, outside);
    await use(context);
  },
  visitor: async ({ browser, outside, akn: _akn }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext();
      watch(context, outside);
      contexts.push(context);
      return context.newPage();
    });
    for (const context of contexts) await context.close();
  },
});

// ---------------------------------------------------------------- 等待

/** 某一種請求的第一個先不放行；呼叫回傳的函式才放行，或讓它斷線。 */
export function hold(target: { rule: Rule }, matches: (method: string, url: string) => boolean): (verdict?: 'drop') => void {
  let release!: (verdict?: 'drop') => void;
  const decided = new Promise<'drop' | undefined>((done) => { release = done; });
  let held = false;
  let dropped = false;
  target.rule = async ({ method, url }) => {
    if (method === 'OPTIONS' || !matches(method, url)) return undefined;
    if (held) return dropped ? 'drop' : undefined; // 斷線之後，瀏覽器會自己再連一次
    held = true;
    const verdict = await decided;
    dropped = verdict === 'drop';
    return verdict;
  };
  return release;
}

/** 確認「沒有變」之前，讓網頁把剛收到的回應處理完。 */
export const settle = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => { setTimeout(done, 100); }));

// ---------------------------------------------------------------- 首頁

export const googleButton = (page: Page): Locator => page.getByRole('button', { name: '使用 Google 帳號登入' });
export const consoleLink = (page: Page): Locator => page.getByRole('link', { name: '管理後台' });

/** 在首頁的 Google 登入選一個帳號。 */
export async function signIn(page: Page, email: string): Promise<void> {
  await page.getByLabel('假的 Google 帳號').fill(email);
  await googleButton(page).click();
}

/** 這個瀏覽器替網站存著的全部東西。 */
export const kept = (page: Page): Promise<string[]> => page.evaluate(() => Object.values({ ...localStorage, ...sessionStorage }));

// ---------------------------------------------------------------- 看雲端的備份

/** 雲端硬碟裡的一個檔案，跟 App 上傳的一樣。 */
export const cloudFile = (name: string, body: unknown, props: Record<string, string> = {}, hidden = true): CloudFile => ({
  id: `file-${randomUUID()}`, name, hidden, props, created: '2026-12-01T00:00:00.000Z', body: Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
});
/** 看得到的資料夾裡的一個檔案：圖片或影片。 */
export const cloudMedia = (name: string, body: Buffer = PICTURE): CloudFile => cloudFile(name, body, {}, false);
/** 一張很小的圖片。 */
export const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

export const googleWindow = (page: Page): Locator => page.getByRole('dialog', { name: 'Google 的視窗' });
export const carryOn = (page: Page): Locator => page.getByRole('button', { name: '繼續', exact: true });

/** 在 Google 的視窗選帳號並同意；without 是沒有勾選的權限。 */
export async function agree(page: Page, email: string, without?: string): Promise<void> {
  await googleWindow(page).getByLabel('帳號').fill(email);
  if (without) await googleWindow(page).getByLabel(without).uncheck();
  await googleWindow(page).getByRole('button', { name: '同意' }).click();
}

/** 打開看備份的那一頁並登入。 */
export async function openCloud(page: Page, site: Site, email = MEI): Promise<void> {
  await page.goto(`${site.url}cloud.html`);
  await page.getByRole('button', { name: '用 Google 登入' }).click();
  await agree(page, email);
  await expect(page.locator('#who')).toHaveText(email);
}

// ---------------------------------------------------------------- 管理後台

export type Tab = '字體' | 'App 版本' | '意見回饋' | '管理員' | '操作紀錄' | '系統';
export const tab = (page: Page, name: Tab): Locator => page.getByRole('button', { name, exact: true });

/** 從首頁登入，再打開後台。 */
export async function enterConsole(page: Page, akn: Akn, email = ADMIN): Promise<void> {
  await page.goto(akn.site.url);
  await signIn(page, email);
  await consoleLink(page).click();
  await expect(page.getByRole('heading', { name: '字體清單' })).toBeVisible();
}

/** 每個分頁打開時向後端要的資料。 */
const LOADS: Record<Tab, string[]> = { 字體: ['/fonts', '/overview'], 'App 版本': ['/app-config'], 意見回饋: ['/feedback'], 管理員: ['/admins'], 操作紀錄: ['/audit'], 系統: ['/overview'] };

/** 打開後台的一個分頁，等它用新的資料畫好。 */
export async function openTab(page: Page, name: Tab): Promise<void> {
  const loaded = LOADS[name].map((path) => page.waitForResponse((reply) => new URL(reply.url()).pathname === `${APP}/api/admin${path}` && reply.request().method() === 'GET'));
  await tab(page, name).click();
  for (const reply of await Promise.all(loaded)) await reply.finished();
  await settle(page);
  const sign: Record<Tab, Locator> = {
    字體: page.getByRole('heading', { name: '字體清單' }),
    'App 版本': page.getByLabel('最低可用 App 版本'),
    意見回饋: page.getByRole('heading', { name: '個資刪除請求' }),
    管理員: page.getByRole('button', { name: '新增管理員' }),
    操作紀錄: page.getByText('只能看，不能改或刪'),
    系統: page.getByRole('button', { name: '重新載入快取' }),
  };
  await expect(sign[name]).toBeVisible();
}

/** 做一個會先問一次的動作，按「確定」或「取消」，回傳問了什麼。 */
export async function asked(page: Page, action: () => Promise<void>, choice: '確定' | '取消' = '確定'): Promise<string> {
  const question = page.waitForEvent('dialog', { timeout: 10_000 }).then(async (dialog) => {
    const text = dialog.message();
    await (choice === '確定' ? dialog.accept() : dialog.dismiss());
    return text;
  });
  await action();
  return question;
}

/** 同時包含這幾樣東西的最小一塊。 */
function block(page: Page, ...inside: Locator[]): Locator {
  return inside.reduce((found, has) => found.filter({ has }), page.getByRole('main').locator('div')).last();
}

/** 字體清單裡的一個字體。 */
export function font(page: Page, id: number): { block: Locator; name: Locator; sort: Locator; licensed: Locator; disabled: Locator; statement: Locator; file: Locator; progress: Locator; remove: Locator } {
  const found = block(page, page.getByText(`ID ${id}`, { exact: true }), page.getByLabel('停用'));
  return {
    block: found,
    name: found.getByLabel('名稱'), sort: found.getByLabel('排序'), licensed: found.getByLabel('有授權'), disabled: found.getByLabel('停用'),
    statement: found.getByLabel('來源／授權說明'), file: found.locator('input[type=file]'), progress: found.getByRole('progressbar'),
    remove: found.getByRole('button', { name: '刪除' }),
  };
}

/** 「新增字體」那一塊。 */
export function newFont(page: Page): { name: Locator; sort: Locator; licensed: Locator; statement: Locator; add: Locator } {
  const found = block(page, page.getByRole('heading', { name: '新增字體' }), page.getByRole('button', { name: '新增字體' }));
  return {
    name: found.getByLabel('名稱'), sort: found.getByLabel('排序'), licensed: found.getByLabel('有授權'), statement: found.getByLabel('來源／授權說明'),
    add: found.getByRole('button', { name: '新增字體' }),
  };
}

/** 改一個欄位並離開它（離開時才會存）。 */
export async function edit(field: Locator, text: string): Promise<void> {
  await field.fill(text);
  await field.press('Tab');
}

export const chooseFile = (field: Locator, buffer: Buffer = fontFile(), name = 'font.otf.gz'): Promise<void> => field.setInputFiles({ name, mimeType: 'application/gzip', buffer });

/** 清單上含有這段文字的那一列（不算標題列）。 */
export const row = (page: Page, text: string): Locator => page.getByRole('row').filter({ has: page.getByRole('cell'), hasText: text });

/** 打開的那一則意見回饋。 */
export const opened = (page: Page): Locator => block(page, page.getByRole('button', { name: '關閉' }), page.getByRole('heading', { name: '快照' }));

export async function openReport(page: Page, text: string): Promise<Locator> {
  const loaded = page.waitForResponse((reply) => /\/api\/admin\/feedback\/[0-9a-f-]{36}$/.test(reply.url()) && reply.request().method() === 'GET');
  await row(page, text).click();
  await (await loaded).finished();
  await settle(page);
  await expect(opened(page)).toBeVisible();
  return opened(page);
}

export async function addAdmin(page: Page, email: string, note = ''): Promise<void> {
  // 意見回饋的分頁也有 Email 與備註，只找現在看得到的。
  await page.getByLabel('Email', { exact: true }).filter({ visible: true }).fill(email);
  await page.getByLabel('備註', { exact: true }).filter({ visible: true }).fill(note);
  await page.getByRole('button', { name: '新增管理員' }).click();
}
