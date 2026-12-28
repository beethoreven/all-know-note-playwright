"""給測試用的拋棄式後端：router-backend 的原始碼、這次專用的資料庫、假的 Google 登入、假的 GitHub。

用 router-backend 自己的虛擬環境執行：

    <router-backend>/.venv/bin/python serve.py <router-backend 的位置> <網站的來源，例如 http://127.0.0.1:1234>

從標準輸入一行一個 JSON 指令，各回一行 JSON；標準輸入關掉就刪掉資料庫、結束：

    {"do": "reset"}                              全新的一份：資料清空、次數歸零、假的 GitHub 清空，回傳後端的埠
    {"do": "config", "change": {...}}            換掉幾個設定（reset 會換回來）
    {"do": "database", "up": false}              資料庫連不上
    {"do": "cache", "loaded": false}             快取還沒載入
    {"do": "cache", "works": false}              快取沒辦法重新載入
    {"do": "forget"}                             忘掉記憶體裡的管理員登入狀態（等於過了快取的時間）
    {"do": "github", "mode": "ok"}               ok、offline（連不上）、upload-offline（傳檔時連不上）、
                                                 refuse（拒絕檔案）、hold（收下檔案但先不回應，換成 ok 才放行）
    {"do": "files"}                              假的 GitHub 上現在有哪些檔案
    {"do": "release", "version": "2.0.1"}        App 最新的 Release，並讓後端查一次
    {"do": "sql", "text": "...", "values": []}   直接對測試的資料庫執行
    {"do": "pause"}                              下一個確認管理員身分的請求，查完資料庫之後先停住
    {"do": "paused"}                             等到它真的停住了才回答
    {"do": "resume"}                             讓它往下做

假的 Google 登入：憑證寫成 "tok:<帳號編號>:<Email>" 就當作那個帳號，其他一律無效；Email 用 expired- 開頭的
當作過期的憑證。
"""

from __future__ import annotations

import dataclasses
import hashlib
import json
import logging
import os
import re
import socket
import sys
import threading
from pathlib import Path

BACKEND = Path(sys.argv[1]).resolve()
SITE = sys.argv[2]
sys.path.insert(0, str(BACKEND))

import dotenv  # noqa: E402

# 後端啟動時會讀自己資料夾裡的 .env。這裡一律不讀：設定只用下面寫的測試值。
dotenv.load_dotenv = lambda *_a, **_k: False

import psycopg  # noqa: E402
from psycopg import sql  # noqa: E402
from werkzeug.exceptions import ClientDisconnected  # noqa: E402
from werkzeug.serving import make_server  # noqa: E402
from werkzeug.wrappers import Request, Response  # noqa: E402

HERE = ("127.0.0.1", "localhost", "::1")
SERVER = "postgresql://postgres@127.0.0.1:5434"
DATABASE = f"akn_playwright_{os.getpid()}"
CLOSED = "http://127.0.0.1:9"  # 沒有程式在聽的埠：連過去馬上失敗


def keep_inside() -> None:
    """這個行程只連得到這台電腦：查別的網域、連別的位址都直接失敗。"""
    connect, lookup = socket.socket.connect, socket.getaddrinfo

    def checked_connect(self, address):
        if isinstance(address, tuple) and address[0] not in HERE:
            raise OSError(f"測試只能連到這台電腦，不能連 {address[0]}")
        return connect(self, address)

    def checked_lookup(host, *args, **kwargs):
        if host not in HERE:
            raise socket.gaierror(f"測試只能連到這台電腦，不能查 {host}")
        return lookup(host, *args, **kwargs)

    socket.socket.connect = checked_connect
    socket.getaddrinfo = checked_lookup


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def drop_databases(*, also_mine: bool) -> None:
    """刪掉這個行程的資料庫；順便刪掉以前被強制結束、沒刪到的。"""
    with psycopg.connect(f"{SERVER}/postgres", autocommit=True) as conn:
        names = [r[0] for r in conn.execute("SELECT datname FROM pg_database WHERE datname LIKE 'akn\\_playwright\\_%'")]
        for name in names:
            pid = int(name.rsplit("_", 1)[-1])
            if (also_mine and pid == os.getpid()) or not _alive(pid):
                conn.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name)))


