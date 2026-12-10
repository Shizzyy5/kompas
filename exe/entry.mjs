// Компас.exe — сервер, админка и панель на компьютере с Windows. Собирается exe/build.sh (Node.js Single Executable Application).
// Режимы:
//   Kompas.exe                 переносная версия: сервер в этом окне, данные в папке data рядом с exe, браузер открывается сам;
//   Kompas.exe --service       установленная версия: сервер без окна (запускает планировщик Windows при включении ПК);
//   Kompas.exe --open admin    ярлык «Компас — админка»: найти работающий сервер и открыть админку в Edge;
//   Kompas.exe --open panel    ярлык «Компас — панель»: открыть экран панели в Edge на весь экран.
// Установленная версия отличается файлом kompas.json рядом с exe: { "dataDir": "C:\\ProgramData\\Kompas\\data" }.
import { dirname, join } from 'node:path';
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { exec, spawn } from 'node:child_process';

const root = dirname(process.execPath);
const args = process.argv.slice(2);
let cfg = null;
try { cfg = JSON.parse(readFileSync(join(root, 'kompas.json'), 'utf8')); } catch { /* переносная версия */ }
const installed = !!(cfg && cfg.dataDir);
process.env.KOMPAS_ROOT ??= root;
process.env.KOMPAS_DATA_DIR ??= installed ? cfg.dataDir.replace(/%([^%]+)%/g, (m, v) => process.env[v] ?? m) : join(root, 'data');
process.env.TZ ??= 'Asia/Almaty';
// Админка программы на компьютере школы по умолчанию открыта только из локальной сети (меняется в «Настройках»).
process.env.KOMPAS_ADMIN_NETWORK ??= 'lan';
process.title = 'Компас';
// Адрес работающего сервера для ярлыков: рядом с папкой данных, но читается обычными пользователями.
const LAUNCH = join(dirname(process.env.KOMPAS_DATA_DIR), 'launch.json');
// Служебное предупреждение Node о SQLite пользователю не нужно.
const emit = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w?.message ?? w).includes('SQLite') ? undefined : emit.call(process, w, ...a));

const line = '─'.repeat(64);
const PORTS = [8080, 8090, 8181, 18080];

function edgePath() {
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  return pf.map((p) => join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find((p) => existsSync(p));
}
// Окно сообщения (у установленной версии нет консоли).
function message(text, title = 'Компас') {
  const q = (s) => String(s).replace(/'/g, "''");
  spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
    `Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show('${q(text)}', '${q(title)}')`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

async function openApp(what) {
  // Ждём сервер до минуты: после включения ПК он стартует не сразу.
  let info = null;
  for (let i = 0; i < 60 && !info; i++) {
    try {
      const l = JSON.parse(readFileSync(LAUNCH, 'utf8'));
      const r = await fetch(`http://127.0.0.1:${l.port}/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) info = l;
    } catch { /* ещё не запустился */ }
    if (!info) await new Promise((r) => setTimeout(r, 1000));
  }
  if (!info) { message('Сервер «Компаса» не отвечает.\n\nПерезагрузите компьютер. Если не помогло — переустановите программу.'); return; }
  const base = `http://localhost:${info.port}`;
  const edge = edgePath();
  const profile = join(process.env.LOCALAPPDATA || root, 'Kompas', what === 'panel' ? 'panel' : 'admin');
  let a;
  if (what === 'panel') {
    if (!info.panel) { message('В программе нет ни одной панели. Добавьте её в админке: раздел «Панели».'); return; }
    // Во весь экран без адресной строки. Выйти — кнопка «×» в углу панели или Alt+F4.
    a = ['--kiosk', `${base}/panel/?t=${info.panel}&exit=1`, '--edge-kiosk-type=fullscreen', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--overscroll-history-navigation=0'];
  } else {
    a = [`--app=${base}/admin/`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-size=1400,900'];
  }
  if (edge) spawn(edge, a, { detached: true, stdio: 'ignore' }).unref();
  else exec(`cmd /c start "" "${what === 'panel' ? `${base}/panel/?t=${info.panel}&exit=1` : `${base}/admin/`}"`);
}

async function serve({ service }) {
  const { main } = await import('../src/server.js');
  const { app, port, dataDir } = await main({ ports: PORTS, logger: false });
  const panel = app.db.get('SELECT token FROM panels ORDER BY id LIMIT 1');
  try { writeFileSync(LAUNCH, JSON.stringify({ port, panel: panel?.token || null, pid: process.pid })); } catch { /* переносная версия без прав */ }
  if (service) return;
  const base = `http://localhost:${port}`;
  let pw = '';
  try { pw = readFileSync(join(dataDir, 'admin-password.txt'), 'utf8').trim(); } catch { /* пароль уже сменили и файл удалили */ }
  console.log(`\n${line}\n  КОМПАС работает. Не закрывайте это окно, пока пользуетесь программой.\n${line}\n`);
  console.log(`  Админка:      ${base}/admin/`);
  if (panel) console.log(`  Экран панели: ${base}/panel/?t=${panel.token}`);
  console.log(pw ? `\n  ${pw.split('\n').slice(0, 2).join('\n  ')}\n` : '\n  Пароль администратора вы уже сменили.\n');
  console.log(`  Данные хранятся в папке: ${dataDir}`);
  console.log(`  Закрыть программу — закройте это окно.\n${line}\n`);
  if (process.platform === 'win32' && !process.env.KOMPAS_NO_BROWSER) {
    await openApp('admin');
    if (panel) setTimeout(() => openApp('panel'), 1200);
  }
}

(async () => {
  const i = args.indexOf('--open');
  try {
    if (i >= 0) await openApp(args[i + 1] === 'panel' ? 'panel' : 'admin');
    else if (args.includes('--service')) await serve({ service: true });
    else if (installed) await openApp('admin'); // двойной щелчок по exe установленной версии
    else await serve({ service: false });
  } catch (e) {
    if (args.includes('--service')) {
      try { appendFileSync(join(process.env.KOMPAS_DATA_DIR, 'error.log'), `${new Date().toISOString()} ${e.stack || e.message}\n`); } catch { /* некуда писать */ }
      process.exit(1); // планировщик перезапустит через минуту
    }
    if (i >= 0 || installed) { message(`Компас не запустился: ${e.message}`); setTimeout(() => process.exit(1), 1500); return; }
    console.error(`\n  Компас не запустился: ${e.message}\n  Закройте окно и попробуйте ещё раз; если повторяется — пришлите этот текст разработчику.\n`);
    process.stdin.resume();
  }
})();
