import { execFileSync } from 'node:child_process';
import net from 'node:net';
import { resolve } from 'node:path';

/** router-backend 自己的本機 Postgres（埠 5434）。每個工作行程在裡面建一個自己的資料庫，結束時刪掉。 */
const SCRIPT = resolve(import.meta.dirname, '../router-backend/tools/local_db.sh');

function listening(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); done(true); });
    socket.once('error', () => done(false));
  });
}

/** 還沒開就打開，測完再關掉；本來就開著的，留給正在用的人。 */
export default async function database(): Promise<(() => void) | void> {
  if (await listening(5434)) return;
  execFileSync('bash', [SCRIPT, 'start'], { stdio: 'ignore' });
  return () => { execFileSync('bash', [SCRIPT, 'stop'], { stdio: 'ignore' }); };
}