def serve(app) -> int:
    """在這台電腦上由系統挑一個埠，放到背景執行。"""
    server = make_server("127.0.0.1", 0, app, threaded=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_port


# ---------------------------------------------------------------- 假的 GitHub

class GitHub:
    """只做後端用到的：找 Release、建 Release、傳檔案、刪檔案、最新的 Release。"""

    def __init__(self) -> None:
        self.url = f"http://127.0.0.1:{serve(self)}"
        self.gate = threading.Event()
        self.clear()

    def clear(self) -> None:
        self.gate.set()
        self.mode = "ok"
        self.fonts_release = False
        self.latest: dict | None = None
        self.files: dict[int, dict] = {}

    def __call__(self, environ, start_response):
        request = Request(environ)
        return self._answer(request)(environ, start_response)

    def _answer(self, request: Request) -> Response:
        def reply(status: int, body=None) -> Response:
            return Response(json.dumps(body) if body is not None else b"", status, mimetype="application/json")

        path = request.path
        if request.method == "GET" and path.endswith("/releases/latest"):
            return reply(200, self.latest) if self.latest else reply(404, {"message": "Not Found"})
        if request.method == "GET" and "/releases/tags/" in path:
            return reply(200, {"id": 1}) if self.fonts_release else reply(404, {"message": "Not Found"})
        if request.method == "POST" and path.endswith("/releases"):
            self.fonts_release = True
            return reply(201, {"id": 1})
        if request.method == "POST" and path.endswith("/assets"):
            try:
                body = request.get_data()
            except ClientDisconnected:  # 後端傳到一半發現檔案不對，停下來了
                return reply(400)
            if self.mode == "refuse":
                return reply(403, {"message": "Forbidden"})
            self.gate.wait(60)
            number, name = len(self.files) + 1, request.args["name"]
            repo = path.split("/repos/")[1].split("/releases")[0]
            self.files[number] = {"name": name, "bytes": len(body), "sha256": hashlib.sha256(body).hexdigest(), "deleted": False}
            return reply(201, {"id": number, "browser_download_url": f"https://github.com/{repo}/releases/download/all-know-note/{name}"})
        if request.method == "DELETE" and (found := re.search(r"/releases/assets/(\d+)$", path)):
            self.files[int(found[1])]["deleted"] = True
            return reply(204)
        return reply(404, {"message": "Not Found"})


# ---------------------------------------------------------------- 後端

class Counted:
    """包在後端外面，知道還有幾個請求沒做完：清空資料之前要等它們結束。"""

    def __init__(self, app) -> None:
        self._app = app
        self._done = threading.Condition()
        self._busy = 0

    def __call__(self, environ, start_response):
        with self._done:
            self._busy += 1
        try:
            return self._app(environ, start_response)
        finally:
            with self._done:
                self._busy -= 1
                self._done.notify_all()

    def wait(self) -> None:
        with self._done:
            if not self._done.wait_for(lambda: self._busy == 0, timeout=20):
                raise RuntimeError(f"還有 {self._busy} 個請求沒有做完")


def fake_google(token, client_id):
    if not client_id or not isinstance(token, str) or not token.startswith("tok:"):
        return None
    _, sub, email = token.split(":", 2)
    if email.startswith("expired-"):
        return None
    return {"sub": sub, "email": email.lower().strip(), "iat": None}


class Backend:
    def __init__(self) -> None:
        from router.root import build, mounted
        from shared import google_auth

        google_auth.verify = fake_google
        prefix = "ALL_KNOW_NOTE__"
        settings = {
            "DATABASE_URL": f"{SERVER}/{DATABASE}",
            "GOOGLE_CLIENT_ID": "test-client.apps.googleusercontent.com",
            "SESSION_SECRET": "playwright-session-secret",
            "ALLOWED_ORIGINS": f"https://all-know-note.github.io,{SITE}",
            "FIRST_ADMIN_EMAIL": "admin@example.com",
            "APP_REPO": "owner/app",
            "FONTS_REPO": "owner/fonts",
            "GITHUB_TOKEN": "test-github-token",
            # 快取由 reset 載入，不開背景執行緒：上一個案例的載入不會跑到下一個案例裡。
            "START_CACHE_LOADER": "0",
        }
        environ = {prefix + key: value for key, value in settings.items()}
        # 全部案例都從同一個位址來，整個服務每天的次數上限要放寬。
        environ["ROUTER_REQUESTS_PER_IP_PER_DAY"] = "10000000"
        # 先設好紀錄的層級，後端自己的設定就不會再生效：平常安靜，沒料到的錯誤照樣印出來。
        logging.basicConfig(level=logging.ERROR, format="%(levelname)s %(name)s: %(message)s")
        logging.getLogger("werkzeug").setLevel(logging.ERROR)  # 不然每個請求都會印一行
        root = build(environ=environ)
        if mounted(root)["/all-know-note"].load() is None:
            raise RuntimeError("後端載入失敗，原因在上面的輸出")

        from apps.all_know_note import admin_routes, auth, cache, config, db, github_release, latest_release, routes

        self.admin_routes, self.auth, self.cache, self.config = admin_routes, auth, cache, config
        self.db, self.github_release, self.latest_release, self.routes = db, github_release, latest_release, routes
        self.settings = config.get()
        self.github = GitHub()
        self.stopped, self.go = threading.Event(), threading.Event()
        self.app = Counted(root)
        self.port = serve(self.app)

    # ── 指令 ──

    def reset(self) -> dict:
        self.resume()
        self.github.gate.set()
        self.app.wait()
        self.github.clear()
        self.set_github("ok")
        self.config.set_current(self.settings)
        self.set_database(True)
        self.set_cache(works=True)
        with psycopg.connect(f"{SERVER}/{DATABASE}", autocommit=True) as conn:
            conn.execute("DROP SCHEMA public CASCADE")
            conn.execute("CREATE SCHEMA public")
        self.db.database.reset_for_tests()
        self.auth.admin.forget_all()
        self.auth.passes.reset_for_tests()
        self.latest_release.reset()
        for counter in (self.routes.check_quota, self.routes.feedback_attempts, self.routes.feedback_lookups,
                        self.routes.feedback_accepted, self.routes.revoke_attempts, self.admin_routes.login_attempts):
            counter.clear()
        self.cache.public.reset_for_tests()
        self.cache.public.reload()
        return {"port": self.port}

    def set_config(self, change: dict) -> None:
        self.config.set_current(dataclasses.replace(self.config.get(), **change))

    def set_database(self, up: bool) -> None:
        def down():
            raise psycopg.OperationalError("測試：資料庫連不上")

        vars(self.db.database).pop("connection", None)
        if not up:
            self.db.database.connection = down

    def set_cache(self, loaded: bool | None = None, works: bool | None = None) -> None:
        def broken():
            raise RuntimeError("測試：快取沒辦法重新載入")

        if loaded is False:
            self.cache.public.reset_for_tests()
        if works is not None:
            vars(self.cache.public).pop("reload", None)
            if not works:
                self.cache.public.reload = broken

    def set_github(self, mode: str) -> None:
        github, url = self.github_release, self.github.url
        self.github.mode = mode
        github.API = CLOSED if mode == "offline" else url
        github.UPLOADS = CLOSED if mode in ("offline", "upload-offline") else url
        self.latest_release.API = url
        if mode == "hold":
            self.github.gate.clear()
        else:
            self.github.gate.set()

    def release(self, version: str) -> None:
        self.github.latest = {"tag_name": f"v{version}", "assets": [{"name": f"all-know-note-{version}.apk"}]}
        self.latest_release.reset()
        self.latest_release.refresh_now()

    # ── 讓一個請求停在確認身分的那一步 ──

    def pause(self) -> None:
        admins = self.auth.admin.admins
        self.stopped.clear()
        self.go.clear()

        def stop_once(cur, email):
            answer = type(admins).is_admin(admins, cur, email)
            vars(admins).pop("is_admin", None)  # 只停這一個
            self.stopped.set()
            self.go.wait(30)
            return answer

        admins.is_admin = stop_once

    def paused(self) -> None:
        if not self.stopped.wait(20):
            raise RuntimeError("沒有請求停在確認身分那一步")

    def resume(self) -> None:
        vars(self.auth.admin.admins).pop("is_admin", None)
        self.go.set()

    def query(self, text: str, values: list) -> list:
        with psycopg.connect(f"{SERVER}/{DATABASE}", autocommit=True) as conn:
            cur = conn.execute(text, values or None)
            return [list(row) for row in cur.fetchall()] if cur.description else []

    def do(self, command: dict) -> dict:
        match command["do"]:
            case "reset":
                return self.reset()
            case "config":
                self.set_config(command["change"])
            case "database":
                self.set_database(command["up"])
            case "cache":
                self.set_cache(command.get("loaded"), command.get("works"))
            case "forget":
                self.auth.admin.forget_all()
            case "pause":
                self.pause()
            case "paused":
                self.paused()
            case "resume":
                self.resume()
            case "github":
                self.set_github(command["mode"])
            case "files":
                return {"files": list(self.github.files.values())}
            case "release":
                self.release(command["version"])
            case "sql":
                return {"rows": self.query(command["text"], command.get("values", []))}
            case other:
                raise ValueError(f"不認得的指令：{other}")
        return {}


def main() -> None:
    keep_inside()
    drop_databases(also_mine=False)
    with psycopg.connect(f"{SERVER}/postgres", autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(DATABASE)))
    try:
        backend = Backend()
        for line in sys.stdin:
            try:
                reply = backend.do(json.loads(line))
            except Exception as exc:  # noqa: BLE001  原因交給測試那一邊顯示
                reply = {"error": f"{type(exc).__name__}: {exc}"}
            print(json.dumps(reply, ensure_ascii=False, default=str), flush=True)
    finally:
        drop_databases(also_mine=True)


if __name__ == "__main__":
    main()
