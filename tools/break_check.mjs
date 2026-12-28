// 故意弄壞：複製一份網站與後端，一次改壞一個地方，對應的案例必須因此失敗。
// 用法：在這個 repo 執行 node tools/break_check.mjs [第幾項 ...]，不寫就全部做。原本的程式不會被動到。
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import database from '../database.ts';

const root = join(import.meta.dirname, '..', '..');
const tests = join(root, 'all-know-note-playwright');
/** 複製哪裡的網站與後端：和跑測試時一樣，可以用 WEB_DIR、BACKEND_DIR 指到別的位置。 */
const PARTS = {
  web: { dir: 'all-know-note-web', from: process.env.WEB_DIR, links: [] },
  backend: { dir: 'router-backend', from: process.env.BACKEND_DIR, links: ['.venv'] },
};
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
  { what: '沒寫發布的時間', part: 'web', file: ADMIN, from: '`${release.version}（${fmtTime(release.published_at)}）`', to: 'release.version', cases: ['ADM-17'], why: /發布的台北時間/ },
  { what: '連不上後端就不登出', part: 'web', file: ADMIN, from: 'try { await api.call("POST", "/api/admin/logout"); } finally { api.setToken(null); showLogin(); }', to: 'await api.call("POST", "/api/admin/logout"); api.setToken(null); showLogin();', cases: ['ADM-5'], why: /你的筆記只在你手上/ },
  { what: '發布不等剛才的修改', part: 'web', file: ADMIN, from: '(await Promise.allSettled([...saving])).find(', to: '[].find(', cases: ['ADM-47'], why: /新名稱|先不發布|要刪掉的|沒有發布/ },
  { what: '新增不算在還沒存好的修改裡', part: 'web', file: ADMIN, from: 'await inTurn(() => api.call("POST", "/api/admin/fonts", { name, sort, licensed, attribution }));', to: 'await api.call("POST", "/api/admin/fonts", { name, sort, licensed, attribution });', cases: ['ADM-47'], why: /先不發布|沒有發布/ },
  { what: '刪除不算在還沒存好的修改裡', part: 'web', file: ADMIN, from: 'await inTurn(() => api.call("DELETE", "/api/admin/fonts/" + b.dataset.delFont));', to: 'await api.call("DELETE", "/api/admin/fonts/" + b.dataset.delFont);', cases: ['ADM-47'], why: /要刪掉的/ },
  { what: '重畫之後忘了正在上傳', part: 'web', file: ADMIN, from: 'const uploading = new Map();', to: 'const uploading = new Map(); uploading.has = () => false;', cases: ['ADM-20'], why: /之後/ },
  { what: '上傳結束後沒有解除鎖定', part: 'web', file: ADMIN, from: 'uploading.delete(id);', to: '', cases: ['ADM-21'], why: /toBeHidden|toBeEnabled/ },
  { what: '重畫時不管有沒有人在打字', part: 'web', file: ADMIN, from: 'if (typing && editing.value !== editing.defaultValue) {', to: 'if (false) {', cases: ['ADM-23'], why: /打到一半|toHaveValue/ },
  { what: '離開正在打字的欄位時不重畫', part: 'web', file: ADMIN, from: '() => { fontsRedrawWaiting = false; loadFonts(); }', to: '() => { fontsRedrawWaiting = false; }', cases: ['ADM-23'], why: /離開之後換成新的/ },
  { what: '重畫時清掉「新增字體」的欄位', part: 'web', file: ADMIN, from: 'NEW_FONT_FIELDS.forEach((id, i) => { $(id).value = draft[i]; });', to: '', cases: ['ADM-23'], why: /新增到一半/ },
  { what: '新增做完時清掉之後才打的', part: 'web', file: ADMIN, from: 'if ($(id).value === text) $(id).value = "";', to: '$(id).value = "";', cases: ['ADM-23'], why: /送出之後才打的還在/ },
  { what: '重畫時清掉還在存的修改', part: 'web', file: ADMIN, from: 'if (!el) continue;  // the font has been deleted', to: 'continue;', cases: ['ADM-23'], why: /還在存|別的存好之後/ },
  { what: '重畫之後沒有標出被拒絕的文字', part: 'web', file: ADMIN, from: 'edit.refused = true;', to: '', cases: ['ADM-23'], why: /別的存好之後還標著|標出來/ },
  { what: '被拒絕的文字沒有紅框', part: 'web', file: 'css/style.css', from: 'input[aria-invalid="true"], textarea[aria-invalid="true"] { border-color: var(--danger); }', to: '', cases: ['ADM-23'], why: /標出來/ },
  { what: '斷線沒存成功的文字不再重試', part: 'web', file: ADMIN, from: 'if (el.getAttribute("aria-invalid") === "true") el.onchange();', to: '', cases: ['ADM-23'], why: /waitForResponse/ },
  { what: '勾選被拒絕後留在畫面上', part: 'web', file: ADMIN, from: 'unsaved.delete(field);\n              renderFonts();', to: 'unsaved.delete(field);', cases: ['ADM-55'], why: /not\.toBeChecked/ },
  { what: '快取沒更新也不說', part: 'web', file: ADMIN, from: 'message("已儲存" + (r.cache_reloaded ? "" : CACHE_STALE)', to: 'message("已儲存"', cases: ['ADM-14'], why: /已儲存/ },
  { what: '沒寫原因也不多問', part: 'web', file: ADMIN, from: 'if (leavesReasonBlank() && !confirm(', to: 'if (false && !confirm(', cases: ['ADM-60'], why: /多問一次/ },
  { what: '清掉原因時不多問', part: 'web', file: ADMIN, from: '(!!c.force_reason.trim() || newerVersion(now.min_app_version, c.min_app_version))', to: 'newerVersion(now.min_app_version, c.min_app_version)', cases: ['ADM-60'], why: /多問一次/ },
  { what: '照字母比版本新舊', part: 'web', file: ADMIN, from: 'newerVersion(now.min_app_version, c.min_app_version))', to: 'now.min_app_version > c.min_app_version)', cases: ['ADM-60'], why: /多問一次/ },
  { what: '版本調低也多問', part: 'web', file: ADMIN, from: 'x[at] > y[at]', to: 'x[at] !== y[at]', cases: ['ADM-60'], why: /儲存時問的/ },
  { what: '篩選的值沒有資料了還留著', part: 'web', file: ADMIN, from: 'if (gone.length) {', to: 'if (false) {', cases: ['ADM-39'], why: /留下來的/ },
  { what: '排序照舊用 parseInt', part: 'web', file: ADMIN, from: '(/^[+-]?\\d{1,9}$/.test(text) ? Number(text) : null)', to: '(parseInt(text, 10) || 0)', cases: ['ADM-43'], why: /排序要是整數/ },
  { what: '手機寬度還是用表格', part: 'web', file: 'css/style.css', from: '@media (max-width: 880px) {', to: '@media (max-width: 300px) {', cases: ['ADM-13'], why: /左右捲動/ },
  { what: '長字串不換行', part: 'web', file: 'css/style.css', from: '.console .card p { overflow-wrap: anywhere; }', to: '', cases: ['ADM-13'], why: /要左右捲動的地方/ },
  { what: '頁首的長帳號不換行', part: 'web', file: 'css/style.css', from: '.console #who { white-space: normal; overflow-wrap: anywhere; }', to: '', cases: ['ADM-13'], why: /要左右捲動的地方/ },
  { what: '清單帶著 Email', part: 'backend', file: `${APP}/feedback.py`, from: '_LIST_COLUMNS = ("id", "received_at",', to: '_LIST_COLUMNS = ("id", "received_at", "email",', cases: ['ADM-26'], why: /@example\.com/ },
  { what: 'Email 照內容裡寫的', part: 'backend', file: `${APP}/routes.py`, from: '    email = claims["email"]\n', to: '    email = body.get("email") or claims["email"]\n', cases: ['API-21'], why: /mei@example\.com/ },
  { what: '過期的意見回饋不刪', part: 'backend', file: `${APP}/feedback.py`, from: 'received_at < now() - make_interval(days => %s)"', to: 'received_at < now() - make_interval(days => %s) AND false"', cases: ['API-30'], why: /91 天前/ },
  { what: '存下 Google 帳號編號', part: 'backend', file: `${APP}/routes.py`, from: 'row["email"] = email\n', to: 'row["email"] = email\n            row["install_id"] = sub\n', cases: ['API-31'], why: /google-id-/ },
  { what: '停用的字體從清單消失', part: 'backend', file: `${APP}/fonts.py`, from: "WHERE download_url <> '' ORDER BY", to: "WHERE download_url <> '' AND NOT disabled ORDER BY", cases: ['API-16'], why: /甲字體|toMatchObject/ },
  { what: '訊息寫英文的欄位代號', part: 'backend', file: `${APP}/app_config.py`, from: 'f"「{NAMES[key]}」要是', to: 'f"{key} 要是', cases: ['ADM-57'], why: /更新連結/ },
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
  const from = resolve(tests, part.from ?? join('..', part.dir));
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
