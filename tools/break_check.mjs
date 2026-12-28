// 故意弄壞：複製一份網站與後端，一次改壞一個地方，對應的案例必須因此失敗。
// 用法：在這個 repo 執行 node tools/break_check.mjs [第幾項 ...]，不寫就全部做。原本的程式不會被動到。
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import database from '../database.ts';

const root = join(import.meta.dirname, '..', '..');
const tests = join(root, 'all-know-note-playwright');
const PARTS = { web: { dir: 'all-know-note-web', links: [] }, backend: { dir: 'router-backend', links: ['.venv'] } };
/** 同時做幾項；每一條線有自己的複本。 */
const LANES = Number(process.env.LANES ?? 4);

const HOME = 'js/home.js', API = 'js/api.js', ADMIN = 'js/admin.js', APP = 'apps/all_know_note';
/** why 是失敗訊息裡要出現的字，確認是因為這個原因失敗，不是別的地方剛好出錯。 */
const BREAKS = [
  { what: '條款載入失敗時不管現在是哪個頁籤', part: 'web', file: HOME, from: 'return show("<p>載入失敗，請重新整理。</p>");', to: '$("doc").innerHTML = "<p>載入失敗，請重新整理。</p>"; return;', cases: ['WEB-25'], why: /一句話說明/ },
  { what: '重新打開網站時不讀存著的登入狀態', part: 'web', file: HOME, from: 'if (api.token()) showAdmin();', to: '', cases: ['WEB-16', 'WEB-17'], why: /admin@example\.com|管理後台/ },
  { what: '後端說登入狀態無效也不收起入口', part: 'web', file: HOME, from: 'if (e.status !== 401 && e.status !== 403) return;', to: 'return;', cases: ['WEB-18'], why: /使用 Google 帳號登入/ },
  { what: '下載連結的檔名少了版本號', part: 'web', file: HOME, from: '/all-know-note-${v}.apk`', to: '/all-know-note.apk`', cases: ['WEB-4'], why: /toHaveAttribute/ },
  { what: '舊的 401 清掉現在的登入狀態', part: 'web', file: API, from: 'if (token() === sent) setToken(null);', to: 'setToken(null);', cases: ['WEB-19'], why: /admin@example\.com/ },
  { what: '等後端等到 10 分鐘', part: 'web', file: API, from: 'timeoutMs = 75000', to: 'timeoutMs = 600000', cases: ['WEB-20'], why: /連不上後端/ },
  { what: '#標籤 被當成標題', part: 'web', file: 'js/md.js', from: 'const HEADING = /^(#{1,4})\\s+(.*)$/;', to: 'const HEADING = /^(#{1,4})\\s*(.*)$/;', cases: ['WEB-12'], why: /#標籤|strict mode|toBeVisible/ },
  { what: '首頁准許執行行內程式', part: 'web', file: 'index.html', from: "script-src 'self' https", to: "script-src 'self' 'unsafe-inline' https", cases: ['WEB-23'], why: /inline/ },
  { what: '後台的安全設定准的是另一個後端', part: 'web', file: 'admin.html', from: 'connect-src \'self\' https://router-backend-3hl2.', to: 'connect-src \'self\' https://another-backend.', cases: ['ADM-15'], why: /字體清單|找不到要換成本機位址|toBeVisible/ },
  { what: '慢的舊回應蓋掉新的清單', part: 'web', file: ADMIN, from: 'if (mine !== gen.feedback) return;', to: '', cases: ['ADM-8'], why: /這是問題|這是建議/ },
  { what: '不跳脫別人寫的內容', part: 'web', file: ADMIN, from: '.replace(/[&<>"\']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", \'"\': "&quot;", "\'": "&#39;" })[c]);', to: ';', cases: ['ADM-12'], why: /描述/ },
  { what: '時間照瀏覽器的時區', part: 'web', file: ADMIN, from: 'timeZone: "Asia/Taipei", ', to: '', cases: ['ADM-11'], why: /16:22|04:30/ },
  { what: '發布前不問', part: 'web', file: ADMIN, from: 'if (!confirm("發布後，App 下次檢查更新就會拿到新的字體清單。確定？")) return;', to: '', cases: ['ADM-10'], why: /dialog|沒有送出修改/ },
  { what: '連不上後端就不登出', part: 'web', file: ADMIN, from: 'try { await api.call("POST", "/api/admin/logout"); } finally { api.setToken(null); showLogin(); }', to: 'await api.call("POST", "/api/admin/logout"); api.setToken(null); showLogin();', cases: ['ADM-5'], why: /你的筆記只在你手上/ },
  { what: '重畫之後忘了正在上傳', part: 'web', file: ADMIN, from: 'const uploading = new Map();', to: 'const uploading = new Map(); uploading.has = () => false;', cases: ['ADM-20'], why: /之後/ },
  { what: '上傳結束後沒有解除鎖定', part: 'web', file: ADMIN, from: 'uploading.delete(id);', to: '', cases: ['ADM-21'], why: /toBeHidden|toBeEnabled/ },
  { what: '重畫時不管有沒有人在打字', part: 'web', file: ADMIN, from: 'if (typing && editing.value !== editing.defaultValue) {', to: 'if (false) {', cases: ['ADM-23'], why: /打到一半|toHaveValue/ },
  { what: '快取沒更新也不說', part: 'web', file: ADMIN, from: 'message("已儲存" + (r.cache_reloaded ? "" : CACHE_STALE)', to: 'message("已儲存"', cases: ['ADM-14'], why: /已儲存/ },
  { what: '篩選的值沒有資料了還留著', part: 'web', file: ADMIN, from: 'if (gone.length) {', to: 'if (false) {', cases: ['ADM-39'], why: /留下來的/ },
  { what: '排序照舊用 parseInt', part: 'web', file: ADMIN, from: '(/^[+-]?\\d{1,9}$/.test(text) ? Number(text) : null)', to: '(parseInt(text, 10) || 0)', cases: ['ADM-43'], why: /排序要是整數/ },
  { what: '手機寬度還是用表格', part: 'web', file: 'css/style.css', from: '@media (max-width: 880px) {', to: '@media (max-width: 300px) {', cases: ['ADM-13'], why: /左右捲動/ },
  { what: '清單帶著 Email', part: 'backend', file: `${APP}/feedback.py`, from: '_LIST_COLUMNS = ("id", "received_at",', to: '_LIST_COLUMNS = ("id", "received_at", "email",', cases: ['ADM-26'], why: /@example\.com/ },
  { what: 'Email 照內容裡寫的', part: 'backend', file: `${APP}/routes.py`, from: '    email = claims["email"]\n', to: '    email = body.get("email") or claims["email"]\n', cases: ['API-21'], why: /mei@example\.com/ },
  { what: '過期的意見回饋不刪', part: 'backend', file: `${APP}/feedback.py`, from: 'received_at < now() - make_interval(days => %s)"', to: 'received_at < now() - make_interval(days => %s) AND false"', cases: ['API-30'], why: /91 天前/ },
  { what: '存下 Google 帳號編號', part: 'backend', file: `${APP}/routes.py`, from: 'row["email"] = email\n', to: 'row["email"] = email\n            row["install_id"] = sub\n', cases: ['API-31'], why: /google-id-/ },
  { what: '停用的字體從清單消失', part: 'backend', file: `${APP}/fonts.py`, from: "WHERE download_url <> '' ORDER BY", to: "WHERE download_url <> '' AND NOT disabled ORDER BY", cases: ['API-16'], why: /甲字體|toMatchObject/ },
  { what: '快取沒載入也扣一次檢查', part: 'backend', file: `${APP}/routes.py`, from: '    snap = cache.public.ensure_loaded()\n', to: '    check_quota.try_take(claims["sub"])\n    snap = cache.public.ensure_loaded()\n', cases: ['API-18'], why: /toBe/ },
  { what: '每一支 API 都給 CORS', part: 'backend', file: `${APP}/app.py`, from: 'paths=r"/api/admin/*"', to: 'paths=r"/*"', cases: ['API-3'], why: /session|undefined/ },
  { what: '登出後登入狀態還能用', part: 'backend', file: `${APP}/admin_routes.py`, from: '                admin.sessions.delete(cur, token)\n', to: '', cases: ['ADM-4', 'API-35'], why: /401/ },
  { what: '移除管理員卻留著他的登入', part: 'backend', file: `${APP}/admin_routes.py`, from: '        removed = admin.admins.remove(cur, email)\n        admin.sessions.delete_for_email(cur, email)\n        return removed', to: '        return admin.admins.remove(cur, email)', cases: ['ADM-33'], why: /使用 Google 帳號登入/ },
  { what: '登出後台沒有留紀錄', part: 'backend', file: `${APP}/admin_routes.py`, from: 'g.audit_actor = admin.sessions.resolve(cur, token)', to: 'pass', cases: ['API-50'], why: /logout/ },
  { what: '登出所有裝置失敗也扣一次', part: 'backend', file: `${APP}/routes.py`, from: '        revoke_attempts.give_back(claims["sub"])\n', to: '', cases: ['API-49'], why: /429|toBe/ },
  { what: '重新上傳蓋掉舊檔', part: 'backend', file: `${APP}/github_release.py`, from: 'name = f"font-{font_id}-{secrets.token_hex(4)}.otf.gz"', to: 'name = f"font-{font_id}.otf.gz"', cases: ['API-40'], why: /font-1/ },
];

const wanted = process.argv.slice(2).map(Number);
const queue = BREAKS.map((b, i) => ({ ...b, number: i + 1 })).filter((b) => !wanted.length || wanted.includes(b.number));
const work = mkdtempSync(join(tmpdir(), 'break-check-'));

/** 照版控的清單複製一份子 repo（包含還沒提交的修改）。 */
function copyOf(part, to) {
  const from = join(root, part.dir);
  for (const name of execFileSync('git', ['-C', from, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter(Boolean)) {
    if (existsSync(join(from, name))) cpSync(join(from, name), join(to, name), { recursive: true });
  }
  for (const d of part.links) if (existsSync(join(from, d))) symlinkSync(join(from, d), join(to, d));
}

function run(cases, dirs, out) {
  return new Promise((done) => {
    spawn('npx', ['playwright', 'test', '-g', cases.map((c) => `@${c}\\b`).join('|'), '--reporter=json', '--workers=1', `--output=${out}-files`], {
      cwd: tests, env: { ...process.env, BUILT: '1', WEB_DIR: dirs.web, BACKEND_DIR: dirs.backend, PLAYWRIGHT_JSON_OUTPUT_NAME: out }, stdio: 'ignore',
    }).on('close', done);
  });
}

const lines = new Map();
let bad = 0;
async function lane(number) {
  const dirs = {};
  for (const [name, part] of Object.entries(PARTS)) copyOf(part, dirs[name] = join(work, `lane${number}`, part.dir));
  for (let b; (b = queue.shift());) {
    const path = join(dirs[b.part], b.file);
    const good = readFileSync(path, 'utf8');
    if (good.split(b.from).length !== 2) { lines.set(b.number, [`❌ ${b.number}. ${b.what}：找不到要改的程式，程式改過了，這一項要更新`]); bad++; continue; }
    writeFileSync(path, good.replace(b.from, () => b.to));
    const out = join(work, `results_${b.number}.json`);
    await run(b.cases, dirs, out);
    writeFileSync(path, good);
    const specs = [];
    (function walk(list) { for (const s of list) { specs.push(...(s.specs ?? [])); walk(s.suites ?? []); } })(JSON.parse(readFileSync(out, 'utf8')).suites);
    lines.set(b.number, b.cases.map((id) => {
      const mine = specs.filter((s) => s.tags.includes(id));
      const errors = mine.flatMap((s) => s.tests.flatMap((t) => t.results.flatMap((r) => r.errors.map((e) => e.message.replaceAll(/\u001b\[[\d;]*m/g, '')))));
      const caught = errors.find((e) => b.why.test(e));
      if (!caught) bad++;
      return `${caught ? '✅' : '❌'} ${b.number}. ${b.what} → ${id} ${caught ? '有抓到' : errors.length ? '失敗了，但不是因為這個原因' : '沒有失敗，案例寫得不夠好'}：${(caught ?? errors[0] ?? '').split('\n').filter((l) => l.trim()).slice(0, 4).join(' ｜ ').slice(0, 200)}`;
    }));
  }
}

const stop = await database();
try {
  await Promise.all(Array.from({ length: Math.min(LANES, queue.length) }, (_, i) => lane(i + 1)));
} finally {
  stop?.();
  rmSync(work, { recursive: true, force: true });
}
for (const [, text] of [...lines].sort(([a], [b]) => a - b)) console.log(text.join('\n'));
process.exitCode = bad ? 1 : 0;
