#!/usr/bin/env node
// Помощник DMM: даёт странице DMM на вашем сайте доступ к этому компьютеру —
// запуск команд и своих инструментов (скрипты на любых языках), браузер, локальные MCP-серверы, загрузку страниц и поиск без ограничений браузера.
// Каждый запуск программы пользователь разрешает в окне помощника (вкладка http://127.0.0.1:47322),
// которое страница сайта нажать не может.
// Связь со страницей — только через интернет: помощник сам ставит и запускает Cloudflare Tunnel (cloudflared; без аккаунта и белого IP)
// и получает адрес https://….trycloudflare.com; запросы не через этот адрес не принимаются. Адрес меняется при каждом запуске:
// новый — в окне помощника, страница подключается к нему заново (адрес и код).
// Таймеры DMM: страница передаёт сроки; если она закрыта (нет связи дольше 90 с), в срок помощник открывает её адрес.
//
// Установка и запуск: файл со страницы DMM («Компьютер» → «Установить помощника»): Windows, macOS, Linux — загрузчик (сам ставит Node.js, если его нет);
// Android — приложение (APK, Node.js внутри). Вручную (Node.js 22+, без зависимостей):
//   node agents-helper.mjs --origin https://ваш-сайт
// Параметры:
//   --origin URL   сайт, которому можно подключаться (можно несколько раз)
//   --port N       порт запросов страницы (по умолчанию 47321; окно помощника — на следующем, 47322, только на этом устройстве)
//   --dir ПАПКА    рабочая папка: скиллы, файлы, запуски (по умолчанию ~/AgentsWorkspace)
//   --no-open      не открывать окно разрешений само (адрес печатается в консоли)
//   --no-lan       не принимать устройства сети из домашней сети (по умолчанию — порт --port + 2, только в сети устройств)
//   --no-update    не обновляться (по умолчанию помощник берёт последнюю версию из корня открытого репозитория onelinkservice/Helpers по кнопке «Проверить обновление» в своём окне)
// Окно помощника: имя устройства, интернет-адрес, код подключения (10 минут), ограничения на этом устройстве, запросы на разрешение.
// CFD_URL (необязательно) — другое место загрузки cloudflared; CLOUDFLARED — путь к уже установленному (в приложении для Android — свой: скачанные файлы там не запускаются).
// Поиск: по умолчанию DuckDuckGo; с переменной окружения BRAVE_API_KEY — Brave Search API.
import http from 'node:http';
import {spawn, execFile} from 'node:child_process';
import {promises as fs} from 'node:fs';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import zlib from 'node:zlib';
import https from 'node:https';
import dnsCb from 'node:dns';
import vm from 'node:vm';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';

const argv = process.argv.slice(2);
// движок DMM отдельным процессом (запрос 46, решение 3): помощник запускает этот же файл с --engine — дальше этой строки такой процесс не идёт
if (argv[0] === '--engine') await engineChild();
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const all = k => argv.flatMap((a, i) => a === '--' + k && argv[i + 1] ? [argv[i + 1].replace(/\/+$/, '')] : []);
const VERSION = 31;
// журнал изменений помощника (запрос 45, решение 4): после самообновления окно показывает изменения версий новее показанной; верхняя запись — эта версия (проверяет helper/release.js)
let APKN = null; // новая сборка DMM Helper в Helpers и её изменения (apkCheck)
const CHANGES = [
  {v: 31, date: '2026-12-25', items: ['Сеть устройств — прямо в окне DMM Helper: раздел «Сеть устройств» создаёт сеть и задаёт или меняет её пароль; «Забыли пароль сети?» подтверждается здесь, в окне.', '«Остановить» в интерфейсе останавливает и ход Ассистента, который продолжал этот помощник: ответ остановленного хода не приходит, сам ход больше не начинается.', 'Запуск агента, начатый Ассистентом, закончился на помощнике — в диалоге появляется «Запуск … закончен».']},
  {v: 30, date: '2026-12-25', items: ['Интерфейс хранится на этом устройстве: кнопка «Открыть интерфейс» вверху окна открывает его по адресу 127.0.0.1, он работает и без интернета.', 'Копий интерфейса у помощника больше нет: помощник сам скачивает из Helpers код обработки и библиотеки и ведёт работу без открытой страницы — в своём браузере (картинки, PDF), а если браузер не открывается — без него.', 'Файлы сохранений копируются на все устройства сети, большие — частями; помощники файлы сами не удаляют.', 'На телефоне одна версия — «DMM Helper, версия N», и одна кнопка «Проверить обновление» обновляет всё; новую версию приложения телефон ставит после «Обновить».', 'Интерфейс в DMM Helper открывается в браузере телефона.', 'Новая версия DMM Helper: одна версия вместо версии помощника и сборки приложения.']},
  {v: 29, date: '2026-12-24', items: ['Обновления проверяются только по кнопке «Проверить обновление» вверху окна: помощник, движок DMM и приложение DMM Helper (сборки 8 и новее) — без проверок по времени.', 'Строка о работе без открытой страницы DMM — только когда помощник правда не сможет её продолжить, с причиной и тем, что нажать.', 'Работу агентов и начатый ход Ассистента помощник продолжает, когда страницу DMM закрыли, как бы её ни открыли: по ссылке, артефактом в Claude или файлом.', 'Снимки виджетов для «Виджета DMM» на экране телефона (DMM Helper сборки 8).', '«Виджет DMM» в списке виджетов телефона: ставится на рабочий стол, при установке выбираете, какой виджет из интерфейса DMM показать; нажатие открывает его в интерфейсе.', 'Новые сборки DMM Helper — только по кнопке «Проверить обновление» в окне помощника, без проверок по времени.']},
  {v: 28, date: '2026-12-24', items: ['Вверху окна помощника — версия помощника и сборка приложения DMM Helper.', 'Помощник проверяет свою новую версию раз в минуту, а не раз в 6 часов (файл скачивается, только если он изменился); новую сборку DMM Helper — тоже раз в минуту и пишет о ней в окне.', 'Кнопка «Проверить обновление»: проверяет сразу; новая версия есть — помощник обновляется сразу или пишет, какую работу ждёт; на телефоне заодно проверяется новая сборка DMM Helper.']},
  {v: 27, date: '2026-12-24', items: ['Работу сохранений без открытой вкладки помощник ведёт движком DMM из Helpers — отдельной программой, без браузера; на телефоне тоже.', 'Движку закрыты адреса этого устройства, частные и служебные адреса сетей (в том числе домашней), кроме адресов ваших нейросетей и MCP-серверов.', 'Браузер для агентов на телефоне снова ставится: репозиторий Termux сменил вид списка пакетов («в InRelease нет …Packages.xz»).', 'Кнопка «Поставить сейчас» в разделе «Браузер для агентов» — не ждать следующей попытки через 30 минут.', 'Вместо «Страница по таймеру сама не откроется» — понятная строка: таймеры при закрытой странице срабатывают, когда работа сохранения идёт на этом помощнике («Где идёт работа»); тогда строки нет.']},
  {v: 26, date: '2026-12-22', items: ['Разделы окна помощника сворачиваются (на телефоне свёрнуты, «Нейросети» открыты, пока вход не сделан).', 'Раздел «Разрешения»: что помощнику можно делать по просьбе агентов — переключатель «Можно / Нельзя» у каждой возможности; на телефоне с DMM Helper сборки 6 — камера, микрофон, местоположение, датчики, Bluetooth, Wi‑Fi, контакты, календарь, СМС, звонки и другие, с разрешением Android по кнопке.', 'Команды, свои инструменты и нейросети больше не получают ключ службы DMM Helper; окно помощника в DMM Helper открывается только в самом приложении.']},
  {v: 25, date: '2026-12-22', items: ['Окно помощника обновляется само после обновления или перезапуска помощника: кнопки входа в нейросети и остальные разделы больше не пропадают, закрывать и открывать DMM Helper не нужно.']},
  {v: 24, date: '2026-12-22', items: ['Браузер для агентов ставится сам сразу после запуска помощника, не дожидаясь агента (DMM Helper — около 272 МБ, в том числе по мобильному интернету; компьютер без своего браузера — Chrome for Testing); не поставился — снова через 30 минут.', 'Кнопка «Обновить Claude Code» и «Обновить Codex» — только когда вышла новая версия; иначе написано, что стоит последняя. Если помощник не может обновить сейчас, причина видна рядом с кнопкой.']},
  {v: 23, date: '2026-12-22', items: ['По адресу помощника открывается интерфейс DMM из Helpers: браузер сохраняет его и открывает без сети; сам помощник интерфейс не хранит и не отдаёт.', 'Страница по адресу помощника сразу предлагает войти в сеть устройств паролем.', 'В окне помощника — что изменилось после обновления и что нового в сборке DMM Helper.']},
  {v: 22, date: '2026-12-22', items: ['Браузер для агентов в DMM Helper: Chromium ставится сам в фоне, вход в аккаунты — в окне помощника, карточка «Браузер для агентов».']},
  {v: 21, date: '2026-12-22', items: ['Ассистент работает через помощника: нейросети помощника с инструментами DMM.']}];
const PORT = +opt('port', 47321);
const ORIGINS = all('origin');
const ANY = ORIGINS.includes('*'); // «--origin *» — любой сайт: интерфейс открывают где угодно (на ПК из файла, в claude.ai, в ChatGPT); вход — кодом из окна или паролем сети
const SITES = ANY ? 'любые' : ORIGINS.join(', ');
const DIR = path.resolve(opt('dir', path.join(os.homedir(), 'AgentsWorkspace')));
const CFG = path.join(os.homedir(), '.agents-helper.json');
const OPEN = !argv.includes('--no-open');
const WPORT = PORT + 1; // окно помощника: отдельный порт, в интернет не выходит
const SELF = ['http://127.0.0.1:' + WPORT, 'http://localhost:' + WPORT];
if (!ORIGINS.length) { console.error('Укажите сайт: node agents-helper.mjs --origin https://ваш-сайт (любой сайт — --origin *)'); process.exit(1); }

// ---------- обновление (запрос 9, уточнения 8–10; ответ 19.12.2026 «пусть обновляются»): последняя версия — в корне открытого репозитория onelinkservice/Helpers (уточнение 10: без выпусков).
// Процесс-обёртка запускает помощника отдельным процессом — свою версию или скачанную, если она новее; помощник, скачав новую, ждёт, пока нет работы,
// и выходит с кодом 75 — обёртка запускает новую. Те же параметры, порты, ключ сети и настройки: файл ~/.agents-helper.json общий.
const UPD_URL = process.env.DMM_UPDATE_URL || 'https://raw.githubusercontent.com/onelinkservice/Helpers/main/agents-helper.mjs'; // файл в корне репозитория (ответ 19.12.2026: «давай сразу в репозиторий… удаляй старые версии, публикуй новые»), не выпуск
const NOUPD = argv.includes('--no-update'), UPD_F = path.join(os.homedir(), '.agents-helper-update.mjs'), UPD_CODE = 75;
const verOf = t => { const m = /^const VERSION = (\d+);/m.exec(String(t || '')); return m ? +m[1] : 0; };
const updVer = async () => { try { return verOf(await fs.readFile(UPD_F, 'utf8')); } catch (e) { return 0; } };
// обёртка: запускает помощника (свою версию или скачанную новее); выход с кодом 75 — запустить снова; сигналы — помощнику
async function updWrap() {
  let ch = null;
  ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach(sg => process.on(sg, () => { if (ch) ch.kill(sg); else process.exit(0); }));
  for (;;) {
    const me = fileURLToPath(import.meta.url), f = await updVer() > VERSION ? UPD_F : me;
    if (f === UPD_F) console.log('Помощник DMM: запускаю обновлённую версию ' + await updVer());
    ch = spawn(process.execPath, [...process.execArgv, f, ...argv], {stdio: 'inherit', env: Object.assign({}, process.env, {DMM_WORKER: '1'})});
    const c = await new Promise(r => { ch.on('exit', (code, sig) => r(sig ? 0 : code)); ch.on('error', () => r(1)); });
    if (c !== UPD_CODE) process.exit(c || 0);
  }
}
// помощник под обёрткой: обёртки нет (её остановили) — выходит и он
function updParent() { setInterval(() => { try { process.kill(process.ppid, 0); } catch (e) { process.exit(0); } }, 5000).unref(); }
if (!NOUPD && process.env.DMM_WORKER !== '1') await updWrap();
if (process.env.DMM_WORKER === '1') updParent();
// ключ строк запросов разрешения от службы DMM Helper (запрос 9, решение 11): только этот процесс; дочерние процессы его не получают
const ASKK = /^[0-9a-f]{32,64}$/.test(process.env.DMM_ASK || '') ? process.env.DMM_ASK : ''; delete process.env.DMM_ASK;
// порт службы DMM Helper (DMM_AX) и секрет окна DMM Helper (DMM_WIN, сборка 6) — только этому процессу (запрос 49, решения 2 и 7): команды, свои инструменты, MCP-серверы и нейросети их не получают
const AXK = String(process.env.DMM_AX || ''); delete process.env.DMM_AX;
const WINS = /^[0-9a-f]{32,64}$/.test(process.env.DMM_WIN || '') ? process.env.DMM_WIN : ''; delete process.env.DMM_WIN;
let NFY = null; // уведомления DMM Helper: true — включены, false — выключены, null — неизвестно (не Android)
const askOut = l => { if (ASKK) process.stdout.write('@dmm-ask' + l.replace(/^(-end)?/, '$&:' + ASKK) + '\n'); };

// ---------- состояние: привязанные сайты (токены) и правила «разрешить всегда»
let cfg = {tokens: {}, rules: []};
try { cfg = Object.assign(cfg, JSON.parse(await fs.readFile(CFG, 'utf8'))); } catch (e) {}
const saveCfg = () => fs.writeFile(CFG, JSON.stringify(cfg, null, 1), {mode: 0o600}).catch(() => {});
if (!cfg.mcpKey) { cfg.mcpKey = crypto.randomBytes(16).toString('hex'); await saveCfg(); } // ключ адреса коннектора claude.ai
if (!cfg.relayKey) { cfg.relayKey = crypto.randomBytes(32).toString('hex'); await saveCfg(); } // ключ пересылки Cloudflare (запрос 30, решение 25)
// код подключения: один раз и 10 минут (помощник открыт в интернет — подбирать код некогда); новый — кнопкой в окне
let code = '', codeTill = 0, fails = 0, lockTill = 0;
const CODE_MS = 10 * 60000;
const newCode = () => { code = String(crypto.randomInt(100000, 1000000)); codeTill = Date.now() + CODE_MS; fails = 0; console.log('\nКод для подключения страницы: ' + code + ' (10 минут; новый — в окне помощника)\n'); };
const codeOn = () => !!code && Date.now() < codeTill;
const KEY = crypto.randomBytes(16).toString('hex'); // секрет окна разрешений: страница сайта его не знает
const BOOT = crypto.randomBytes(8).toString('hex'); // номер этого запуска (запрос 51, решение 1): не секрет, из KEY не выводится; окно сверяет его через /boot и после перезапуска загружает себя заново
await fs.mkdir(DIR, {recursive: true});

// ---------- разрешения
const pending = new Map();
let lastPoll = 0, opened = 0;
function openUrl(u) {
  const [c, a] = process.platform === 'darwin' ? ['open', [u]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', u]] : ['xdg-open', [u]]; // Windows: без cmd — «&» в адресе не режет его
  try { spawn(c, a, {stdio: 'ignore', detached: true}).on('error', () => {}).unref(); } catch (e) {}
}
function openWindow() {
  if (!OPEN || Date.now() - lastPoll < 4000 || Date.now() - opened < 15000) return;
  opened = Date.now(); openUrl(SELF[0] + '/');
}
function ask(origin, kind, title, detail, ruleKey) {
  if (ruleKey && cfg.rules.some(r => r.origin === origin && r.kind === kind && r.key === ruleKey)) return Promise.resolve('always');
  return new Promise(resolve => {
    const id = crypto.randomBytes(8).toString('hex');
    const t = setTimeout(() => { if (pending.delete(id)) { askOut('-end ' + id); resolve('deny'); } }, 5 * 60 * 1000);
    pending.set(id, {id, origin, kind, title, detail, ruleKey, at: Date.now(), done: a => { clearTimeout(t); if (pending.delete(id)) askOut('-end ' + id);
      if (a === 'always' && ruleKey) { cfg.rules.push({origin, kind, key: ruleKey}); saveCfg(); } resolve(a); }});
    console.log('\nЖдёт разрешения: ' + title + '\n  ' + detail.split('\n').join('\n  ') + '\n  Окно разрешений: ' + SELF[0] + '/');
    askOut(' ' + JSON.stringify({id, title, origin, always: !!ruleKey}));
    openWindow();
  });
}
// подтверждение действий в сессиях браузера и приложений — выбор в окне помощника: auto — выполнять сразу, session — спрашивать для новой сессии, action — для каждого действия
const MODES = ['auto', 'session', 'action'], mode = () => MODES.includes(cfg.mode) ? cfg.mode : 'session';
async function sesAsk(o, title, detail, start) {
  const m = mode(); if (m === 'auto' || (m === 'session' && !start)) return;
  if ((await ask(o, 'session', title, detail)) === 'deny') throw new Error('запрещено пользователем');
}
// фоновый обработчик окна: кнопки уведомления — ответ в /approve с ключом окна; нажатие на уведомление — открыть окно
const SW_JS = `self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick',e=>{const n=e.notification,d=n.data||{};n.close();
if(e.action==='once'||e.action==='deny')e.waitUntil(fetch('/approve',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:d.key,id:d.id,answer:e.action})}).catch(()=>{}));
else e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>{for(const c of l)if(new URL(c.url).pathname==='/')return c.focus();return self.clients.openWindow('/')}))});`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const PAGE = (d, lim) => `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Помощник DMM — разрешения</title>
<style>:root{color-scheme:light dark;--bg:#f6f5f2;--fg:#1d1d1b;--card:#fff;--line:#d9d6cf;--acc:#c2410c}@media(prefers-color-scheme:dark){:root{--bg:#1b1a18;--fg:#eceae4;--card:#262522;--line:#3a3833;--acc:#fb923c}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,sans-serif;padding:24px 16px}main{max-width:720px;margin:0 auto;overflow-wrap:anywhere}h1{font-size:20px;margin:0 0 4px}
.c{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;margin-top:12px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bg);padding:10px;border-radius:8px;font-size:13px}
button{font:inherit;padding:6px 14px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg);cursor:pointer;margin:6px 6px 0 0}a.btn{display:inline-block;font:inherit;padding:6px 14px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg);text-decoration:none;margin:6px 6px 0 0}button.y{background:var(--acc);border-color:var(--acc);color:#fff}.m{opacity:.7;font-size:13px}#c{font-size:26px;letter-spacing:4px}ul{margin:6px 0 0;padding-left:20px}code{white-space:nowrap}.f{display:grid;gap:6px;margin-top:8px}.f input{font:inherit;padding:6px 10px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--fg)}.t{display:flex;gap:8px;align-items:center;margin-top:6px}.t>span{flex:1;overflow-wrap:anywhere}details.c>summary{cursor:pointer;list-style:none}details.c>summary::-webkit-details-marker{display:none}details.c>summary::before{content:'▸ ';opacity:.6}details.c[open]>summary::before{content:'▾ '}details.c[open]>summary{margin-bottom:6px}.pr{border-top:1px solid var(--line);padding-top:8px;margin-top:8px}.pr .t input{width:auto}</style></head>
<body><main><h1>Помощник DMM — ${esc(d.name)}</h1><div class="m" id="ver">${DMMAPP ? 'DMM Helper, версия ' : 'Помощник: версия '}${VERSION} <a class="btn" id="opi" href="http://127.0.0.1:${PORT}/" target="_blank" rel="noopener">Открыть интерфейс</a> <button id="upn" onclick="this.disabled=true;document.getElementById('ups').textContent='Проверяю…';post('/updnow',{}).then(r=>{document.getElementById('ups').textContent=(r.st||r.error||'')+' Проверено в '+new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})+'.'}).catch(()=>{document.getElementById('ups').textContent='Помощник перезапускается — окно откроется заново.'}).finally(()=>{this.disabled=false})">Проверить обновление</button> <span id="ups"></span></div><div class="m">${esc(d.user)} · ${esc(d.osName)} · сайты: ${esc(SITES)} · рабочая папка: ${esc(DIR)}</div>
<div id="up"></div><div id="nh"></div><div id="l"></div>
<details class="c" data-s="ai"><summary><b>Нейросети</b></summary><div class="m">По подписке — программа, в которую вы вошли на этом устройстве; по ключу API — запросы шлёт сам помощник, каждый оплачивается у сервиса. Ключи хранятся только на этом устройстве.</div><div id="ai"></div>
<div class="f"><b>Другой сервис</b><input id="xn" placeholder="Название, например OpenRouter"><input id="xu" placeholder="Адрес API, например https://openrouter.ai/api/v1"><select id="xf"><option value="openai">Формат API как у OpenAI</option><option value="anthropic">Формат API как у Claude</option></select><input id="xk" type="password" autocomplete="off" placeholder="Ключ API"><button id="xa" class="y">Добавить</button><span class="m" id="xe"></span></div></details>
<details class="c" data-s="perm"><summary><b>Разрешения</b></summary><div class="m">Что помощник может делать по просьбе агентов, Ассистента и своих нейросетей. «Нельзя» — агент получит отказ. Меняется только здесь.</div><div id="pm"></div></details>
<details class="c" data-s="br" id="bc" style="display:none"><summary><b>Браузер для агентов</b></summary><div class="m" id="bm"></div><button id="bin" style="display:none" onclick="post('/brinstall',{}).then(r=>{if(r&&r.error)document.getElementById('bm').textContent=r.error;brs()})">Поставить сейчас</button><div id="bl"></div><div id="bv"></div></details>
<details class="c" data-s="code"><summary><b>Адрес и код подключения</b></summary><div id="a"></div><div>Код подключения: <b id="c"></b> <span class="m" id="t"></span></div><button id="n">Новый код</button></details>
<details class="c" data-s="net"><summary><b>Сеть устройств</b></summary><div class="m" id="nst"></div><div id="nf"></div><div class="m" id="nm"></div></details>
<details class="c" data-s="own"><summary><b>Свой постоянный адрес</b></summary><div class="m">Адрес Cloudflare меняется при каждом запуске. Постоянный адрес — пересылка Cloudflare (бесплатный Worker на workers.dev, код — кнопка «Код пересылки») или свой туннель или домен на порт ${PORT} этого устройства. Впишите его: страница и коннектор claude.ai будут ходить по нему, а по своему туннелю или домену — и устройства сети. Пусто — только Cloudflare.</div><div class="t"><span><input id="ow" placeholder="https://…" style="width:100%;box-sizing:border-box"></span><button id="os">Сохранить</button></div><div class="m" id="oe"></div><div id="rs"></div><button id="rc">Код пересылки</button><div id="rb" hidden><textarea id="rt" readonly rows="8" style="width:100%;box-sizing:border-box;font:12px monospace"></textarea><button id="ry">Скопировать</button> <span class="m" id="re"></span></div><div class="m" id="lw"></div></details>
<details class="c" data-s="md"><summary><b>Подтверждения</b></summary><div id="md"></div></details>
<details class="c" data-s="tools"><summary><b>Свои инструменты</b></summary><div id="tl"></div><div class="f"><input id="tn" placeholder="Название"><input id="td" placeholder="Описание — что делает"><input id="tf" placeholder="Папка, например /home/me/tools/report"><input id="tm" placeholder="Главный файл, например main.py"><button id="ta" class="y">Добавить</button> <span class="m" id="te"></span></div></details>
${lim.length ? '<details class="c" data-s="lim"><summary><b>Ограничения на этом устройстве</b></summary><ul>' + lim.map(x => '<li>' + esc(x).replace(/--[a-z-]+/g, '<code>$&</code>') + '</li>').join('') + '</ul></details>' : ''}</main>
<script>const K=${WINS ? "(()=>{try{const x=new XMLHttpRequest();x.open('GET','/k',false);x.setRequestHeader('x-dmm-win',window.DMMWin?DMMWin.secret():'');x.send();return JSON.parse(x.responseText).key||''}catch(e){return ''}})()" : JSON.stringify(KEY)},PH=${JSON.stringify(!!TERMUX)},AP=${JSON.stringify(!!DMMAPP)},RN=${JSON.stringify(BOOT)};setInterval(async()=>{try{const j=await (await fetch('/boot',{cache:'no-store'})).json();if(j.run&&j.run!==RN)location.reload()}catch(e){}},3000);/* помощник перезапустился — новый ключ (запрос 51) */const l=document.getElementById('l');
let ln='',LU='';function upd(j){const s=JSON.stringify([j.upd,j.apkNew]);if(s===LU)return;LU=s;const u=document.getElementById('up');u.textContent='';
const box=(t,L,btn)=>{const c=document.createElement('div');c.className='c';const b=document.createElement('b');b.textContent=t;c.append(b);
  L.forEach(x=>{const h=document.createElement('div');h.className='m';h.textContent='Версия '+x.v+(x.date?' · '+x.date:'');const ul=document.createElement('ul');(x.items||[]).forEach(i=>{const li=document.createElement('li');li.textContent=i;ul.append(li)});c.append(h,ul)});if(btn)c.append(btn);u.append(c)};
if(j.upd){const b=document.createElement('button');b.className='y';b.textContent='Понятно';b.onclick=async()=>{await fetch('/seen',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:K})});LU='';cd()};box((AP?'DMM Helper обновлён: версия ':'Помощник обновлён: версия ')+j.upd.to,j.upd.items,b)}
if(j.apkNew)box('Новая версия DMM Helper: телефон спросит «Обновить» — нажмите его',j.apkNew.items)}
async function cd(){try{const j=await (await fetch('/code?key='+K)).json();upd(j);document.getElementById('c').textContent=j.lock?'подождите минуту':j.code||'—';
if(j.nfy!==NF){NF=j.nfy;nh()}document.getElementById('t').textContent=j.code&&!j.lock?'ещё '+Math.ceil(j.left/60)+' мин':'';const n=j.net,s=JSON.stringify(n);if(s===ln)return;ln=s;const a=document.getElementById('a');a.textContent='';
if(n.url){const b=document.createElement('b'),c=document.createElement('b');b.textContent=n.use?n.own:n.url;c.textContent=n.mcp;a.append('Адрес для страницы: ',b,document.createElement('br'));if(n.use){const f=document.createElement('span');f.className='m';f.textContent='Адрес Cloudflare: '+n.url;a.append(f,document.createElement('br'))}a.append('Коннектор claude.ai: ',c,document.createElement('br'),n.chk==='ok'?'Проверка из интернета: адрес работает':n.chk?'Проверка из интернета: '+n.chk+' — страница и коннектор claude.ai сюда не дойдут':'Проверка из интернета: идёт…')}else a.append(n.msg);
const ow=document.getElementById('ow');if(!ow.dataset.set){ow.value=n.own||'';ow.dataset.set='1'}const rs=document.getElementById('rs');rs.textContent=n.own&&n.relay?(n.rel==='ok'?'Пересылка: адрес помощника передан':'Пересылка: '+(n.rel?n.rel.replace(/^пересылка /,''):'передаю адрес…')):'';if(n.own&&n.ochk){const d=document.createElement('div');d.className='m';d.textContent=n.ochk==='ok'?'Проверка постоянного адреса: работает':'Проверка постоянного адреса: '+n.ochk;rs.append(d)}
document.getElementById('lw').textContent=n.lan&&n.lan.length?'Домашняя сеть: устройства сети связываются и по '+n.lan.join(', '):''}catch(e){}}cd();setInterval(cd,2000);
document.getElementById('rc').onclick=async()=>{const b=document.getElementById('rb');b.hidden=!b.hidden;if(!b.hidden&&!document.getElementById('rt').value)document.getElementById('rt').value=await (await fetch('/relay.js?key='+K)).text()};
document.getElementById('ry').onclick=async()=>{const t=document.getElementById('rt'),e=document.getElementById('re');try{await navigator.clipboard.writeText(t.value);e.textContent='Скопировано'}catch(x){t.focus();t.select();e.textContent=document.execCommand('copy')?'Скопировано':'Выделено — скопируйте вручную'}};
document.getElementById('os').onclick=async()=>{const e=document.getElementById('oe');try{const r=await fetch('/own',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:K,url:document.getElementById('ow').value})}),j=await r.json();e.textContent=j.error||(j.own?'Сохранено: '+j.own:'Свой адрес убран')}catch(x){e.textContent='Не сохранено'}};
async function md(){let j={};try{j=await (await fetch('/mode?key='+K)).json()}catch(e){}const b=document.getElementById('md');b.textContent='';
[['auto','Выполнять сразу'],['session','Спрашивать для новой сессии'],['action','Спрашивать для каждого действия']].forEach(([v,t])=>{const l=document.createElement('label');l.className='t';const r=document.createElement('input');r.type='radio';r.name='md';r.checked=j.mode===v;
r.onchange=async()=>{await fetch('/mode',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:K,mode:v})});md()};const x=document.createElement('span');x.textContent=t;l.append(r,x);b.append(l)})}md();
document.getElementById('n').onclick=async()=>{await fetch('/newcode',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:K})});cd()};
async function go(id,a){await fetch('/approve',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:K,id,answer:a})});tick()}
async function tick(){let p=[];try{p=await (await fetch('/pending?key='+K)).json()}catch(e){}l.textContent='';
if(!p.length){const d=document.createElement('div');d.className='c m';d.textContent='Запросов на разрешение нет. Окно можно не закрывать.';l.append(d)}
p.forEach(x=>{const d=document.createElement('div');d.className='c';const h=document.createElement('b');h.textContent=x.title;const s=document.createElement('div');s.className='m';s.textContent='Сайт: '+x.origin;
const pr=document.createElement('pre');pr.textContent=x.detail;d.append(h,s,pr);[['once','Разрешить','y'],['always','Разрешить всегда',''],['deny','Запретить','']].forEach(([a,t,c])=>{if(a==='always'&&!x.always)return;const b=document.createElement('button');b.textContent=t;b.className=c;b.onclick=()=>go(x.id,a);d.append(b)});l.append(d)});
document.title=(p.length?'('+p.length+') ':'')+'Помощник DMM';ntf(p)}
/* уведомления браузера (запрос 9, решение 11): фоновый обработчик окна; на Android (Chrome) — без кнопок, их там можно нажать на заблокированном экране */
const NS='Notification' in window&&'serviceWorker' in navigator&&window.isSecureContext,AND=/Android/i.test(navigator.userAgent);let SW=null,NF=null;
if(NS)navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready).then(r=>{SW=r;nh()}).catch(()=>{});
function nh(){const h=document.getElementById('nh');h.textContent='';const c=document.createElement('div');c.className='c m';
if(NF===false){c.textContent='Уведомления выключены: запросы разрешения — только здесь. Включить: Настройки Android → Приложения → DMM Helper → Уведомления.';h.append(c);return}
if(NF!==null||!NS||!SW)return;if(Notification.permission==='denied'){c.textContent='Уведомления запрещены в браузере: разрешите их для этого адреса в настройках сайта (значок слева от адреса).';h.append(c)}
else if(Notification.permission==='default'){const b=document.createElement('button');b.textContent='Включить уведомления';b.onclick=async()=>{await Notification.requestPermission();nh()};c.append('Запросы разрешения могут приходить уведомлением, пока это окно открыто. ',b);h.append(c)}}
async function ntf(p){if(!SW||NF!==null||Notification.permission!=='granted')return;let ex=[];try{ex=await SW.getNotifications()}catch(e){}const ids=new Set(p.map(x=>x.id)),has=new Set(ex.map(n=>n.tag));
ex.forEach(n=>{if(!ids.has(n.tag))n.close()});p.forEach(x=>{if(!has.has(x.id))SW.showNotification(x.title,{body:'Сайт: '+x.origin,tag:x.id,requireInteraction:true,data:{id:x.id,key:K},actions:AND?[]:[{action:'once',title:'Разрешить'},{action:'deny',title:'Запретить'}]}).catch(()=>{})})}
async function tls(){let t=[];try{t=await (await fetch('/tools?key='+K)).json()}catch(e){}const b=document.getElementById('tl');b.textContent='';
t.forEach(x=>{const d=document.createElement('div');d.className='t';const s=document.createElement('span');s.textContent=x.name+' — '+x.dir+' · '+x.main;const r=document.createElement('button');r.textContent='Удалить';
r.onclick=()=>{r.textContent='Удалить?';const y=document.createElement('button');y.textContent='Да';y.onclick=async()=>{await fetch('/tool/del',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:K,id:x.id})});tls()};const n=document.createElement('button');n.textContent='Нет';n.onclick=tls;d.replaceChildren(s,y,n)};d.append(s,r);b.append(d)})}
document.getElementById('ta').onclick=async()=>{const v=i=>document.getElementById(i).value;const e=document.getElementById('te');
const r=await fetch('/tool/add',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:K,name:v('tn'),description:v('td'),dir:v('tf'),main:v('tm')})});const j=await r.json();
e.textContent=r.ok?'':j.error;if(r.ok){['tn','td','tf','tm'].forEach(i=>{document.getElementById(i).value=''});tls()}};
/* нейросети: подписка — есть ли программа; ключ — поле, «Сохранить», «Проверить» (модели сервиса), модель, «Убрать» с «Да/Нет» */
const post=(p,b)=>fetch(p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.assign({key:K},b))}).then(r=>r.json());
/* сеть устройств прямо в окне (запрос 57, решение 4): создать сеть, сменить пароль сети — без кода подключения */
let NWS='';async function netw(){let j;try{j=await (await fetch('/winnet?key='+K)).json()}catch(e){return}const s=JSON.stringify(j);if(s===NWS)return;NWS=s;
  const st=document.getElementById('nst'),f=document.getElementById('nf');if(!st)return;f.textContent='';
  const inp=ph=>{const i=document.createElement('input');i.type='password';i.placeholder=ph;i.autocomplete='new-password';return i};
  const form=(lbl,op)=>{const a=inp('Пароль сети (от 8 знаков)'),b=inp('Ещё раз'),g=document.createElement('button');g.textContent=lbl;
    g.onclick=async()=>{const m=document.getElementById('nm');if(a.value.length<8){m.textContent='Пароль сети — от 8 знаков.';return}if(a.value!==b.value){m.textContent='Пароли не совпадают.';return}
      g.disabled=true;m.textContent='…';const r=await post('/winnet',{op,password:a.value}).catch(()=>({error:'нет связи с помощником'}));m.textContent=r.error||(op==='set'?'Сеть создана. Пароль сети теперь вводят на странице DMM для входа и при «Сохранить» и «Загрузить».':'Пароль сети сменён: это устройство теперь в новой сети. Другие устройства добавьте в неё на их странице.');g.disabled=false;NS='';netw()};
    f.append(a,b,g)};
  if(!j.on){st.textContent='Сети устройств ещё нет. Задайте пароль сети: придумайте сами, от 8 знаков. Это не код подключения из 6 цифр.';form('Создать сеть','set')}
  else{st.textContent='Устройство в сети устройств'+(j.n?' (ещё устройств: '+j.n+')':'')+'. Пароль сети вводят на странице DMM: вход с другого устройства, «Сохранить» и «Загрузить».';
    const c=document.createElement('button');c.textContent='Сменить пароль сети';c.onclick=()=>{c.remove();form('Сменить','renew')};f.append(c)}}
netw();setInterval(netw,3000);
const SUBN={claude:['claude','Claude Code'],chatgpt:['codex','Codex'],gemini:['gemini','Gemini CLI']};let OPENED='',AIT=null;const AERR={};/* отказ помощника на «Обновить» — виден рядом с кнопкой */
async function ais(){let j={sub:{},conns:[]};try{j=await (await fetch('/ais?key='+K)).json()}catch(e){}const b=document.getElementById('ai');b.textContent='';aiOpen(!Object.values(j.logged||{}).some(Boolean)&&!(j.conns||[]).some(c=>c.has)||Object.values(j.login||{}).some(x=>x&&x.st==='wait'));
const row=(kind,title,c)=>{const w=document.createElement('div');w.style.marginTop='10px';const d=document.createElement('div');d.className='t';d.style.flexWrap='wrap';const h=document.createElement('b');h.textContent=title;w.append(h);
  if(SUBN[kind]){const s=document.createElement('span');s.className='m';const sb=j.sub||{};const pg=SUBN[kind][0],lg=(j.login||{})[pg],lo=(j.logged||{})[pg];s.textContent=' · по подписке: '+(lo&&!(lg&&lg.st==='error')?'подключено':sb[pg]?SUBN[kind][1]+' есть':sb.termux?'через Termux':'нет');w.append(s);
    /* вход по подписке (решение 7): одна кнопка; страница входа открывается сама; запасной путь — ссылка с кодом */
    if((j.can||{})[pg]){const v=document.createElement('div');v.className='t';v.style.flexWrap='wrap';const bt=document.createElement('button');bt.className=lo?'':'y';bt.textContent=lo?'Войти заново':'Войти по подписке';
      bt.onclick=async()=>{bt.disabled=true;await post('/ais/login',{prog:pg});ais()};v.append(bt);
      const cv=(j.ver||{})[pg],lv=(j.latest||{})[pg];/* кнопка — только если есть новая версия (запрос 33, решение 11) */
      const inst=lg&&lg.st==='install';
      if((j.upd||{})[pg]&&!inst){const up=document.createElement('button');up.textContent='Обновить '+SUBN[kind][1]+' до '+lv+(j.app?' (около 160 МБ)':'');up.onclick=async()=>{up.disabled=true;AERR[pg]='';let r=null;try{r=await post('/ais/update',{prog:pg})}catch(e){r={error:'нет связи с помощником'}}if(r&&r.error)AERR[pg]=r.error;ais()};v.append(up)}
      else if(cv&&!inst&&!(lg&&lg.st==='done')){const m=document.createElement('span');m.className='m';m.textContent='версия '+cv+(lv?' — последняя':'');v.append(m)}
      if(AERR[pg]){const m=document.createElement('span');m.className='m';m.textContent=AERR[pg];v.append(m)}
      if(lg){const m=document.createElement('span');m.className='m';m.textContent=lg.msg+((j.ver||{})[pg]&&lg.st==='done'?' · версия '+j.ver[pg]:'');v.append(m);
        if(lg.st==='wait'&&lg.url){const a=document.createElement('a');a.href=lg.url;a.target='_blank';a.rel='noopener';a.textContent='Открыть страницу входа';v.append(a);if(j.app&&OPENED!==lg.url){OPENED=lg.url;location.href=lg.url}}
        if(lg.st==='wait'&&!lg.url&&lg.alt){const a=document.createElement('a');a.href=lg.alt;a.target='_blank';a.rel='noopener';a.textContent='Открыть страницу входа (с кодом)';v.append(a);
          if(pg==='claude'){const ci=document.createElement('input');ci.placeholder='Код со страницы';const cs=document.createElement('button');cs.textContent='Отправить';cs.onclick=async()=>{await post('/ais/code',{prog:pg,code:ci.value});ci.value=''};v.append(ci,cs)}}
        if(lg.st==='wait'&&lg.code){const c=document.createElement('b');c.textContent='Код: '+lg.code;v.append(c)}
        if(pg==='codex'&&lg.st!=='done'){const dv=document.createElement('button');dv.textContent='Войти по коду';dv.onclick=async()=>{await post('/ais/login',{prog:pg,device:true});ais()};v.append(dv)}}
      w.append(v)}
    else if(j.app&&pg!=='gemini'&&j.apk<5){const m=document.createElement('div');m.className='m';m.textContent='Вход по подписке — с новой версией DMM Helper (сборка 5), она придёт сама.';w.append(m)}
    else if(j.app&&pg==='gemini'){const m=document.createElement('div');m.className='m';m.textContent='Gemini по подписке на телефоне не работает — подключите его по ключу API.';w.append(m)}}
  const st=document.createElement('span');st.className='m';
  if(c&&c.has){const s=document.createElement('span');s.textContent='Ключ сохранён';d.append(s);
    const sel=document.createElement('select');(c.models.length?c.models:[c.model||'']).forEach(m=>{const o=document.createElement('option');o.value=m;o.textContent=m||'модель — после «Проверить»';o.selected=m===c.model;sel.append(o)});
    sel.onchange=async()=>{await post('/ais/set',{kind:c.kind,name:c.name,url:c.url,fmt:c.fmt,model:sel.value});st.textContent='Модель по умолчанию: '+sel.value};
    const ch=document.createElement('button');ch.textContent='Проверить';ch.onclick=async()=>{st.textContent='Проверяю…';const r=await post('/ais/check',{name:c.name});st.textContent=r.error?'Ошибка: '+r.error:'Работает, моделей: '+r.models.length;if(!r.error)ais()};
    const del=document.createElement('button');del.textContent='Убрать';del.onclick=()=>{const y=document.createElement('button');y.textContent='Да';y.onclick=async()=>{await post('/ais/del',{name:c.name});ais()};const n=document.createElement('button');n.textContent='Нет';n.onclick=ais;del.replaceWith('Убрать ключ «'+c.name+'»? ',y,n)};
    d.append(sel,ch,del,st)}
  else if(kind!=='other'){const k=document.createElement('input');k.type='password';k.autocomplete='off';k.placeholder='Ключ API';const sv=document.createElement('button');sv.textContent='Сохранить';
    sv.onclick=async()=>{const r=await post('/ais/set',{kind,apikey:k.value});if(r.error){st.textContent=r.error;return}k.value='';ais()};d.append(k,sv,st)}
  w.append(d);b.append(w)};
[['claude','Claude'],['chatgpt','ChatGPT'],['gemini','Gemini']].forEach(([k,t])=>row(k,t,(j.conns||[]).find(c=>c.kind===k)));
(j.conns||[]).filter(c=>c.kind==='other').forEach(c=>row('other',c.name+' ('+c.url+')',c))}
document.getElementById('xa').onclick=async()=>{const v=i=>document.getElementById(i).value;const r=await post('/ais/set',{kind:'other',add:true,name:v('xn'),url:v('xu'),fmt:v('xf'),apikey:v('xk')});
document.getElementById('xe').textContent=r.error||'';if(!r.error){['xn','xu','xk'].forEach(i=>{document.getElementById(i).value=''});ais()}};
ais();setInterval(async()=>{const J=await (await fetch('/ais?key='+K)).json();const st=JSON.stringify([Object.values(J.login||{}).map(x=>[x.st,x.msg,x.url,x.alt,x.code]),J.upd,J.latest]);if(st!==AIT){if(AIT!==null)ais();AIT=st}},1500);
/* браузер для агентов (запрос 44): ход установки, сессии; картинка страницы — нажатия и ввод самого пользователя (вход в аккаунт); пока вводит — агент ждёт */
let BS='',BT=null;const bpost=b=>post('/brin',Object.assign({s:BS},b)).then(r=>{if(r&&r.error)document.getElementById('be').textContent=r.error;setTimeout(bshot,300)});
async function brs(){let j;try{j=await (await fetch('/brs?key='+K)).json()}catch(e){return}const c=document.getElementById('bc'),m=document.getElementById('bm'),l=document.getElementById('bl'),ch=j.chr||{},L=j.sessions||[];
if(!j.on&&!L.length){c.style.display='none';return}c.style.display='';
const bi=document.getElementById('bin');bi.style.display=j.on&&!j.old&&ch.st!=='install'&&ch.st!=='ready'?'':'none';
m.textContent=ch.st==='install'?'Ставится сам: '+ch.msg+(ch.m?' ('+ch.mb+' из '+ch.all+' МБ)':''):j.old?'Браузер для агентов нужен DMM Helper сборки 5 или новее: обновите DMM Helper.':ch.st==='error'?'Не поставился: '+ch.err+(j.fails<j.max?'. Попробую снова через 30 минут — или нажмите «Поставить сейчас».':'. Поставлю, когда агенту понадобится браузер, — или нажмите «Поставить сейчас».'):ch.st==='ready'?'Chromium '+ch.ver+' готов. Чтобы самому войти в аккаунт, выберите сессию агента: нажимайте по картинке страницы и печатайте. Пока вы вводите, агент в этой сессии ждёт; «Готово» — отдать агенту.':j.on?(j.fails>=j.max?'Поставлю, когда агенту понадобится браузер: около 272 МБ, в том числе по мобильному интернету.':'Ставится сам вскоре после запуска помощника: около 272 МБ, в том числе по мобильному интернету.'):'';
l.textContent='';L.forEach(x=>{const b=document.createElement('button');b.textContent=x.name+' — '+(x.title||x.url||'пустая страница')+(x.manual?' (вы вводите)':'');if(x.k===BS)b.className='y';b.onclick=()=>{BS=BS===x.k?'':x.k;brs();bshow()};l.append(b)});
if(BS&&!L.some(x=>x.k===BS)){BS='';bshow()}}
function bshow(){const v=document.getElementById('bv');if(!BS){v.textContent='';clearInterval(BT);BT=null;return}
if(!document.getElementById('bi')){const im=document.createElement('img');im.id='bi';im.style.cssText='width:100%;margin-top:8px;border:1px solid var(--line);border-radius:8px;touch-action:manipulation';
im.onclick=e=>{const r=im.getBoundingClientRect(),w=+im.dataset.w||r.width,h=+im.dataset.h||r.height;bpost({a:'tap',x:Math.round((e.clientX-r.left)/r.width*w),y:Math.round((e.clientY-r.top)/r.height*h)})};
const f=document.createElement('div');f.className='f';const t=document.createElement('input');t.id='bt';t.type='password';t.placeholder='Текст — в поле страницы, где курсор (скрыт)';t.autocomplete='new-password';
const go=(l,o)=>{const b=document.createElement('button');b.textContent=l;b.onclick=o;return b},row=document.createElement('div');
row.append(go('Напечатать',()=>{bpost({a:'text',t:t.value});t.value=''}),go('Показать текст',()=>{t.type=t.type==='password'?'text':'password'}),go('Enter',()=>bpost({a:'key',k:'Enter'})),go('Стереть',()=>bpost({a:'key',k:'Backspace'})),go('Tab',()=>bpost({a:'key',k:'Tab'})),go('Назад',()=>bpost({a:'back'})),go('Вверх',()=>bpost({a:'scroll',dy:-400})),go('Вниз',()=>bpost({a:'scroll',dy:400})),go('Готово',()=>bpost({a:'done'})));
const u=document.createElement('input');u.placeholder='Адрес страницы, например https://…';const e=document.createElement('div');e.id='be';e.className='m';
f.append(t,row,u,go('Открыть адрес',()=>{bpost({a:'go',url:u.value})}),e);v.append(im,f)}
if(!BT)BT=setInterval(bshot,1000);bshot()}
async function bshot(){if(document.hidden||!BS)return;let j;try{j=await (await fetch('/brshot?key='+K+'&s='+encodeURIComponent(BS))).json()}catch(e){return}const im=document.getElementById('bi');if(!j.jpg||!im)return;im.src='data:image/jpeg;base64,'+j.jpg;im.dataset.w=j.w;im.dataset.h=j.h}
brs();setInterval(brs,3000);
tls();tick();setInterval(tick,1000);
/* разделы — спойлеры (запрос 49, решение 1): на телефоне свёрнуты, на компьютере раскрыты; что раскрыл или свернул пользователь — помнит это окно; «Нейросети» раскрыты, пока ни одна не подключена или вход ждёт */
const SK=n=>'dmm-sec-'+n;let AIW=false;document.querySelectorAll('details[data-s]').forEach(d=>{let v=null;try{v=localStorage.getItem(SK(d.dataset.s))}catch(e){}d.open=v===null?!PH:v==='1';d.addEventListener('toggle',()=>{if(d.dataset.auto){delete d.dataset.auto;return}try{localStorage.setItem(SK(d.dataset.s),d.open?'1':'0')}catch(e){}})});
function aiOpen(need){const d=document.querySelector('details[data-s=ai]');if(need&&!d.open){d.dataset.auto='1';d.open=true}}
if(!K){document.querySelector('main').insertAdjacentHTML('afterbegin','<div class="c"><b>Откройте окно в приложении DMM Helper</b><div class="m">Это окно помощника открывается только в самом приложении DMM Helper.</div></div>')}
/* «Разрешения» (запрос 49, решения 2–3): переключатель «Можно / Нельзя», состояние разрешения Android и кнопка — окно Android или его настройки */
let PMS='';async function pm(){let j=null;try{j=await (await fetch('/perm?key='+K)).json()}catch(e){}if(!j||!j.items)return;const s=JSON.stringify(j);if(s===PMS)return;PMS=s;const b=document.getElementById('pm');b.textContent='';
j.items.forEach(x=>{const r=document.createElement('div');r.className='pr';const t=document.createElement('div');t.className='t';const sp=document.createElement('span');const h=document.createElement('b');h.textContent=x.title;sp.append(h);
  const l=document.createElement('label');const c=document.createElement('input');c.type='checkbox';c.checked=!!x.on;c.onchange=async()=>{c.disabled=true;await fetch('/perm',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:K,id:x.id,on:c.checked})}).catch(()=>{});PMS='';await pm();const y=j.items.find(z=>z.id===x.id);if(c.checked&&y&&y.android&&y.android.st==='no'&&y.android.go)location.href=y.android.go};
  const ls=document.createElement('span');ls.textContent=x.on?'Можно':'Нельзя';l.append(c,' ',ls);t.append(sp,l);r.append(t);const w=document.createElement('div');w.className='m';w.textContent=x.what;r.append(w);
  const A=x.android;if(A){const m=document.createElement('div');m.className='m';m.textContent=A.st==='ok'?'Android разрешил'+(A.note?' · '+A.note:''):A.st==='no'?'Android не разрешил'+(A.note?' · '+A.note:''):A.note||'';r.append(m);
    if(A.st==='no'&&A.go){const g=document.createElement('button');g.className=x.on?'y':'';g.textContent=A.set?'Открыть настройки':'Разрешить в Android';g.onclick=()=>{location.href=A.go};r.append(g)}
    if(A.more){const g=document.createElement('button');g.textContent=A.more.t;g.onclick=()=>{location.href=A.more.go};r.append(g)}}
  b.append(r)})}
pm();setInterval(()=>{const d=document.querySelector('details[data-s=perm]');if(d&&d.open)pm()},2000);document.querySelector('details[data-s=perm]').addEventListener('toggle',e=>{if(e.target.open){PMS='';pm()}})</script></body></html>`;

// ---------- утилиты
const within = p => { const r = path.resolve(DIR, String(p || '.')); if (r !== DIR && !r.startsWith(DIR + path.sep)) throw new Error('путь вне рабочей папки'); return r; };
const which = c => new Promise(ok => execFile(process.platform === 'win32' ? 'where' : 'which', [c], e => ok(!e)));
// адрес этого компьютера, частной или служебной сети (IPv4 и IPv6; IPv4 внутри IPv6 — ::ffff:, ::/96, NAT64 64:ff9b::/96 — проверяется как IPv4). Объявлены функциями:
// ими пользуется и процесс движка (engineChild), который запускается раньше остального кода помощника
function privIp(ip) { ip = String(ip || '').replace(/^\[|\]$/g, '').split('%')[0]; const t = net.isIP(ip); if (!t) return true;
  const B = privIp.B || (privIp.B = (() => { const b = new net.BlockList();
    [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]].forEach(([a, n]) => b.addSubnet(a, n, 'ipv4'));
    [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]].forEach(([a, n]) => b.addSubnet(a, n, 'ipv6')); return b; })());
  if (t === 4) return B.check(ip, 'ipv4');
  const w = v6words(ip); if (w && (w.slice(0, 6).every(x => !x) || (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every(x => !x)))) { if (B.check([w[6] >> 8, w[6] & 255, w[7] >> 8, w[7] & 255].join('.'), 'ipv4')) return true; }
  return B.check(ip, 'ipv6'); }
function v6words(ip) { try { const fix = a => { const l = a[a.length - 1]; if (l && l.includes('.')) { const q = l.split('.').map(Number); a.splice(a.length - 1, 1, ((q[0] << 8) | q[1]).toString(16), ((q[2] << 8) | q[3]).toString(16)); } return a; };
    const [h, t] = ip.split('::'), H = fix(h ? h.split(':') : []), T = fix(t ? t.split(':') : []), z = ip.includes('::') ? 8 - H.length - T.length : 0;
    const w = [...H, ...Array(Math.max(0, z)).fill('0'), ...T].map(x => parseInt(x || '0', 16)); return w.length === 8 && w.every(x => x >= 0 && x <= 0xffff) ? w : null; } catch (e) { return null; } }
// адрес одного из сетевых интерфейсов этого устройства (и публичный, и глобальный IPv6) — для движка
function ownIp(ip) { ip = String(ip || '').replace(/^\[|\]$/g, '').split('%')[0]; const t = net.isIP(ip); if (!t) return false; const b = new net.BlockList();
  try { Object.values(os.networkInterfaces()).flat().forEach(a => { if (a && a.address) try { b.addAddress(a.address.split('%')[0], a.family === 'IPv6' || a.family === 6 ? 'ipv6' : 'ipv4'); } catch (e) {} }); } catch (e) {}
  return b.check(ip, t === 6 ? 'ipv6' : 'ipv4'); }
async function publicUrl(u) {
  const x = new URL(u); if (!/^https?:$/.test(x.protocol)) throw new Error('нужен адрес http(s)');
  const h = x.hostname.replace(/^\[|\]$/g, ''); if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return false;
  const ips = net.isIP(h) ? [h] : (await dns.lookup(h, {all: true})).map(a => a.address);
  return !ips.some(privIp);
}
const text = html => String(html)
  .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d|tr|section|article)>/gi, '\n')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
async function get(u, o = {}) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), o.timeout || 30000);
  try { return await fetch(u, {method: o.method || 'GET', headers: Object.assign({'user-agent': 'Mozilla/5.0 (agents-helper)'}, o.headers || {}), body: o.body, signal: ac.signal, redirect: 'follow'}); }
  finally { clearTimeout(t); }
}

// ---------- устройство: имя, пользователь, ОС, характеристики; нагрузка — пока страница спрашивает
const WIN = process.platform === 'win32', MAC = process.platform === 'darwin';
const sh = (c, a, t = 8000) => new Promise(ok => { try { execFile(c, a, {timeout: t, windowsHide: true, maxBuffer: 4e6}, (e, out) => ok(e ? '' : String(out))); } catch (e) { ok(''); } });
const PS = s => sh('powershell', ['-NoProfile', '-NonInteractive', '-Command', s], 15000);
const lines = s => s.split('\n').map(x => x.trim()).filter(Boolean);
async function device() {
  let user = ''; try { user = os.userInfo().username; } catch (e) {}
  let osName = os.type() + ' ' + os.release(), name = os.hostname();
  if (process.platform === 'android') { const [v, m] = [(await sh('getprop', ['ro.build.version.release'])).trim(), (await sh('getprop', ['ro.product.model'])).trim()]; osName = 'Android' + (v ? ' ' + v : ''); if (m) name = m; }
  else if (MAC) { const v = (await sh('sw_vers', ['-productVersion'])).trim(); if (v) osName = 'macOS ' + v; }
  else if (WIN) osName = (os.version ? os.version() : 'Windows') + ' (' + os.release() + ')';
  else { try { const m = (await fs.readFile('/etc/os-release', 'utf8')).match(/^PRETTY_NAME="?([^"\n]+)/m); if (m) osName = m[1]; } catch (e) {} }
  let gpu = WIN ? lines(await PS('(Get-CimInstance Win32_VideoController).Name'))
    : MAC ? [...(await sh('system_profiler', ['SPDisplaysDataType'], 20000)).matchAll(/Chipset Model:\s*(.+)/g)].map(m => m[1].trim())
    : lines(await sh('lspci', [])).filter(l => /VGA|3D controller|Display controller/.test(l)).map(l => l.replace(/^\S+\s+[^:]+:\s*/, '').replace(/\s*\(rev [^)]*\)$/, ''));
  if (!gpu.length) gpu = lines(await sh('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader']));
  const c = os.cpus();
  return {name, user, osName, arch: process.arch, cpu: (c[0] && c[0].model || '').trim(), cores: c.length, ram: os.totalmem(), gpu: [...new Set(gpu)]};
}
const rdf = f => fs.readFile(f, 'utf8').catch(() => null);
// Android: счётчики сети с начала работы устройства — от приложения (TrafficStats) строками «net <приём> <передача>» во входе процесса (/proc/net приложениям закрыт)
const ANET = {}, ANETP = new Promise(ok => { if ((process.platform !== 'android' && !ASKK) || process.stdin.isTTY) return ok(); if (process.platform !== 'android') ok(); let b = '';
  process.stdin.setEncoding('utf8'); process.stdin.on('data', x => { b += x; let i; while ((i = b.indexOf('\n')) >= 0) { const f = b.slice(0, i).split(' '); b = b.slice(i + 1); if (f[0] === 'net') { ANET.rx = +f[1]; ANET.tx = +f[2]; ok(); }
    else if (f[0] === 'nfy' && ASKK) NFY = f[1] !== 'off';
    else if (f[0] === 'ask' && ASKK && ['once', 'always', 'deny'].includes(f[2])) { const x = pending.get(f[1]); if (x) x.done(f[2]); } } }).on('end', ok).on('error', ok);
  setTimeout(ok, 3000).unref(); });
// счётчики с начала работы устройства: байты сети; загрузка GPU, %
async function counters() {
  const r = {net: null, gpu: null};
  if (WIN) {
    let j = {}; try { j = JSON.parse(await PS("$g=(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -EA SilentlyContinue|?{$_.Name -like '*engtype_3D'}|Measure-Object UtilizationPercentage -Sum).Sum;" +
      "$n=@(Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface);" +
      "@{gpu=$g;rx=($n|Measure-Object BytesReceivedPersec -Sum).Sum;tx=($n|Measure-Object BytesSentPersec -Sum).Sum}|ConvertTo-Json -Compress") || '{}'); } catch (e) {}
    if (j.gpu != null) r.gpu = Math.min(100, Math.round(j.gpu));
    if (j.rx != null) r.net = {rx: +j.rx, tx: +j.tx};
  } else if (MAC) {
    const g = (await sh('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'])).match(/"Device Utilization %"=(\d+)/); if (g) r.gpu = +g[1];
    const seen = new Set(); let rx = 0, tx = 0;
    for (const l of lines(await sh('netstat', ['-ibn']))) { const f = l.split(/\s+/); if (!/^<Link#/.test(f[2] || '') || /^lo/.test(f[0]) || seen.has(f[0])) continue; seen.add(f[0]); rx += +f[f.length - 5] || 0; tx += +f[f.length - 2] || 0; }
    if (seen.size) r.net = {rx, tx};
  } else {
    try { let rx = 0, tx = 0, n = 0; for (const l of lines(await fs.readFile('/proc/net/dev', 'utf8')).slice(2)) { const [nm, v] = l.split(':'); if (!v || nm.trim() === 'lo') continue; const f = v.trim().split(/\s+/); rx += +f[0]; tx += +f[8]; n++; } if (n) r.net = {rx, tx}; } catch (e) {}
    if (!r.net && ANET.rx >= 0) r.net = {rx: ANET.rx, tx: ANET.tx};
    try { const v = []; for (const d of await fs.readdir('/sys/class/drm')) if (/^card\d+$/.test(d)) { try { v.push(+(await fs.readFile('/sys/class/drm/' + d + '/device/gpu_busy_percent', 'utf8'))); } catch (e) {} } if (v.length) r.gpu = Math.max(...v); } catch (e) {}
    // Adreno (kgsl): «NN %» или «занято всего»; Mali и /sys/kernel/gpu — %
    if (r.gpu == null) { const kb = String(await rdf('/sys/class/kgsl/kgsl-3d0/gpubusy')).trim().split(/\s+/).map(Number);
      let v = parseInt(await rdf('/sys/class/kgsl/kgsl-3d0/gpu_busy_percentage'));
      if (isNaN(v) && kb.length === 2 && !kb.some(isNaN)) v = kb[1] > 0 ? 100 * kb[0] / kb[1] : 0;
      for (const f of ['/sys/kernel/gpu/gpu_busy', '/sys/class/misc/mali0/device/utilization', '/sys/class/misc/mali0/device/gpu_utilization']) if (isNaN(v)) v = parseInt(await rdf(f));
      if (!isNaN(v)) r.gpu = Math.max(0, Math.min(100, Math.round(v))); }
  }
  if (r.gpu == null) { const v = lines(await sh('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'])).map(Number).filter(x => !isNaN(x)); if (v.length) r.gpu = Math.max(...v); }
  return r;
}
// ядра: время простоя и всё время, мс — по os.cpus() (/proc/stat); где он закрыт (Android) — по cpuidle ядер: простой там виден после выхода из него, u — число выходов
async function cores() {
  const c = os.cpus();
  if (c.some(x => x.times.idle + x.times.user > 0)) return c.map((x, n) => { const t = x.times; return {n, i: t.idle, t: t.user + t.nice + t.sys + t.idle + t.irq}; });
  const r = [], C = '/sys/devices/system/cpu/', now = Date.now();
  for (const d of await fs.readdir(C).catch(() => [])) {
    if (!/^cpu\d+$/.test(d) || String(await rdf(C + d + '/online')).trim() === '0') continue;
    let i = 0, u = 0, ok = false;
    for (const s of await fs.readdir(C + d + '/cpuidle').catch(() => [])) if (/^state\d+$/.test(s)) {
      const t = await rdf(C + d + '/cpuidle/' + s + '/time'), k = await rdf(C + d + '/cpuidle/' + s + '/usage');
      if (t != null && k != null) { i += t / 1000; u += +k; ok = true; }
    }
    if (ok) r.push({n: d, i, u, t: now});
  }
  return r;
}
let LD = {}, prevS = null, want = 0, busyS = null; const LC = {};
// загрузка CPU за промежуток, %: среднее по ядрам; ядро, не выходившее из простоя за промежуток (cpuidle), — с прежней загрузкой
const cpuLoad = (a, b) => { const v = a.map(x => { const y = b.find(z => z.n === x.n); if (!y || x.t <= y.t) return null; if (x.u != null && x.u === y.u) return LC[x.n] ?? null;
  return LC[x.n] = Math.max(0, Math.min(1, 1 - (x.i - y.i) / (x.t - y.t))); }).filter(x => x != null); return v.length ? Math.round(100 * v.reduce((s, x) => s + x, 0) / v.length) : null; };
const diskUse = () => fs.statfs(DIR).then(s => ({total: s.blocks * s.bsize, free: s.bavail * s.bsize}), () => null);
async function sample() {
  const c = await cores(), k = await counters(), disk = await diskUse(), now = Date.now(), p = prevS; prevS = {c, k, now};
  if (!p) return;
  const dt = (now - p.now) / 1000, rate = (a, b) => a != null && b != null && a >= b && dt > 0 ? Math.round((a - b) / dt) : null, g = (o, x) => o ? o[x] : null;
  LD = {at: now, cpu: cpuLoad(c, p.c), ram: Math.round(100 * (1 - os.freemem() / os.totalmem())), gpu: k.gpu, disk: disk || {},
    net: {rx: rate(g(k.net, 'rx'), g(p.k.net, 'rx')), tx: rate(g(k.net, 'tx'), g(p.k.net, 'tx'))}};
}
const tick = () => busyS || (busyS = sample().finally(() => { busyS = null; }));
setInterval(() => { if (Date.now() - want < 20000) tick(); }, 2000).unref();
const toolList = async () => { const t = {}; for (const c of ['python3', 'python', 'pip', 'uv', 'node', 'npm', 'npx', 'git', 'bash', 'pwsh']) t[c] = await which(c); return t; };
// ограничения на этом устройстве — в окне помощника и в консоли при запуске
async function limits() {
  await ANETP; const L = [], t = await toolList(), k = await counters(), c = await cores();
  const miss = [!(t.python3 || t.python) && 'Python', !t.git && 'Git'].filter(Boolean);
  if (miss.length) L.push('Не установлены: ' + miss.join(', ') + ' — скрипты скиллов, которым они нужны, не запустятся.');
  if (process.platform !== 'android' && !WIN && !MAC && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) L.push('Нет графического окружения: окно разрешений само не откроется.');
  const no = [!c.length && 'загрузка CPU', k.gpu == null && 'загрузка GPU', !k.net && 'скорость сети', !await diskUse() && 'заполненность диска'].filter(Boolean);
  if (no.length) L.push('Не измеряется: ' + no.join(', ') + '.');
  return L;
}
const DEVP = device(), LIMP = limits();
// ограничения сейчас (запрос 54): строка про работу без страницы — только при настоящей причине, по которой этот помощник не продолжит работу агентов,
// когда страницу DMM закрыли: нет движка DMM (и браузера для страницы-сервера) или движок отключён после сбоев. Всё в порядке — строки нет
const limNow = async () => { const L = (await LIMP).slice();
  if (ENG && ENG_OFF === ENG.sha256 && !(await srvCan())) L.push('Работа агентов, когда страница DMM закрыта, здесь не продолжится: движок DMM на этом устройстве трижды подряд не запустился, и помощник его отключил. Нажмите «Проверить обновление» вверху окна: придёт исправленный движок — помощник снова будет продолжать работу.');
  else if (!(await srvCan())) L.push('Работа агентов, когда страница DMM закрыта, здесь пока не продолжится: движок DMM ещё не скачался. Нужен интернет; нажмите «Проверить обновление» вверху окна.');
  return L; };

// ---------- доступ из интернета: Cloudflare Tunnel (cloudflared) — Windows, macOS, Linux, Android (Termux); без аккаунта, белого IP и лимита трафика.
// cloudflared помощник ставит сам. Адрес https://….trycloudflare.com меняется при каждом запуске туннеля.
const CFD_URL = process.env.CFD_URL || 'https://github.com/cloudflare/cloudflared/releases/latest/download/';
const NET = {st: 'wait', msg: 'Включаю доступ из интернета…', url: '', host: '', reg: false, chk: '', err: '', rel: '', ochk: ''};
const setNet = (st, msg) => { if (NET.st === st && NET.msg === msg) return; Object.assign(NET, {st, msg});
  if (st !== 'ok') { NET.url = ''; NET.host = ''; NET.reg = false; NET.chk = ''; } else { setTimeout(() => { relayTell().catch(() => {}); }, 3000).unref(); setTimeout(() => { wdgLink().catch(() => {}); }, 4000).unref(); } console.log(st === 'ok' ? '\nАдрес для страницы: ' + NET.url + '\nКоннектор claude.ai: ' + NET.url + '/connector/' + cfg.mcpKey + '\n' : 'Интернет: ' + msg); };
const TERMUX = process.platform === 'android' || /com\.termux/.test(process.env.PREFIX || '');
const CFD_OWN = path.join(os.homedir(), '.agents-helper', WIN ? 'cloudflared.exe' : 'cloudflared');
const CFD = [process.env.CLOUDFLARED, 'cloudflared', CFD_OWN].filter(Boolean).concat(WIN ? [path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'cloudflared', 'cloudflared.exe')] : []);
async function cfdBin() { for (const c of CFD) if ((await sh(c, ['--version'])).trim()) return c; return null; }
// нет cloudflared — поставить: в Termux — из его пакетов, иначе — файл Cloudflare с GitHub в ~/.agents-helper (без прав администратора)
async function cfdGet() {
  if (TERMUX) { setNet('get', 'Устанавливаю cloudflared…'); await sh('pkg', ['install', '-y', 'cloudflared'], 600000); return cfdBin(); }
  const A = {x64: 'amd64', arm64: 'arm64', arm: 'arm', ia32: '386'}[process.arch]; if (!A) throw new Error('нет cloudflared для ' + process.platform + ' ' + process.arch);
  setNet('get', 'Скачиваю cloudflared (Cloudflare Tunnel)…');
  const r = await get(CFD_URL + 'cloudflared-' + (WIN ? 'windows-' + A + '.exe' : MAC ? 'darwin-' + A + '.tgz' : 'linux-' + A), {timeout: 600000});
  if (!r.ok) throw new Error('cloudflared не скачался: ' + r.status);
  await fs.mkdir(path.dirname(CFD_OWN), {recursive: true}); const buf = Buffer.from(await r.arrayBuffer());
  if (MAC) { const t = CFD_OWN + '.tgz'; await fs.writeFile(t, buf); await sh('tar', ['-xzf', t, '-C', path.dirname(CFD_OWN)]); await fs.rm(t, {force: true}); } else await fs.writeFile(CFD_OWN, buf);
  await fs.chmod(CFD_OWN, 0o755); return cfdBin();
}
const tail = s => lines(s).slice(-2).join(' ').slice(0, 300);
let cfdP = null, getting = false;
async function tunnel() {
  if (cfdP || getting) return;
  let bin = await cfdBin();
  if (!bin) { getting = true; try { bin = await cfdGet(); } catch (e) { setNet('err', String(e.message || e) + ' — повторю'); } getting = false; if (!bin) return NET.st === 'err' || setNet('err', 'cloudflared не установился — повторю'); }
  setNet('start', 'Включаю доступ из интернета…');
  let out = ''; const p = cfdP = spawn(bin, ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:' + PORT], {windowsHide: true});
  const on = d => { out = (out + d).slice(-8000); const m = out.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/);
    if (m && cfdP === p && NET.url !== m[0]) { NET.url = m[0]; NET.host = m[0].slice(8); NET.st = ''; setNet('ok', ''); }
    if (cfdP === p && /Registered tunnel connection/.test(String(d))) NET.reg = true; // Cloudflare принял подключение: адрес работает (до этого он только выдан)
    const er = String(d).split('\n').filter(x => / ERR /.test(x)).pop(); if (er && cfdP === p) NET.err = er.replace(/^\S+\s+ERR\s+/, '').slice(0, 200); };
  p.stdout.on('data', on); p.stderr.on('data', on);
  p.on('error', e => { out += e.message; }); p.on('close', () => { if (cfdP === p) { cfdP = null; setNet('err', 'туннель остановился (' + tail(out) + ') — запускаю снова'); } });
}
// проверка из интернета (запрос 9): помощник раз в минуту открывает свой «Адрес для страницы» через интернет (/hello) — в окне видно, доходят ли до него страница и коннектор claude.ai
async function netCheck() { const u = NET.url; if (!u) return;
  let t = ''; try { const r = await fetch(u + '/hello', {signal: AbortSignal.timeout(15000)}); const j = await r.json().catch(() => ({})); t = r.ok && j.app === 'agents-helper' ? 'ok' : 'ответ ' + r.status; }
  catch (e) { t = 'нет ответа' + (NET.err ? ' (cloudflared: ' + NET.err + ')' : NET.reg ? '' : ' (Cloudflare ещё не принял подключение)'); }
  if (NET.url === u) NET.chk = t; }
setInterval(() => { netCheck().catch(() => {}); }, 60000).unref(); setTimeout(() => { netCheck().catch(() => {}); }, 20000).unref();
// пересылка Cloudflare (запрос 30, решение 25): постоянный адрес на workers.dev в аккаунте пользователя; помощник сообщает ей свой текущий адрес Cloudflare.
// Код пересылки — RELAY_JS (тот же текст, что helper/cloudflare-worker.js): окно помощника показывает его для копирования. Узнанная пересылка помнится (cfg.relay).
const RELAY_JS = String.raw`// Пересылка DMM (запрос 30, решение 25) — тот же текст, что RELAY_JS в agents-helper.mjs (сверяет tests/helper-relay.test.js): постоянный адрес помощника на workers.dev в своём бесплатном аккаунте Cloudflare.
// Помощник сам сообщает сюда свой текущий адрес Cloudflare (он меняется при каждом запуске), пересылка отправляет на него все запросы.
// Нужна привязка хранилища KV с именем переменной DMM. Первый помощник, приславший адрес, становится хозяином пересылки (его ключ запоминается).
let T = '', TA = 0;
const J = (s, o) => new Response(JSON.stringify(Object.assign({dmm: 'relay'}, o)), {status: s, headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'}});
export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (!env.DMM) return J(500, {error: 'пересылке DMM не подключено хранилище: в настройках Worker добавьте привязку KV с именем переменной DMM'});
    if (u.pathname === '/__dmm/target') { // помощник сообщает свой текущий адрес
      if (req.method !== 'POST') return J(405, {error: 'нужен POST'});
      const b = await req.json().catch(() => ({})), k = String(b.key || ''), t = String(b.url || '').replace(/\/+$/, '');
      if (!/^[0-9a-f]{64}$/.test(k)) return J(400, {error: 'нет ключа пересылки'});
      if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(t)) return J(400, {error: 'нужен адрес https://….trycloudflare.com'});
      const was = await env.DMM.get('key');
      if (was && was !== k) return J(403, {error: 'пересылка уже занята другим помощником'});
      if (!was) await env.DMM.put('key', k);
      if (await env.DMM.get('url') !== t) await env.DMM.put('url', t);
      T = t; TA = Date.now(); return J(200, {ok: true, v: 1});
    }
    if (!T || Date.now() - TA > 60000) { T = await env.DMM.get('url') || ''; TA = Date.now(); } // адрес — в памяти до минуты: меньше чтений хранилища
    if (!T) return J(503, {error: 'помощник ещё не сообщил пересылке свой адрес'});
    const q = new Request(T + u.pathname + u.search, req);
    q.headers.set('user-agent', 'DMM-Relay/1'); // своя подпись: Cloudflare на адресах trycloudflare отвечает 403 на подпись claude.ai (Claude-User) как на нейросетевого бота
    try { return await fetch(q); } // ответ помощника — как есть (и ошибка Cloudflare 530, если его адрес не отвечает)
    catch (e) { T = ''; return J(502, {error: 'помощник не отвечает: ' + String(e && e.message || e)}); }
  }
};
`;
const isRelay = () => !!cfg.own && cfg.relay === cfg.own; // в поле «Свой постоянный адрес» — пересылка
const ownUse = () => !!cfg.own && (!isRelay() || NET.rel === 'ok'); // постоянный адрес отдаётся странице и коннектору (пересылка — только когда приняла адрес)
async function relayTell() { const o = cfg.own, u = NET.url; if (!o || !u) { NET.rel = ''; NET.ochk = ''; return; }
  let st = '';
  try { const r = await fetch(o + '/__dmm/target', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({key: cfg.relayKey, url: u}), signal: AbortSignal.timeout(15000)});
    const j = await r.json().catch(() => ({}));
    if (j && j.dmm === 'relay') { if (cfg.relay !== o) { cfg.relay = o; await saveCfg(); } st = r.ok && j.ok ? 'ok' : String(j.error || 'ответ ' + r.status); }
    else st = cfg.relay === o ? 'пересылка не ответила (ответ ' + r.status + ')' : ''; }
  catch (e) { st = cfg.relay === o ? 'пересылка не ответила (' + String(e && e.message || e).slice(0, 120) + ')' : ''; }
  if (cfg.own !== o || NET.url !== u) return; NET.rel = st;
  let c = ''; try { const r = await fetch(o + '/hello', {signal: AbortSignal.timeout(15000)}); const j = await r.json().catch(() => ({})); c = r.ok && j.app === 'agents-helper' ? 'ok' : 'ответ ' + r.status; } catch (e) { c = 'нет ответа'; }
  if (cfg.own === o) NET.ochk = c; }
setInterval(() => { relayTell().catch(() => {}); }, 600000).unref();
process.on('exit', () => { if (cfdP) cfdP.kill(); });
['SIGINT', 'SIGTERM', 'SIGHUP'].forEach(s => process.on(s, () => process.exit(0)));
// запрос пришёл через интернет-адрес помощника (туннель передаёт его имя в Host)
const ownHost = () => { try { return cfg.own ? new URL(cfg.own).hostname.toLowerCase() : ''; } catch (e) { return ''; } };
// какой из адресов помощника пришёл в запросе: временный Cloudflare или свой постоянный (запрос 30, решение 11)
const netVia = req => { const hs = [req.headers.host, req.headers['x-forwarded-host']].map(h => String(h || '').split(':')[0].toLowerCase()), o = ownHost();
  return NET.host && hs.includes(NET.host) ? NET.url : o && hs.includes(o) ? cfg.own : ''; };
const viaNet = req => !!netVia(req);
// запрос с этого же устройства на 127.0.0.1 (запрос 55, решение 1): страница, сохранённая браузером с адреса своего помощника на этом устройстве; не через туннель и не через пересылку
const LOCO = /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/; // адрес такой страницы — одинаков на всех устройствах, пускает только токен
const viaLoc = req => { const a = String((req.socket && req.socket.remoteAddress) || ''); return /^(127\.0\.0\.1|localhost):\d+$/.test(String(req.headers.host || '')) && !req.headers['x-forwarded-host'] && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'] && !req.headers['cf-ray'] && /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(a); };

// ---------- локальные MCP-серверы (stdio, JSON-RPC построчно)
const mcps = new Map();
function mcpStart(id, command, args, env, cwd) {
  return new Promise((ok, bad) => {
    const p = spawn(command, args || [], {cwd, env: Object.assign({}, process.env, env || {}), shell: process.platform === 'win32'});
    const m = {p, n: 0, wait: new Map(), buf: '', err: ''};
    p.stdout.on('data', d => { m.buf += d; let i; while ((i = m.buf.indexOf('\n')) >= 0) { const line = m.buf.slice(0, i).trim(); m.buf = m.buf.slice(i + 1); if (!line) continue;
      let j; try { j = JSON.parse(line); } catch (e) { continue; } const w = j.id != null && m.wait.get(j.id); if (w) { m.wait.delete(j.id); j.error ? w.bad(new Error(j.error.message || 'ошибка MCP')) : w.ok(j.result); } } });
    p.stderr.on('data', d => { m.err = (m.err + d).slice(-4000); });
    p.on('error', e => { mcps.delete(id); bad(e); });
    p.on('exit', c => { mcps.delete(id); m.wait.forEach(w => w.bad(new Error('MCP-сервер завершился (' + c + '): ' + m.err.slice(-300)))); m.wait.clear(); });
    m.call = (method, params, timeout = 120000) => new Promise((a, b) => { const k = ++m.n; const t = setTimeout(() => { m.wait.delete(k); b(new Error('MCP-сервер не ответил')); }, timeout);
      m.wait.set(k, {ok: r => { clearTimeout(t); a(r); }, bad: e => { clearTimeout(t); b(e); }}); p.stdin.write(JSON.stringify({jsonrpc: '2.0', id: k, method, params: params || {}}) + '\n'); });
    m.note = (method, params) => p.stdin.write(JSON.stringify({jsonrpc: '2.0', method, params: params || {}}) + '\n');
    mcps.set(id, m);
    m.call('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'agents-helper', version: String(VERSION)}}, 60000)
      .then(() => { m.note('notifications/initialized'); return m.call('tools/list'); }).then(r => ok(r && r.tools || [])).catch(e => { try { p.kill(); } catch (x) {} bad(e); });
  });
}

// ---------- поиск
async function search(q, n = 8) {
  if (process.env.BRAVE_API_KEY) {
    const r = await get('https://api.search.brave.com/res/v1/web/search?count=' + Math.min(20, n) + '&q=' + encodeURIComponent(q), {headers: {'x-subscription-token': process.env.BRAVE_API_KEY, accept: 'application/json'}});
    if (!r.ok) throw new Error('Brave: ' + r.status); return ((await r.json()).web || {}).results?.slice(0, n).map(x => ({title: x.title, url: x.url, snippet: text(x.description || '')})) || [];
  }
  const r = await get('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q)); if (!r.ok) throw new Error('DuckDuckGo: ' + r.status);
  const h = await r.text(), out = [], re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g; let m;
  while ((m = re.exec(h)) && out.length < n) { let u = m[1].replace(/&amp;/g, '&'); const g = u.match(/[?&]uddg=([^&]+)/); if (g) u = decodeURIComponent(g[1]); if (u.startsWith('//')) u = 'https:' + u;
    out.push({title: text(m[2]), url: u, snippet: text(m[3])}); }
  return out;
}

// ---------- свои инструменты: папка со скриптом на любом языке (рабочая папка + главный файл main); добавляются в окне помощника.
// Страница видит название и описание, запуск каждый раз разрешает пользователь. Список — в ~/.agents-helper.json
const myList = () => (cfg.mytools || []).map(t => ({id: t.id, name: t.name, description: t.description || ''}));
// как запускать главный файл: по расширению; нет в списке — как программу
const RUN = {'.py': WIN ? ['python'] : ['python3'], '.js': [process.execPath], '.mjs': [process.execPath], '.cjs': [process.execPath], '.ts': ['npx', 'tsx'], '.sh': ['bash'], '.ps1': ['powershell', '-NoProfile', '-File'],
  '.bat': ['cmd', '/c'], '.cmd': ['cmd', '/c'], '.rb': ['ruby'], '.php': ['php'], '.pl': ['perl'], '.lua': ['lua'], '.r': ['Rscript'], '.go': ['go', 'run'], '.jar': ['java', '-jar'], '.java': ['java'], '.swift': ['swift'], '.kts': ['kotlin']};
const argList = t => (String(t || '').match(/"[^"]*"|'[^']*'|\S+/g) || []).map(x => x.replace(/^["']|["']$/g, ''));
async function myAdd(b) {
  const name = String(b.name || '').trim(), dir = path.resolve(String(b.dir || '').trim() || '.'), main = String(b.main || '').trim();
  if (!name) throw new Error('Введите название'); if (!main) throw new Error('Укажите главный файл');
  if (!String(b.dir || '').trim()) throw new Error('Укажите папку');
  const st = await fs.stat(dir).catch(() => null); if (!st || !st.isDirectory()) throw new Error('Папки нет: ' + dir);
  const f = path.resolve(dir, main); if (f !== dir && !f.startsWith(dir + path.sep)) throw new Error('Главный файл должен быть в папке');
  if (!(await fs.stat(f).catch(() => null))) throw new Error('Файла нет: ' + f);
  if ((cfg.mytools || []).some(t => t.name === name)) throw new Error('Такое название уже есть');
  const id = crypto.randomBytes(4).toString('hex'); (cfg.mytools = cfg.mytools || []).push({id, name, description: String(b.description || '').trim(), dir, main}); await saveCfg(); return {id};
}
async function myDel(id) { cfg.mytools = (cfg.mytools || []).filter(t => t.id !== id); await saveCfg(); }
const myRun = (t, a, input) => new Promise(ok => {
  const f = path.resolve(t.dir, t.main), ext = path.extname(f).toLowerCase(), r = RUN[ext] || [f], cmd = r[0], args = r.slice(1).concat(RUN[ext] ? [f] : [], a);
  const p = spawn(cmd, args, {cwd: t.dir, windowsHide: true}); let out = '', err = '', done = false; const cap = (x, d) => (x + d).slice(-200000);
  const tm = setTimeout(() => { if (!done) { done = true; try { p.kill(); } catch (e) {} ok({code: null, stdout: out, stderr: err + '\n[остановлено по времени]', timedOut: true}); } }, 600000);
  p.stdout.on('data', d => { out = cap(out, d); }); p.stderr.on('data', d => { err = cap(err, d); });
  p.on('error', e => { if (!done) { done = true; clearTimeout(tm); ok({code: -1, stdout: out, stderr: (e.code === 'ENOENT' ? 'нет программы «' + cmd + '» для запуска этого файла' : String(e.message))}); } });
  p.on('close', c => { if (!done) { done = true; clearTimeout(tm); ok({code: c, stdout: out, stderr: err}); } });
  if (input != null) p.stdin.end(String(input)); else p.stdin.end();
});

// ---------- HTTP
const send = (res, code, body, type = 'application/json; charset=utf-8') => { res.writeHead(code, {'content-type': type, 'cache-control': 'no-store'}); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
const body = req => new Promise((ok, bad) => { let n = 0; const ch = []; req.on('data', c => { n += c.length; if (n > 30e6) { bad(new Error('слишком большой запрос')); req.destroy(); } else ch.push(c); });
  req.on('end', () => { try { ok(ch.length ? JSON.parse(Buffer.concat(ch).toString('utf8')) : {}); } catch (e) { bad(new Error('нужен JSON')); } }); req.on('error', bad); });
const H = {};
H['/info'] = async () => Object.assign({app: 'agents-helper', version: VERSION, os: process.platform, dir: DIR, tools: await toolList(), mytools: myList(), mcp: [...mcps.keys()], ai: await aiList(), engine: ENG ? {v: ENG.v, schema: ENG.schema, off: !engOk()} : null, srv: await srvCan(), jobs: true, net: {id: cfg.net.id, on: netOn()}, perm: Object.fromEntries(PERM_BASE.map(x => [x.id, permOn(x.id)])), hw: hwOn() ? (await permItems()).filter(x => PERM_HW.includes(x) && permOn(x.id)).map(x => x.id) : undefined},
  await DEVP, {url: NET.url, limits: await limNow()});
H['/load'] = async () => { want = Date.now(); if (!LD.at) { await tick(); await new Promise(r => setTimeout(r, 700)); await tick(); } return LD; };
H['/fetch'] = async (b, o) => {
  if (!(await publicUrl(b.url)) && (await ask(o, 'net', 'Обратиться к адресу в локальной сети', String(b.url), 'net:' + new URL(b.url).host)) === 'deny') throw new Error('запрещено пользователем');
  const r = await get(b.url, {method: b.method, headers: b.headers, body: b.body == null ? undefined : typeof b.body === 'string' ? b.body : JSON.stringify(b.body), timeout: Math.min(120000, b.timeout || 30000)});
  const ct = r.headers.get('content-type') || '', raw = await r.text(), mx = Math.max(500, Math.min(2e6, +b.max || 20000));
  const tm = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return {status: r.status, url: r.url, contentType: ct, title: tm ? text(tm[1]) : '', text: (b.raw || !/html/i.test(ct) ? raw : text(raw)).slice(0, mx),
    headers: b.raw ? Object.fromEntries([...r.headers].filter(([k]) => /^(mcp-session-id|content-type)$/i.test(k))) : undefined};
};
H['/search'] = async b => ({results: await search(String(b.query || ''), +b.n || 8)});
// Android: команда в Termux без его окна — DMM Helper отдаёт её Termux (RUN_COMMAND, Tx.java): bash -c в фоне, папка — Termux (по умолчанию его домашняя),
// результат — код, stdout, stderr (Termux отдаёт до 100 КБ вместе)
async function txRun(b, o) {
  if (!TERMUX || !AXK) throw new Error('команды в Termux — только у помощника в DMM Helper на Android');
  const cmd = String(b.cmd || '').trim(); if (!cmd) throw new Error('пустая команда');
  const cwd = b.cwd ? String(b.cwd) : '', prog = cmd.split(/\s+/)[0];
  const a = await ask(o, 'run', 'Запустить команду в Termux', 'Папка Termux: ' + (cwd || '~') + '\nКоманда: ' + cmd, 'termux|' + prog);
  if (a === 'deny') throw new Error('запуск запрещён пользователем');
  return txExec(cmd, cwd, b.stdin, Math.min(1800, +b.timeout || 300));
}
// команда в Termux через DMM Helper (RUN_COMMAND): {code, stdout, stderr, timedOut}
async function txExec(cmd, cwd, stdin, sec) {
  const e = v => v == null || v === '' ? '-' : Buffer.from(String(v)).toString('base64'), d = v => v === '-' ? '' : Buffer.from(v, 'base64').toString('utf8');
  const L = await axOpen();
  try {
    const [c, out, err, te, msg] = (await L.cmd(['tx', e(cmd), e(cwd), e(stdin), sec].join(' '))).split(' ');
    if (c === '-') return {code: null, stdout: '', stderr: '[остановлено по времени: ответа Termux нет, команда в Termux может ещё идти]', timedOut: true};
    let stderr = d(err);
    if (te !== '-1') { const m = d(msg); stderr += (stderr ? '\n' : '') + 'Termux: ' + m + (/allow-external-apps/.test(m) ? '\nВ Termux: echo "allow-external-apps = true" >> ~/.termux/termux.properties' : ''); }
    return {code: te !== '-1' ? -1 : +c, stdout: d(out), stderr};
  } finally { L.end(); }
}
H['/run'] = async (b, o) => {
  permNeed('cmd');
  if (b.termux) return txRun(b, o);
  const cwd = within(b.cwd || '.'), cmd = String(b.cmd || '').trim(); if (!cmd) throw new Error('пустая команда');
  const prog = cmd.split(/\s+/)[0];
  const a = await ask(o, 'run', 'Запустить команду на этом компьютере', 'Папка: ' + cwd + '\nКоманда: ' + cmd, path.relative(DIR, cwd) + '|' + prog);
  if (a === 'deny') throw new Error('запуск запрещён пользователем');
  await fs.mkdir(cwd, {recursive: true});
  return shExec(cmd, cwd, b.stdin, Math.min(1800, +b.timeout || 300), b.env);
};
// команда в оболочке этого устройства: {code, stdout, stderr, timedOut}
function shExec(cmd, cwd, stdin, sec, env, hold) {
  return new Promise(ok => {
    const p = spawn(cmd, {cwd, shell: true, detached: !!hold && process.platform !== 'win32', env: Object.assign({}, process.env, env || {})}); // с hold — своя группа: остановка снимает и программу, а не только оболочку
    if (hold) hold(p);
    let out = '', err = '', done = false; const cap = (s, d) => (s + d).slice(-200000);
    const t = setTimeout(() => { if (!done) { try { if (hold && process.platform !== 'win32') process.kill(-p.pid, 'SIGTERM'); else p.kill(); } catch (e) {} ok({code: null, stdout: out, stderr: err + '\n[остановлено по времени]', timedOut: true}); done = true; } }, sec * 1000);
    p.stdout.on('data', d => { out = cap(out, d); }); p.stderr.on('data', d => { err = cap(err, d); });
    if (stdin != null) p.stdin.end(String(stdin)); else p.stdin.end();
    p.on('error', e => { if (!done) { done = true; clearTimeout(t); ok({code: -1, stdout: out, stderr: String(e.message)}); } });
    p.on('close', c => { if (!done) { done = true; clearTimeout(t); ok({code: c, stdout: out, stderr: err}); } });
  });
}
// ---------- нейросети по подписке на этом устройстве (запрос 33, уточнение 18.12.2026; запрос 30, решение 17): Claude Code, Codex, Gemini CLI,
// в которые пользователь вошёл на этом устройстве; помощник запускает программу в терминале без окна, запрос — во вход программы, ответ — странице.
// Ключ API не нужен. Android (DMM Helper): программа — в Termux, запуск — командами Termux (запрос 9, решение 6)
const AIS = {claude: {t: 'Claude Code', c: m => 'claude -p --output-format text' + (m ? ' --model ' + m : '')},
  codex: {t: 'Codex', c: m => 'codex exec --skip-git-repo-check' + (m ? ' -m ' + m : '') + ' -'},
  gemini: {t: 'Gemini CLI', c: m => 'gemini' + (m ? ' -m ' + m : '') + ' -p "Выполни задачу из ввода."'}};
const aiList = async () => { const keys = AKEYS.conns.filter(c => c.key).map(c => ({name: c.name, kind: c.kind, url: c.url})) /* адрес сервиса — без ключа (решение 9) */, login = Object.keys(cfg.aiLogin || {});
  if (DMMAPP) { const r = {keys, login, start: true}; for (const k of Object.keys(AIS)) r[k] = await aiOwn(k); r.termux = true; return r; } // Termux — как раньше, для программ, которых нет в DMM Helper
  if (TERMUX && AXK) return {termux: true, keys, start: true}; const r = {keys, login, start: true}; /* start — умеет /ai/start (решение 9) */ for (const k of Object.keys(AIS)) r[k] = await which(k); return r; };
// ---------- нейросети по ключу API (запрос 33, решение 6): ключи — только здесь, в отдельном файле; окну — «ключ сохранён», странице, сети и журналу — никогда
const KEYF = path.join(os.homedir(), '.agents-helper-keys.json');
const AKEYS = {conns: []};
try { const j = JSON.parse(await fs.readFile(KEYF, 'utf8')); if (Array.isArray(j.conns)) AKEYS.conns = j.conns; } catch (e) {}
const saveKeys = () => fs.writeFile(KEYF, JSON.stringify(AKEYS, null, 1), {mode: 0o600}).then(() => fs.chmod(KEYF, 0o600)).catch(() => {});
const KDEF = {claude: {name: 'Claude', url: 'https://api.anthropic.com', fmt: 'anthropic'}, chatgpt: {name: 'ChatGPT', url: 'https://api.openai.com/v1', fmt: 'openai'},
  gemini: {name: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', fmt: 'openai'}};
const kHide = (t, c) => { let s = String(t || ''); if (c && c.key) s = s.split(c.key).join('…'); return s.replace(/\b(sk|AIza|gsk|xai)[-_A-Za-z0-9]{8,}/g, '…').replace(/\*{3,}[A-Za-z0-9]{2,}/g, '…'); };
const kHead = c => c.fmt === 'anthropic' ? {'x-api-key': c.key, 'anthropic-version': '2023-06-01'} : {authorization: 'Bearer ' + c.key};
async function kFetch(c, p, body, sec) {
  const r = await fetch(c.url.replace(/\/+$/, '') + p, {method: body ? 'POST' : 'GET', headers: Object.assign({'content-type': 'application/json'}, kHead(c)), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout((sec || 60) * 1000)});
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
  if (!r.ok) throw new Error(c.name + ': ' + r.status + ' ' + kHide(((j && (j.error && (j.error.message || j.error))) || t).toString().slice(0, 300), c));
  return j || {};
}
// список моделей сервиса — «Проверить»; модель по умолчанию — первая, если не выбрана
async function kModels(c) { const j = await kFetch(c, c.fmt === 'anthropic' ? '/v1/models' : '/models', null, 30); return (j.data || j.models || []).map(m => String(m.id || m.name || '')).filter(Boolean).slice(0, 200); }
async function kChat(c, model, prompt, sec) {
  if (c.fmt === 'anthropic') { const j = await kFetch(c, '/v1/messages', {model, max_tokens: 8192, messages: [{role: 'user', content: prompt}]}, sec); return (j.content || []).filter(x => x.type === 'text').map(x => x.text).join(''); }
  const j = await kFetch(c, '/chat/completions', {model, messages: [{role: 'user', content: prompt}]}, sec); const m = ((j.choices || [])[0] || {}).message || {};
  return typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map(x => x.text || '').join('') : '';
}
const kFind = n => AKEYS.conns.find(c => c.name === String(n || ''));
// ---------- вход по подписке (запрос 33, решение 7): помощник сам ставит Claude Code, Codex (и Gemini CLI на компьютерах) и запускает их официальный вход
const AIDIR = path.join(os.homedir(), '.agents-helper', 'ai'), APKV = +process.env.DMM_APK || 0, DMMAPP = TERMUX && !!AXK;
const AIBIN = path.join(AIDIR, DMMAPP ? 'bin' : 'node_modules/.bin');
process.env.PATH = AIBIN + path.delimiter + (process.env.PATH || ''); // свои программы — раньше системных
const LDP = '/data/data/dmm.helper/l', NPMR = 'https://registry.npmjs.org/'; // загрузчик musl: путь не длиннее /lib/ld-musl-aarch64.so.1 (25 знаков)
const AIPKG = {claude: '@anthropic-ai/claude-code', codex: '@openai/codex', gemini: '@google/gemini-cli'};
const LOGIN = {}; // prog → {st: install|wait|done|error, msg, url, alt, code}; ссылки и коды — только окну
const aiCan = k => DMMAPP ? APKV >= 5 && k !== 'gemini' : !TERMUX; // телефон: Claude Code и Codex со сборки 5; Termux — нет
const aiOwn = async k => exists(path.join(AIBIN, process.platform === 'win32' ? k + '.cmd' : k));
// ключи Alpine Linux для aarch64 (alpine-keys/APKBUILD, sha512 сверены)
const ALPK = {'alpine-devel@lists.alpinelinux.org-58199dcc.rsa.pub': `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3v8/ye/V/t5xf4JiXLXa
hWFRozsnmn3hobON20GdmkrzKzO/eUqPOKTpg2GtvBhK30fu5oY5uN2ORiv2Y2ht
eLiZ9HVz3XP8Fm9frha60B7KNu66FO5P2o3i+E+DWTPqqPcCG6t4Znk2BypILcit
wiPKTsgbBQR2qo/cO01eLLdt6oOzAaF94NH0656kvRewdo6HG4urbO46tCAizvCR
CA7KGFMyad8WdKkTjxh8YLDLoOCtoZmXmQAiwfRe9pKXRH/XXGop8SYptLqyVVQ+
tegOD9wRs2tOlgcLx4F/uMzHN7uoho6okBPiifRX+Pf38Vx+ozXh056tjmdZkCaV
aQIDAQAB
-----END PUBLIC KEY-----`,'alpine-devel@lists.alpinelinux.org-616ae350.rsa.pub': `-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAyduVzi1mWm+lYo2Tqt/0
XkCIWrDNP1QBMVPrE0/ZlU2bCGSoo2Z9FHQKz/mTyMRlhNqTfhJ5qU3U9XlyGOPJ
piM+b91g26pnpXJ2Q2kOypSgOMOPA4cQ42PkHBEqhuzssfj9t7x47ppS94bboh46
xLSDRff/NAbtwTpvhStV3URYkxFG++cKGGa5MPXBrxIp+iZf9GnuxVdST5PGiVGP
ODL/b69sPJQNbJHVquqUTOh5Ry8uuD2WZuXfKf7/C0jC/ie9m2+0CttNu9tMciGM
EyKG1/Xhk5iIWO43m4SrrT2WkFlcZ1z2JSf9Pjm4C2+HovYpihwwdM/OdP8Xmsnr
DzVB4YvQiW+IHBjStHVuyiZWc+JsgEPJzisNY0Wyc/kNyNtqVKpX6dRhMLanLmy+
f53cCSI05KPQAcGj6tdL+D60uKDkt+FsDa0BTAobZ31OsFVid0vCXtsbplNhW1IF
HwsGXBTVcfXg44RLyL8Lk/2dQxDHNHzAUslJXzPxaHBLmt++2COa2EI1iWlvtznk
Ok9WP8SOAIj+xdqoiHcC4j72BOVVgiITIJNHrbppZCq6qPR+fgXmXa+sDcGh30m6
9Wpbr28kLMSHiENCWTdsFij+NQTd5S47H7XTROHnalYDuF1RpS+DpQidT5tUimaT
JZDr++FjKrnnijbyNF8b98UCAwEAAQ==
-----END PUBLIC KEY-----`};
// сегменты gzip подряд (APKINDEX и .apk Alpine): [начало, конец]
function gzParts(b) {
  const r = []; let o = 0;
  while (o + 18 <= b.length && b[o] === 0x1f && b[o + 1] === 0x8b) {
    const f = b[o + 3]; let p = o + 10;
    if (f & 4) p += 2 + b.readUInt16LE(p); if (f & 8) { while (b[p]) p++; p++; } if (f & 16) { while (b[p]) p++; p++; } if (f & 2) p += 2;
    const z = zlib.inflateRawSync(b.subarray(p), {info: true}); const e = p + z.engine.bytesWritten + 8; r.push([o, e]); o = e;
  }
  return r;
}
// tar без конечных блоков (как у Alpine): имя → содержимое
function tarAll(t) {
  const m = {}; let p = 0;
  while (p + 512 <= t.length) { if (!t[p]) { p += 512; continue; }
    const s = (a, n) => { let e = a; while (e < a + n && t[e]) e++; return t.toString('utf8', a, e); };
    const pre = s(p + 345, 155), name = (pre ? pre + '/' : '') + s(p, 100), size = parseInt(s(p + 124, 12).trim() || '0', 8) || 0;
    if ('0\0'.includes(String.fromCharCode(t[p + 156]))) m[name.replace(/^\.\//, '')] = t.subarray(p + 512, p + 512 + size);
    p += 512 + Math.ceil(size / 512) * 512; }
  return m;
}
const aGet = async (u, max) => { const r = await fetch(u, {signal: AbortSignal.timeout(120000)}); if (!r.ok) throw new Error(new URL(u).host + ': ' + r.status); const b = Buffer.from(await r.arrayBuffer()); if (b.length > (max || 64e6)) throw new Error('слишком большой файл'); return b; };
// пакет Alpine aarch64: APKINDEX с подписью ключом Alpine → пакет по sha1 управляющей части → данные по sha256 из .PKGINFO; → {V, files: имя → содержимое}
async function alpGet(name, get = aGet, keys = ALPK) {
  const B = 'https://dl-cdn.alpinelinux.org/alpine/latest-stable/main/aarch64/', idx = await get(B + 'APKINDEX.tar.gz', 8e6), pi = gzParts(idx);
  if (pi.length < 2) throw new Error('Alpine: неожиданный формат списка пакетов');
  const sg = Object.entries(tarAll(zlib.gunzipSync(idx.subarray(...pi[0])))).find(([n]) => /^\.SIGN\.RSA(256)?\./.test(n));
  const kn = sg && sg[0].replace(/^\.SIGN\.RSA(256)?\./, ''), alg = sg && /^\.SIGN\.RSA256\./.test(sg[0]) ? 'sha256' : 'sha1';
  if (!sg || !keys[kn] || !crypto.verify(alg, idx.subarray(pi[0][1]), keys[kn], sg[1])) throw new Error('Alpine: подпись списка пакетов не сошлась');
  const ix = (tarAll(zlib.gunzipSync(idx.subarray(pi[0][1]))).APKINDEX || '').toString(), bl = ix.split('\n\n').map(x => Object.fromEntries(x.split('\n').map(l => [l.slice(0, 1), l.slice(2)]))).find(x => x.P === name);
  if (!bl || !/^Q1/.test(bl.C || '')) throw new Error('Alpine: нет ' + name + ' в списке');
  const apk = await get(B + name + '-' + bl.V + '.apk', 8e6), pa = gzParts(apk);
  if (pa.length < 3 || crypto.createHash('sha1').update(apk.subarray(...pa[1])).digest('base64') !== bl.C.slice(2)) throw new Error('Alpine: пакет ' + name + ' не сошёлся со списком');
  const dh = (/^datahash = ([0-9a-f]{64})$/m.exec((tarAll(zlib.gunzipSync(apk.subarray(...pa[1])))['.PKGINFO'] || '').toString()) || [])[1];
  if (!dh || crypto.createHash('sha256').update(apk.subarray(pa[2][0])).digest('hex') !== dh) throw new Error('Alpine: данные пакета ' + name + ' не сошлись');
  return {V: bl.V, files: tarAll(zlib.gunzipSync(apk.subarray(pa[2][0])))};
}
// загрузчик musl (пакет musl Alpine)
async function muslGet(get = aGet, keys = ALPK, to = path.join(path.dirname(os.homedir()), 'l')) {
  const {V, files} = await alpGet('musl', get, keys), so = files['lib/ld-musl-aarch64.so.1']; if (!so) throw new Error('Alpine: нет загрузчика в пакете musl');
  await fs.writeFile(to, so, {mode: 0o755});
  if (to === path.join(path.dirname(os.homedir()), 'l') && await fs.realpath(LDP).catch(() => '') !== await fs.realpath(to)) throw new Error('загрузчик musl: путь ' + LDP + ' не ведёт в папку DMM Helper (второй профиль Android?)');
  return V;
}
// пакет npm: метаданные → tgz с проверкой sha512 → нужный файл
async function npmGet(meta, want, to, say) {
  const j = JSON.parse(await aGet(NPMR + meta, 4e6)), d = j.dist || {};
  if (!/^sha512-/.test(d.integrity || '')) throw new Error(meta + ': нет sha512 в npm');
  const tmp = to + '.tgz', h = crypto.createHash('sha512'), r = await fetch(d.tarball, {signal: AbortSignal.timeout(1800000)}); if (!r.ok) throw new Error('npm: ' + r.status);
  const all = +r.headers.get('content-length') || 0; let n = 0, last = 0; const w = fsSync.createWriteStream(tmp);
  for await (const c of r.body) { h.update(c); n += c.length; if (!w.write(c)) await new Promise(k => w.once('drain', k)); if (n - last > 10e6) { last = n; say('скачано ' + Math.round(n / 1e6) + (all ? ' из ' + Math.round(all / 1e6) : '') + ' МБ'); } }
  await new Promise(k => w.end(k));
  if (h.digest('base64') !== d.integrity.slice(7)) { await fs.rm(tmp, {force: true}); throw new Error(meta + ': sha512 не сошёлся с npm'); }
  await new Promise((ok, bad) => { let buf = Buffer.alloc(0), mode = 'hdr', left = 0, out = null, done = false;
    const g = fsSync.createReadStream(tmp).pipe(zlib.createGunzip()), fail = e => { if (!done) { done = true; g.destroy(); bad(e); } };
    g.on('data', c => { buf = buf.length ? Buffer.concat([buf, c]) : c;
      while (!done) {
        if (mode === 'file') { const k = Math.min(left, buf.length); if (k) { out.write(buf.subarray(0, k)); buf = buf.subarray(k); left -= k; } if (left) return;
          done = true; g.destroy(); out.end(() => ok()); return; }
        if (mode === 'skip') { const k = Math.min(left, buf.length); buf = buf.subarray(k); left -= k; if (left) return; mode = 'hdr'; }
        if (buf.length < 512) return; const hd = buf.subarray(0, 512); buf = buf.subarray(512); if (!hd[0]) continue;
        const sx = (a, z) => { let e = a; while (e < a + z && hd[e]) e++; return hd.toString('utf8', a, e); }, pre = sx(345, 155), name = (pre ? pre + '/' : '') + sx(0, 100), size = parseInt(sx(124, 12).trim() || '0', 8) || 0;
        if (name === want) { out = fsSync.createWriteStream(to, {mode: 0o755}); left = size; mode = 'file'; } else { left = Math.ceil(size / 512) * 512; mode = 'skip'; } } });
    g.on('end', () => fail(new Error(meta + ': в пакете нет ' + want))); g.on('error', fail); });
  await fs.rm(tmp, {force: true}); return j.version;
}
// путь загрузчика в программе (PT_INTERP): тот же размер места, остальное не трогается
async function interp(f, ld) {
  const fh = await fs.open(f, 'r+'); try { const h = Buffer.alloc(64); await fh.read(h, 0, 64, 0);
    if (h.readUInt32BE(0) !== 0x7f454c46 || h[4] !== 2) throw new Error('не ELF64');
    const po = Number(h.readBigUInt64LE(32)), ps = h.readUInt16LE(54), pn = h.readUInt16LE(56);
    for (let i = 0; i < pn; i++) { const p = Buffer.alloc(ps); await fh.read(p, 0, ps, po + i * ps); if (p.readUInt32LE(0) !== 3) continue;
      const off = Number(p.readBigUInt64LE(8)), sz = Number(p.readBigUInt64LE(32)), w = Buffer.alloc(sz); if (ld.length + 1 > sz) throw new Error('путь загрузчика не помещается');
      w.write(ld); await fh.write(w, 0, sz, off); return; }
    throw new Error('в программе нет загрузчика'); } finally { await fh.close(); }
}
// последняя версия программы в npm (запрос 33, решение 11): описание пакета <пакет>/latest, когда открыто окно; не чаще раза в 6 часов, не удалось — через 5 минут
const ALAT = {};
const aiLatest = k => { const x = ALAT[k] || (ALAT[k] = {v: '', at: 0, ok: false, p: null}); const pkg = DMMAPP ? (k === 'claude' ? '@anthropic-ai/claude-code-linux-arm64-musl' : '@openai/codex') : AIPKG[k];
  if (pkg && !x.p && Date.now() - x.at > (x.ok ? 6 * 3600000 : 5 * 60000)) x.p = aGet(NPMR + pkg + '/latest', 4e6).then(t => { x.v = String(JSON.parse(t).version || ''); x.ok = !!x.v; }, () => { x.ok = false; }).finally(() => { x.at = Date.now(); x.p = null; });
  return x.v; };
// версия a новее b: числа major.minor.patch
const verNew = (a, b) => { const q = v => String(v || '').split(/[.+-]/).slice(0, 3).map(n => parseInt(n, 10) || 0), A = q(a), B = q(b); for (let i = 0; i < 3; i++) if (A[i] !== B[i]) return A[i] > B[i]; return false; };
// поставить или обновить программу: телефон — сам из npm (и загрузчик musl для Claude Code); компьютеры — npm рядом с Node.js
let AIQ = Promise.resolve();
function aiInstall(k, say) { const r = AIQ.then(() => aiInst(k, say)); AIQ = r.catch(() => {}); return r; } // по одной: npm в одну папку
async function aiInst(k, say) {
  await fs.mkdir(AIBIN, {recursive: true});
  if (DMMAPP) {
    if (k === 'claude') { if (!await exists(path.join(path.dirname(os.homedir()), 'l'))) { say('Ставлю загрузчик musl (Alpine Linux)…'); await muslGet(); }
      say('Ставлю Claude Code…'); const f = path.join(AIBIN, 'claude'), v = await npmGet('@anthropic-ai/claude-code-linux-arm64-musl/latest', 'package/claude', f + '.new', say);
      await interp(f + '.new', LDP); await fs.rename(f + '.new', f); await fs.writeFile(path.join(AIDIR, k + '.ver'), v); return v; }
    say('Ставлю Codex…'); const lv = JSON.parse(await aGet(NPMR + '@openai/codex/latest', 4e6)).version;
    const f = path.join(AIBIN, 'codex'), v = await npmGet('@openai/codex/' + encodeURIComponent(lv + '-linux-arm64'), 'package/vendor/aarch64-unknown-linux-musl/bin/codex', f + '.new', say);
    await fs.rename(f + '.new', f); await fs.writeFile(path.join(AIDIR, k + '.ver'), lv); return lv; }
  say('Ставлю ' + AIS[k].t + ' (npm)…'); const npm = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const r = await shExec((await exists(npm) ? JSON.stringify(npm) : 'npm') + ' install --prefix ' + JSON.stringify(AIDIR) + ' --no-audit --no-fund ' + AIPKG[k] + '@latest', DIR, null, 1800);
  if (r.code !== 0) throw new Error('npm: ' + (r.stderr || r.stdout).trim().slice(-400));
  const v = JSON.parse(await fs.readFile(path.join(AIDIR, 'node_modules', AIPKG[k], 'package.json'), 'utf8').catch(() => '{}')).version || '';
  await fs.writeFile(path.join(AIDIR, k + '.ver'), v); cfg.aiUpd = Date.now(); await saveCfg(); return v; // только что поставлено — самообновление через сутки
}
// компьютеры: свои программы — новая версия раз в сутки, пока нет входа и установки (на телефоне — по кнопке, решение 7)
// раз в час смотрит: прошли сутки с прошлого обновления (время — в настройках, переживает перезапуск) и нет работы, входа и установки
// пока идёт самообновление (AUPD), вход и обновление по кнопке получают «подождите», а запросы к своей программе ждут его конца
let AUPD = null; const aiBusy = () => !!AUPD || Object.values(LOGIN).some(L => L.st === 'install' || L.st === 'wait');
// программы нейросетей обновляются только по «Проверить обновление» (запрос 54, решение 4): без проверок по времени; ответ — что вышло, словами
async function aiUpdNow() { if (DMMAPP || TERMUX) return ''; if (aiBusy() || INFL || JOBS.size || AIJ.size) return 'Программы нейросетей сейчас заняты — обновлю по следующему нажатию.';
  const ks = []; for (const k of Object.keys(AIS)) if (await exists(path.join(AIDIR, 'node_modules', AIPKG[k]))) ks.push(k); if (!ks.length || aiBusy()) return '';
  cfg.aiUpd = Date.now(); await saveCfg(); AUPD = (async () => { for (const k of ks) await aiInstall(k, () => {}).catch(() => {}); })().finally(() => { AUPD = null; }); return 'Программы нейросетей обновляются.'; }
// прокси для программ на musl в DMM Helper (у них нет /etc/resolv.conf): только CONNECT на 443 и только с ключом этого запуска
const PXK = crypto.randomBytes(16).toString('hex'); let PXP = 0;
function aiProxy() {
  if (PXP) return Promise.resolve(PXP);
  return new Promise((ok, bad) => { const sv = net.createServer(s => { let h = ''; s.setTimeout(30000, () => s.destroy());
    const on = c => { h += c.toString('latin1'); const e = h.indexOf('\r\n\r\n'); if (e < 0) { if (h.length > 8192) s.destroy(); return; } s.removeListener('data', on);
      const m = /^CONNECT ([A-Za-z0-9.-]+):443 HTTP\/1\.[01]\r\n/.exec(h), a = /\r\nproxy-authorization: *basic +([A-Za-z0-9+/=]+)/i.exec(h);
      if (!m || !a || Buffer.from(a[1], 'base64').toString() !== 'dmm:' + PXK) { s.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="dmm"\r\n\r\n'); return; }
      const t = net.connect(443, m[1], () => { s.setTimeout(0); s.write('HTTP/1.1 200 Connection established\r\n\r\n'); const rest = Buffer.from(h.slice(e + 4), 'latin1'); if (rest.length) t.write(rest); s.pipe(t); t.pipe(s); });
      t.on('error', () => s.destroy()); s.on('error', () => t.destroy()); };
    s.on('data', on); s.on('error', () => {}); });
    sv.on('error', bad); sv.listen(0, '127.0.0.1', () => { PXP = sv.address().port; ok(PXP); }); });
}
async function aiEnv() { const e = {DISABLE_AUTOUPDATER: '1'}; if (DMMAPP) { const u = 'http://dmm:' + PXK + '@127.0.0.1:' + await aiProxy(); Object.assign(e, {HTTPS_PROXY: u, HTTP_PROXY: u, https_proxy: u, http_proxy: u}); } return e; }
// вход: ссылку программа отдаёт «браузеру» — своей маленькой программе, которая пишет адрес в файл; помощник открывает его сам, конец входа — по выходу программы
async function aiLogin(k, device) {
  const L = LOGIN[k] = {st: 'install', msg: '', url: '', alt: '', code: '', t0: Date.now()}, say = m => { L.msg = m; };
  try {
    if (!aiCan(k)) throw new Error(DMMAPP ? (k === 'gemini' ? 'Gemini CLI на телефоне не работает — подключите Gemini по ключу' : 'Нужна новая версия DMM Helper (сборка 5) — она придёт сама') : 'в Termux вход по подписке — в самом Termux');
    if (!await aiOwn(k)) await aiInstall(k, say);
    const uf = path.join(AIDIR, 'open.url'), op = path.join(AIDIR, process.platform === 'win32' ? 'open.cmd' : 'open');
    await fs.writeFile(uf, ''); await fs.writeFile(op, process.platform === 'win32' ? '@setlocal EnableDelayedExpansion\r\n@set "u=%~1"\r\n@(echo !u!)>>"' + uf + '"\r\n' : '#!' + (DMMAPP ? '/system/bin/sh' : '/bin/sh') + '\nprintf \'%s\\n\' "$1" >> ' + JSON.stringify(uf) + '\n', {mode: 0o755});
    const bin = path.join(AIBIN, process.platform === 'win32' ? k + '.cmd' : k), args = k === 'claude' ? ['auth', 'login'] : k === 'codex' ? (device ? ['login', '--device-auth'] : ['login']) : ['-p', 'Ответь одним словом: ок'];
    const env = Object.assign({}, process.env, await aiEnv(), {BROWSER: op, NO_COLOR: '1', TERM: 'dumb'}, k === 'gemini' ? {GOOGLE_GENAI_USE_GCA: 'true'} : {});
    const p = process.platform === 'win32' ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '""' + bin + '" ' + args.map(a => '"' + a + '"').join(' ') + '"'], {cwd: DIR, env, windowsVerbatimArguments: true}) : spawn(bin, args, {cwd: DIR, env});
    L.p = p; L.st = 'wait'; L.t0 = Date.now(); say('Откройте страницу входа и разрешите доступ в своём аккаунте');
    let out = ''; const clean = () => out.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\]8;;[^\x07\x1b]*(\x07|\x1b\\)/g, ''), CODE = /(?:^|[^A-Z0-9])([A-Z0-9]{4,5}-[A-Z0-9]{4,6})(?![A-Z0-9])/;
    const got = d => { out = (out + d).slice(-20000); const t = clean(), u = /https:\/\/\S+/.exec(t); if (u && !L.alt) L.alt = u[0]; const c = CODE.exec(t); if (device && c) L.code = c[1]; };
    p.stdout.on('data', got); p.stderr.on('data', got); p.stdin.on('error', () => {});
    const t0 = Date.now(), tw = setInterval(async () => { if (!L.url) { const u = (await fs.readFile(uf, 'utf8').catch(() => '')).split(/\r?\n/).find(x => /^https:\/\//.test(x)); if (u) { L.url = u; if (OPEN && !DMMAPP) openUrl(u); } }
      if (Date.now() - t0 > 600000) { try { p.kill(); } catch (e) {} } }, 500);
    const c = await new Promise(ok => { p.on('exit', ok); p.on('error', () => ok(-1)); }); clearInterval(tw); delete L.p;
    if (c === 0) { L.st = 'done'; L.url = L.alt = L.code = ''; say('Подключено'); (cfg.aiLogin || (cfg.aiLogin = {}))[k] = Date.now(); await saveCfg(); }
    else { L.st = 'error'; L.url = L.alt = L.code = ''; say('Вход не закончен' + (c === null ? ' (10 минут прошло)' : '') + ': ' + clean().replace(/https:\/\/\S+/g, '…').replace(/[A-Z0-9]{4,5}-[A-Z0-9]{4,6}/g, '…').trim().slice(-300)); }
  } catch (e) { L.st = 'error'; say(String((e && e.message) || e)); }
}
// разбор запроса страницы к нейросети (общий для /ai и /ai/start): подключение по ключу или программа по подписке; tl — число инструментов DMM (решение 9)
async function aiPrep(b, o, tl) {
  const prompt = String(b.prompt || ''); if (!prompt.trim()) throw new Error('пустой запрос');
  const sec = Math.min(1800, +b.timeout || 600), tn = tl ? '\nИнструменты DMM: ' + tl : '';
  if (b.conn != null) { const c = kFind(b.conn); if (!c || !c.key) throw new Error('на этом устройстве нет нейросети по ключу «' + b.conn + '»');
    const m = String(b.model || '').trim() || c.model || ''; if (!m) throw new Error(c.name + ': выберите модель — «Проверить» в окне помощника');
    if (!/^[\w.:\/@-]{1,120}$/.test(m)) throw new Error('неверное имя модели');
    const a = await ask(o, 'ai', 'Запрос к нейросети по вашему ключу: ' + c.name + ' — оплачивается у сервиса', 'Сервис: ' + c.url + '\nМодель: ' + m + tn + '\nЗапрос: ' + prompt.slice(0, 400) + (prompt.length > 400 ? '…' : ''), 'ai|key|' + c.name);
    if (a === 'deny') throw new Error('запрос запрещён пользователем');
    return {c, m, prompt, sec}; }
  const k = String(b.prog || 'claude'), A = AIS[k]; if (!A) throw new Error('нет такой программы: ' + k + ' (claude, codex, gemini)');
  const m = String(b.model || '').trim(); if (m && !/^[\w.:\/@-]{1,80}$/.test(m)) throw new Error('неверное имя модели');
  const dev = TERMUX && AXK && !(DMMAPP && await aiOwn(k)); // своя программа DMM Helper (решение 7) — у себя
  const cwd = dev ? '' : within(b.cwd || '.'), cmd = A.c(m);
  const a = await ask(o, 'run', 'Запустить ' + A.t + ' по вашей подписке' + (dev ? ' в Termux' : ''), (dev ? 'Termux' : 'Папка: ' + cwd) + '\nКоманда: ' + cmd + tn + '\nЗапрос: ' + prompt.slice(0, 400) + (prompt.length > 400 ? '…' : ''), 'ai|' + k);
  if (a === 'deny') throw new Error('запуск запрещён пользователем');
  return {k, A, m, prompt, sec, dev, cwd, cmd};
}
// запуск программы по подписке; mcp — адрес MCP-сервера работы (решение 9): Claude Code — только инструменты DMM, Codex — инструменты DMM к своим
async function aiExec(q, mcp, hold, gone) {
  let cmd = q.cmd, f = '';
  if (mcp && q.k === 'claude') { f = path.join(AIDIR, 'mcp-' + rid() + '.json'); await fs.mkdir(AIDIR, {recursive: true});
    await fs.writeFile(f, JSON.stringify({mcpServers: {dmm: {type: 'http', url: mcp}}}), {mode: 0o600});
    cmd += ' --tools "" --strict-mcp-config --mcp-config "' + f + '" --allowedTools mcp__dmm'; }
  else if (mcp && q.k === 'codex') cmd = cmd.replace(/ -$/, ' -c mcp_servers.dmm.url=' + mcp + ' -'); // значение не TOML — Codex берёт его как строку
  try {
    let r;
    if (q.dev) r = await txExec(cmd, '', q.prompt, q.sec);
    else { if (AUPD) await AUPD; // идёт самообновление программ — запрос ждёт его конца
      if (!await which(q.k)) throw new Error(q.A.t + ' не установлен на этом устройстве или не найден в PATH');
      await fs.mkdir(q.cwd, {recursive: true}); if (gone && gone()) throw new Error('остановлено'); // остановили, пока ждали самообновления — не запускать
      r = await shExec(cmd, q.cwd, q.prompt, q.sec, Object.assign(await aiEnv(), mcp ? {NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', MCP_TOOL_TIMEOUT: String(q.sec * 1000)} : {}), hold); }
    if (r.timedOut) throw new Error(q.A.t + ': нет ответа за ' + q.sec + ' с');
    if (r.code !== 0) throw new Error(q.A.t + ' завершился с кодом ' + r.code + (r.stderr.trim() ? ': ' + r.stderr.trim().slice(-600) : ''));
    return r.stdout.trim();
  } finally { if (f) await fs.rm(f, {force: true}).catch(() => {}); }
}
H['/ai'] = async (b, o) => { const q = await aiPrep(b, o, 0);
  if (q.c) return {text: (await kChat(q.c, q.m, q.prompt, q.sec)).trim(), conn: q.c.name};
  return {text: await aiExec(q, '', null), prog: q.k}; };
// ---------- нейросеть с инструментами DMM (запрос 33, решение 9): работа на помощнике, инструменты выполняет страница.
// /ai/start → номер работы; /ai/poll — вызовы инструментов или итог (ждёт до 25 с); /ai/result — ответ инструмента; /ai/stop — остановить.
// Программе по подписке инструменты даются MCP-сервером окна помощника (127.0.0.1, путь со случайным ключом работы); подключению по ключу — в переписке с сервисом
const AIJ = new Map(); // id → {o, key, tools, ev, calls, wake, done, text, err, kill, seen}
const ajWake = j => { const w = j.wake || []; j.wake = []; w.forEach(f => f()); };
const ajEnd = (j, e, t) => { if (j.done) return; j.done = true; j.err = e ? String((e && e.message) || e) : ''; j.text = t || '';
  for (const c of j.calls.values()) c.ok({out: 'Ошибка: работа закончилась', err: true}); j.calls.clear(); ajWake(j); };
// вызов инструмента DMM из работы: в очередь странице, ответ — из /ai/result
const ajTool = (j, name, input) => j.done ? Promise.resolve({out: 'Ошибка: работа закончилась', err: true}) : new Promise(ok => { const id = rid(); j.calls.set(id, {ok, name}); j.ev.push({id, name: String(name), input: input && typeof input === 'object' ? input : {}}); ajWake(j); });
const ajStr = v => typeof v === 'string' ? v : JSON.stringify(v === undefined ? null : v);
// подключение по ключу с инструментами: формат Claude — tool_use, OpenAI — tool_calls; шагов — сколько передала страница
async function kLoop(j, c, model, prompt, turns, sec) {
  const tl = j.tools;
  if (c.fmt === 'anthropic') { const bd = {model, max_tokens: 8192, messages: [{role: 'user', content: prompt}]};
    if (tl.length) bd.tools = tl.map(t => ({name: t.name, description: t.description, input_schema: t.inputSchema}));
    for (let i = 0; i < turns && !j.done; i++) { const r = await kFetch(c, '/v1/messages', bd, sec), uses = (r.content || []).filter(x => x.type === 'tool_use');
      if (r.stop_reason !== 'tool_use' || !uses.length) return (r.content || []).filter(x => x.type === 'text').map(x => x.text).join('').trim();
      const res = await Promise.all(uses.map(async u => { const x = await ajTool(j, u.name, u.input); return {type: 'tool_result', tool_use_id: u.id, content: ajStr(x.out), is_error: !!x.err}; }));
      bd.messages.push({role: 'assistant', content: r.content}, {role: 'user', content: res}); } }
  else { const bd = {model, messages: [{role: 'user', content: prompt}]};
    if (tl.length) bd.tools = tl.map(t => ({type: 'function', function: {name: t.name, description: t.description, parameters: t.inputSchema}}));
    for (let i = 0; i < turns && !j.done; i++) { const r = await kFetch(c, '/chat/completions', bd, sec), m = ((r.choices || [])[0] || {}).message || {}, calls = m.tool_calls || [];
      if (!calls.length) return (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map(x => x.text || '').join('') : '').trim();
      const res = await Promise.all(calls.map(async k => { let a = {}; try { a = JSON.parse((k.function || {}).arguments || '{}'); } catch (e) {} const x = await ajTool(j, (k.function || {}).name, a); return {role: 'tool', tool_call_id: k.id, content: ajStr(x.out)}; }));
      bd.messages.push(m, ...res); } }
  if (j.done) return ''; throw new Error('слишком много вызовов инструментов подряд');
}
H['/ai/start'] = async (b, o) => {
  const tools = (Array.isArray(b.tools) ? b.tools : []).filter(t => t && /^[A-Za-z0-9_-]{1,128}$/.test(String(t.name || ''))).slice(0, 500)
    .map(t => ({name: String(t.name), description: String(t.description || '').slice(0, 4000), inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : {type: 'object', properties: {}}}));
  const q = await aiPrep(b, o, tools.length), turns = Math.max(1, Math.min(100, +b.turns || 12));
  const j = {id: rid(), o, key: rid() + rid(), tools, ev: [], calls: new Map(), wake: [], done: false, sec: q.sec, text: '', err: '', kill: null, seen: Date.now()}; AIJ.set(j.id, j);
  const mcp = tools.length && !q.c && (q.k === 'claude' || q.k === 'codex') && !q.dev ? 'http://127.0.0.1:' + WPORT + '/aimcp/' + j.key : '';
  const hold = p => { j.kill = () => { try { if (process.platform === 'win32') execFile('taskkill', ['/pid', String(p.pid), '/t', '/f'], () => {}); else process.kill(-p.pid, 'SIGTERM'); } catch (e) { try { p.kill(); } catch (x) {} } };
    if (j.done) j.kill(); }; // остановили до запуска — снять сразу
  (q.c ? kLoop(j, q.c, q.m, q.prompt, turns, q.sec) : aiExec(q, mcp, hold, () => j.done))
    .then(t => ajEnd(j, null, t), e => ajEnd(j, e));
  return {job: j.id, tools: q.c || mcp ? tools.length : 0}; // 0 — инструменты DMM этой программе не даются (Gemini CLI, Termux): ответ текстом
};
const ajGet = (b, o) => { const j = AIJ.get(String(b.job || '')); if (!j || j.o !== o) throw new Error('нет такой работы (помощник перезапущен?)'); j.seen = Date.now(); return j; };
H['/ai/poll'] = async (b, o) => { const j = ajGet(b, o);
  if (!j.ev.length && !j.done) await new Promise(r => { let f; const t = setTimeout(() => { j.wake = j.wake.filter(x => x !== f); r(); }, Math.min(25000, +b.wait || 25000)); f = () => { clearTimeout(t); r(); }; j.wake.push(f); });
  j.seen = Date.now();
  if (j.ev.length) return {calls: j.ev.splice(0)};
  if (!j.done) return {wait: true};
  AIJ.delete(j.id); if (j.err) throw new Error(j.err); return {done: true, text: j.text}; };
H['/ai/result'] = async (b, o) => { const j = ajGet(b, o), c = j.calls.get(String(b.id || '')); if (c) { j.calls.delete(String(b.id)); c.ok({out: b.out, err: !!b.err}); } return {ok: !!c}; };
H['/ai/stop'] = async (b, o) => { const j = AIJ.get(String(b.job || '')); if (j && j.o === o) { if (j.kill) j.kill(); ajEnd(j, new Error('остановлено')); AIJ.delete(j.id); } return {ok: !!j}; };
// страница пропала (нет /ai/poll 2 минуты; пока страница выполняет инструмент — ждёт ответа, ожидание разрешения тоже, но не дольше срока работы) — работа
// останавливается; итог, который никто не забрал, — стирается через 10 минут
setInterval(() => { const t = Date.now(); for (const j of AIJ.values()) if (t - j.seen > (j.done ? 600000 : j.calls.size ? j.sec * 1000 : 120000)) { if (j.kill) j.kill(); ajEnd(j, new Error('страница не спрашивает итог')); AIJ.delete(j.id); } }, 30000).unref();
// MCP-сервер работы для программы по подписке (только окно помощника, 127.0.0.1): tools/list — инструменты страницы, tools/call — вызов через страницу
async function aiMcp(req, res, u) {
  const j = [...AIJ.values()].find(x => '/aimcp/' + x.key === u.pathname && !x.done); if (!j) return send(res, 404, {error: 'нет такой работы'});
  if (req.method !== 'POST') { res.writeHead(405, {allow: 'POST'}); return res.end(); }
  let m; try { m = await body(req); } catch (e) { return send(res, 400, {jsonrpc: '2.0', id: null, error: {code: -32700, message: String(e.message || e)}}); }
  const doo = async (method, p) => {
    if (method === 'initialize') return {protocolVersion: MCPV.includes(p.protocolVersion) ? p.protocolVersion : MCPV[0], capabilities: {tools: {}}, serverInfo: {name: 'DMM', version: String(VERSION)}};
    if (method === 'ping') return {};
    if (method === 'tools/list') return {tools: j.tools};
    if (method === 'tools/call') { if (!j.tools.some(t => t.name === p.name)) throw Object.assign(new Error('нет инструмента ' + p.name), {rpc: -32602});
      const x = await ajTool(j, p.name, p.arguments); return {content: [{type: 'text', text: ajStr(x.out)}], isError: !!x.err}; }
    throw Object.assign(new Error('нет метода ' + method), {rpc: -32601}); };
  const one = async x => { if (!x || typeof x !== 'object' || x.id == null) return null;
    try { return {jsonrpc: '2.0', id: x.id, result: await doo(String(x.method || ''), x.params || {})}; }
    catch (e) { return {jsonrpc: '2.0', id: x.id, error: {code: e.rpc || -32603, message: String(e && e.message || e)}}; } };
  const out = Array.isArray(m) ? (await Promise.all(m.map(one))).filter(Boolean) : await one(m);
  if (!out || (Array.isArray(out) && !out.length)) { res.writeHead(202); return res.end(); }
  send(res, 200, out);
}
H['/files'] = async b => {
  permNeed('files');
  const p = within(b.path || '.');
  if (b.op === 'list') { const ls = await fs.readdir(p, {withFileTypes: true}); return {path: path.relative(DIR, p) || '.', items: ls.map(d => ({name: d.name, dir: d.isDirectory()}))}; }
  if (b.op === 'read') { const buf = await fs.readFile(p); if (buf.length > 20e6) throw new Error('файл больше 20 МБ');
    const bin = buf.includes(0); return {path: path.relative(DIR, p), size: buf.length, base64: b.base64 || bin ? buf.toString('base64') : undefined, text: b.base64 || bin ? undefined : buf.toString('utf8')}; }
  if (b.op === 'write') { await fs.mkdir(path.dirname(p), {recursive: true}); await fs.writeFile(p, b.base64 ? Buffer.from(String(b.content || ''), 'base64') : String(b.content ?? '')); return {path: path.relative(DIR, p), ok: true}; }
  throw new Error('op: list, read или write');
};
H['/tool'] = async (b, o) => {
  permNeed('cmd'); // свой инструмент — тоже программа устройства (запрос 49, решение 7: граница — «Команды»)
  const t = (cfg.mytools || []).find(x => x.id === String(b.id)); if (!t) throw new Error('инструмент не найден на этом устройстве');
  const a = argList(b.args);
  if ((await ask(o, 'tool', 'Запустить свой инструмент «' + t.name + '»', 'Папка: ' + t.dir + '\nГлавный файл: ' + t.main + (a.length ? '\nАргументы: ' + a.join(' ') : ''), 'tool|' + t.id)) === 'deny') throw new Error('запуск запрещён пользователем');
  return myRun(t, a, b.input);
};
H['/mcp/start'] = async (b, o) => {
  permNeed('cmd'); // MCP-сервер по команде — тоже программа устройства
  const id = String(b.id || ''); if (!/^[\w.-]{1,64}$/.test(id)) throw new Error('неверный id');
  if (mcps.has(id)) return {tools: (await mcps.get(id).call('tools/list')).tools || []};
  const cmd = [b.command].concat(b.args || []).join(' ');
  const a = await ask(o, 'mcp', 'Запустить MCP-сервер на этом компьютере', 'Сервер: ' + id + '\nКоманда: ' + cmd, 'mcp|' + cmd);
  if (a === 'deny') throw new Error('запуск запрещён пользователем');
  return {tools: await mcpStart(id, b.command, b.args, b.env, within(b.cwd || '.'))};
};
H['/mcp/call'] = async b => { permNeed('cmd'); /* уже запущенный MCP-сервер — тоже под «Команды» */ const m = mcps.get(String(b.id)); if (!m) throw new Error('MCP-сервер не запущен'); return {result: await m.call(String(b.method), b.params, Math.min(600000, +b.timeout || 120000))}; };
H['/mcp/stop'] = async b => { const m = mcps.get(String(b.id)); if (m) try { m.p.kill(); } catch (e) {} mcps.delete(String(b.id)); return {ok: true}; };
// ---------- браузер: сессии — отдельные окна Chrome или Edge со своим профилем (вход в аккаунт держится всю сессию);
// управление по протоколу DevTools через встроенный WebSocket Node.js 22+, без пакетов. Браузера нет — ставится Chrome for Testing (Google).
// Сессия живёт, пока её не закроют (действие close) или пока работает помощник; сессий сколько угодно.
const BR = new Map(), BR_DIR = path.join(os.homedir(), '.agents-helper', 'browser'), CFT_OWN = path.join(os.homedir(), '.agents-helper', 'chrome');
const CFT_JSON = process.env.CFT_JSON || 'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json';
const exists = f => fs.access(f).then(() => true, () => false);
const wait = ms => new Promise(r => setTimeout(r, ms));
const CFT_PF = WIN ? (process.arch === 'ia32' ? 'win32' : 'win64') : MAC ? (process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64') : process.arch === 'x64' ? 'linux64' : '';
const CFT_BIN = d => path.join(d, 'chrome-' + CFT_PF, WIN ? 'chrome.exe' : MAC ? 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' : 'chrome');
// zip без внешних программ (Chrome for Testing — zip): файлы, папки, ссылки, права
async function unzip(buf, dest) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0) throw new Error('архив повреждён');
  const root = path.resolve(dest); let n = buf.readUInt16LE(e + 10), p = buf.readUInt32LE(e + 16);
  while (n--) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('архив повреждён');
    const m = buf.readUInt16LE(p + 10), cs = buf.readUInt32LE(p + 20), fl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), ext = buf.readUInt32LE(p + 38) >>> 16, lo = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + fl); p += 46 + fl + xl + cl;
    const out = path.resolve(root, name); if (out !== root && !out.startsWith(root + path.sep)) throw new Error('архив повреждён');
    if (name.endsWith('/')) { await fs.mkdir(out, {recursive: true}); continue; }
    const ds = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28), raw = buf.subarray(ds, ds + cs);
    const data = m === 0 ? raw : m === 8 ? zlib.inflateRawSync(raw) : null; if (!data) throw new Error('архив: неизвестное сжатие');
    await fs.mkdir(path.dirname(out), {recursive: true});
    if ((ext & 0o170000) === 0o120000) { await fs.rm(out, {force: true}); await fs.symlink(data.toString('utf8'), out); }
    else await fs.writeFile(out, data, {mode: (ext & 0o777) || 0o644});
  }
}
let cftP = null;
// браузеры устройства — семейство Chromium (управляются по протоколу DevTools): [{name, bin}]; Chrome for Testing скачивается, когда понадобится
async function brList() {
  const out = [], add = (name, bin) => { if (!out.some(x => x.bin === bin || x.name === name)) out.push({name, bin}); };
  if (process.env.CHROME_PATH) add(path.basename(process.env.CHROME_PATH).replace(/\.exe$/i, ''), process.env.CHROME_PATH);
  const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const W = [['Google Chrome', 'Google/Chrome/Application/chrome.exe'], ['Microsoft Edge', 'Microsoft/Edge/Application/msedge.exe'], ['Brave', 'BraveSoftware/Brave-Browser/Application/brave.exe'], ['Chromium', 'Chromium/Application/chrome.exe'], ['Vivaldi', 'Vivaldi/Application/vivaldi.exe']];
  const M = [['Google Chrome', 'Google Chrome'], ['Microsoft Edge', 'Microsoft Edge'], ['Brave', 'Brave Browser'], ['Chromium', 'Chromium'], ['Vivaldi', 'Vivaldi']];
  const X = [['Google Chrome', 'google-chrome'], ['Google Chrome', 'google-chrome-stable'], ['Chromium', 'chromium'], ['Chromium', 'chromium-browser'], ['Microsoft Edge', 'microsoft-edge'], ['Brave', 'brave-browser'], ['Vivaldi', 'vivaldi']];
  if (WIN) for (const b of pf) for (const [n, f] of W) { const x = path.join(b, f); if (await exists(x)) add(n, x); }
  if (MAC) for (const d of ['/Applications', path.join(os.homedir(), 'Applications')]) for (const [n, a] of M) { const x = path.join(d, a + '.app', 'Contents', 'MacOS', a); if (await exists(x)) add(n, x); }
  if (!WIN && !MAC) for (const [n, c] of X) { const w = lines(await sh('which', [c]))[0]; if (w) add(n, w); }
  if (CFT_PF && !TERMUX) add('Chrome for Testing', CFT_BIN(CFT_OWN));
  if (TXON) out.unshift({name: 'Chromium', bin: txBin(), tx: true}); // DMM Helper — свой Chromium Termux (запрос 44)
  return out;
}
async function brBin(name) {
  const L = await brList(), w = String(name || '').trim().toLowerCase();
  const f = w ? L.find(x => x.name.toLowerCase() === w) || L.find(x => x.name.toLowerCase().includes(w)) : L[0];
  if (w && !f) throw new Error('браузера «' + name + '» на устройстве нет; есть: ' + (L.map(x => x.name).join(', ') || 'никакого'));
  if (f && f.tx) return chrBin(); // ставится сам, в фоне
  if (f && (f.name !== 'Chrome for Testing' || await exists(f.bin))) return f;
  if (TXON) return chrBin(); // DMM Helper: свой Chromium (запрос 44, решение 1)
  if (TERMUX || !CFT_PF) throw new Error('на этом устройстве браузер не поддерживается: нужен компьютер с Windows, macOS или Linux или DMM Helper на Android');
  return cftP || (cftP = (async () => { // нет браузера — поставить Chrome for Testing в ~/.agents-helper/chrome
    console.log('Скачиваю браузер (Chrome for Testing)…');
    const j = await (await get(CFT_JSON)).json(), d = ((((j.channels || {}).Stable || {}).downloads || {}).chrome || []).find(x => x.platform === CFT_PF);
    if (!d) throw new Error('нет Chrome for Testing для ' + CFT_PF);
    const r = await get(d.url, {timeout: 900000}); if (!r.ok) throw new Error('браузер не скачался: ' + r.status);
    const sz = +r.headers.get('content-length') || 0; if (sz) console.log('Браузер для агентов: скачиваю ' + Math.round(sz / 1048576) + ' МБ');
    const tmp = CFT_OWN + '-tmp'; await fs.rm(tmp, {recursive: true, force: true}); await unzip(Buffer.from(await r.arrayBuffer()), tmp);
    await fs.rm(CFT_OWN, {recursive: true, force: true}); await fs.rename(tmp, CFT_OWN); console.log('Браузер установлен.'); return {name: 'Chrome for Testing', bin: CFT_BIN(CFT_OWN)};
  })().finally(() => { cftP = null; }));
}
// соединение DevTools с вкладкой: команды по id, события по имени
const cdp = url => new Promise((ok, bad) => {
  if (typeof WebSocket === 'undefined') return bad(new Error('для браузера нужен Node.js 22+: запустите помощника заново файлом со страницы DMM'));
  const ws = new WebSocket(url), c = {n: 0, cb: new Map(), ev: new Map(), ws};
  ws.onopen = () => ok(c); ws.onerror = () => bad(new Error('нет связи с браузером'));
  ws.onmessage = m => { const j = JSON.parse(m.data); if (j.id) { const f = c.cb.get(j.id); if (f) { c.cb.delete(j.id); j.error ? f.bad(new Error(j.error.message)) : f.ok(j.result); } } else (c.ev.get(j.method) || []).forEach(f => f(j.params)); };
  ws.onclose = () => { c.closed = true; c.cb.forEach(f => f.bad(new Error('браузер закрыт'))); c.cb.clear(); };
  c.send = (method, params = {}, t = 30000) => new Promise((ok2, bad2) => { if (c.closed) return bad2(new Error('браузер закрыт')); const id = ++c.n; c.cb.set(id, {ok: ok2, bad: bad2}); ws.send(JSON.stringify({id, method, params}));
    setTimeout(() => { if (c.cb.has(id)) { c.cb.delete(id); bad2(new Error('браузер не ответил')); } }, t); });
  c.close = () => { try { ws.close(); } catch (e) {} };
});
// сессия — свой процесс браузера; закрыли окно или браузер не через помощника — сессия остаётся с причиной (dead): следующее действие вернёт её как ошибку
async function brStart(id, o, name) {
  const B = await brBin(name); if (B.tx) return brStartTx(id, o, B);
  const dir = path.join(BR_DIR, crypto.createHash('sha1').update(o + '|' + id).digest('hex').slice(0, 16));
  await fs.rm(dir, {recursive: true, force: true}); await fs.mkdir(dir, {recursive: true});
  const head = process.env.BROWSER_HEADLESS === '1' || (!WIN && !MAC && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY);
  const p = spawn(B.bin, ['--remote-debugging-port=0', '--user-data-dir=' + dir, '--no-first-run', '--no-default-browser-check', '--disable-features=Translate']
    .concat(head ? ['--headless=new'] : !WIN && !MAC && process.env.DISPLAY ? ['--ozone-platform=x11'] : [], process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : [], ['about:blank']), {stdio: 'ignore', windowsHide: false});
  let port = 0, err = ''; p.on('error', e => { err = e.message; });
  for (let i = 0; i < 300 && !port && !err && p.exitCode == null; i++) { await wait(100); try { port = +(await fs.readFile(path.join(dir, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; } catch (e) {} }
  if (!port) { try { p.kill(); } catch (e) {} throw new Error('браузер не запустился' + (err ? ': ' + err : '')); }
  let pg = null; for (let i = 0; i < 50 && !pg; i++) { try { pg = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(t => t.type === 'page'); } catch (e) {} if (!pg) await wait(100); }
  if (!pg) { p.kill(); throw new Error('нет вкладки браузера'); }
  const c = await cdp(pg.webSocketDebuggerUrl); await c.send('Page.enable');
  const s = {id, o, p, dir, c, head, browser: B.name, pid: p.pid}; BR.set(o + '|' + id, s);
  const nm = id.split('|').pop();
  c.ws.addEventListener('close', () => { if (!s.end && !s.dead) s.dead = 'окно браузера сессии «' + nm + '» закрыто'; });
  p.on('exit', () => { c.close(); if (!s.end) s.dead = 'браузер сессии «' + nm + '» закрыт (процесс ' + s.pid + ' завершён)'; fs.rm(dir, {recursive: true, force: true}).catch(() => {}); });
  return s;
}
const brEnd = async s => { s.end = true; try { await s.c.send('Browser.close', {}, 3000); } catch (e) {} try { s.p.kill(); } catch (e) {} };
// ---------- браузер для агентов в DMM Helper (запрос 44, решение 1): Chromium, собранный проектом Termux под Android (bionic), ставит сам помощник —
// пакеты Termux (chromium и зависимости) с продолжением после обрыва и проверкой sha256, распаковка потоком в свою папку (xz — busybox из Alpine);
// запуск headless_shell без экрана, управление — протоколом DevTools через канал (--remote-debugging-pipe), без порта.
// Для проверки на компьютере: DMM_TX_DIR (папка), DMM_TX_REPOS (JSON [[адрес, набор]]), DMM_UNXZ (команда распаковки xz)
const TXD = process.env.DMM_TX_DIR || path.join(os.homedir(), '.agents-helper', 'tx'), TXON = DMMAPP || !!process.env.DMM_TX_DIR;
const TXREPOS = (() => { try { return JSON.parse(process.env.DMM_TX_REPOS || ''); } catch (e) { return [['https://packages-cf.termux.dev/apt/termux-main/', 'stable'], ['https://packages-cf.termux.dev/apt/termux-x11/', 'x11']]; } })();
const TXPFX = 'data/data/com.termux/files/usr/', TXSKIP = new Set(['termux-tools', 'termux-keyring', 'termux-am', 'termux-exec', 'dash', 'bash', 'coreutils', 'dpkg', 'apt',
  'adwaita-icon-theme', 'hicolor-icon-theme', 'shared-mime-info', 'desktop-file-utils', 'gsettings-desktop-schemas', 'xkeyboard-config', 'ttf-dejavu', 'fontconfig-utils', 'update-info-dir']);
const CHR = {st: 'none', msg: '', n: 0, m: 0, mb: 0, all: 0, err: ''}; let chrP = null;
const txLog = t => { CHR.msg = t; console.log('Браузер для агентов: ' + t); };
const txRoot = () => path.join(TXD, 'usr'), txBin = () => path.join(txRoot(), 'lib', 'chromium', 'headless_shell');
// распаковка xz: busybox из Alpine (пакет busybox-static, подпись списка и sha256 — как у загрузчика musl)
async function unxzCmd() {
  if (process.env.DMM_UNXZ) return [process.env.DMM_UNXZ, ['-dc']];
  if (UNXZ) return UNXZ;
  const f = path.join(AIDIR, 'busybox');
  if (!await exists(f)) { txLog('ставлю распаковщик (busybox, Alpine Linux)…'); const {files: fl} = await alpGet('busybox-static'); const b = fl['bin/busybox.static'] || fl['bin/busybox'];
    if (!b) throw new Error('Alpine: в busybox-static нет bin/busybox.static'); await fs.mkdir(AIDIR, {recursive: true}); await fs.writeFile(f + '.new', b, {mode: 0o755}); await fs.rename(f + '.new', f); }
  const ls = await new Promise(ok => execFile(f, ['--list'], (e, o) => ok(e ? '' : String(o))));
  if (ls.split(/\s+/).includes('unxz')) return UNXZ = [f, ['unxz', '-c']];
  // в busybox нет unxz — xz из Alpine (пакеты xz и xz-libs) с загрузчиком musl, как у Claude Code (решение 7 запроса 33)
  txLog('в busybox нет unxz — ставлю xz (Alpine Linux)…'); const x = path.join(AIDIR, 'xz'), xl = path.join(AIDIR, 'xzlib');
  if (!await exists(path.join(path.dirname(os.homedir()), 'l'))) await muslGet();
  const {files: a} = await alpGet('xz'), {files: b} = await alpGet('xz-libs'), xb = a['usr/bin/xz'], lb = Object.entries(b).find(([n]) => /liblzma\.so\.5(\.[\d.]+)?$/.test(n));
  if (!xb || !lb) throw new Error('Alpine: в пакетах xz нет usr/bin/xz или liblzma');
  await fs.mkdir(xl, {recursive: true}); await fs.writeFile(path.join(xl, 'liblzma.so.5'), lb[1]); await fs.writeFile(x + '.new', xb, {mode: 0o755}); await interp(x + '.new', LDP); await fs.rename(x + '.new', x);
  return UNXZ = [x, ['-dc'], {LD_LIBRARY_PATH: xl}];
}
let UNXZ = null;
// поток в unxz → поток распакованного (ошибка распаковщика — ошибкой)
async function unxzSpawn() { const [c, a, e] = await unxzCmd(); const p = spawn(c, a, {stdio: ['pipe', 'pipe', 'pipe'], env: Object.assign({}, process.env, e || {})}); let er = ''; p.stderr.on('data', d => { er = (er + d).slice(-400); });
  p.stdin.on('error', () => {}); // распаковщик вышел раньше — ошибка придёт из done, помощник не падает
  p.done = new Promise((ok, bad) => { p.on('error', e => bad(new Error('распаковщик xz: ' + e.message))); p.on('close', k => k === 0 ? ok() : bad(new Error('распаковщик xz: код ' + k + (er ? ': ' + er.trim() : '') + (/applet not found|unknown/i.test(er) ? ' (в busybox нет unxz)' : '')))); }); return p; }
async function unxzBuf(b) { const p = await unxzSpawn(), ch = []; p.stdout.on('data', d => ch.push(d)); p.stdin.end(b); await p.done; return Buffer.concat(ch); }
// обрыв связи — повтор до 8 раз с паузой 3, 6, 12… с (не больше 60)
async function txRetry(what, f) { for (let a = 1; ; a++) { try { return await f(); } catch (e) { if (a >= 8 || e.final) throw e; const w = Math.min(60, 3 * 2 ** (a - 1)); txLog('обрыв (' + (e.message || e) + '), ' + what + ' — повтор ' + (a + 1) + ' из 8 через ' + w + ' с'); await wait(w * 1000); } } }
const txGet = (u, max) => txRetry(u.split('/').pop(), async () => { const r = await fetch(u, {signal: AbortSignal.timeout(120000)}); if (!r.ok) throw Object.assign(new Error(new URL(u).host + ': ' + r.status), {final: r.status === 404}); const b = Buffer.from(await r.arrayBuffer()); if (b.length > max) throw Object.assign(new Error('слишком большой ответ'), {final: true}); return b; });
// скачать с продолжением: часть уже в файле — запрос Range с того места; готовый — проверка sha256 целиком
async function txDl(u, to, sha, size, onMb) {
  const nm = u.split('/').pop();
  await txRetry(nm, async () => {
    let have = 0; try { have = (await fs.stat(to)).size; } catch (e) {} if (size && have === size) return; if (size && have > size) { await fs.rm(to, {force: true}); have = 0; }
    const r = await fetch(u, {headers: have ? {range: 'bytes=' + have + '-'} : {}, signal: AbortSignal.timeout(3600000)});
    if (r.status === 416 && have) return; if (r.status !== 200 && r.status !== 206) throw Object.assign(new Error(nm + ': ' + r.status), {final: r.status === 404});
    const app = r.status === 206, w = fsSync.createWriteStream(to, {flags: app ? 'a' : 'w'}); let n = app ? have : 0, we = null; w.on('error', e => { we = e; });
    const disk = () => { if (we) throw Object.assign(new Error('запись на диск: ' + we.message + (we.code === 'ENOSPC' ? ' (нет места на телефоне)' : '')), {final: true}); };
    try { for await (const c of r.body) { disk(); n += c.length; if (onMb) onMb(c.length); if (!w.write(c)) await new Promise(k => { w.once('drain', k); w.once('error', k); }); } } finally { if (!we) await new Promise(k => { w.end(k); w.once('error', k); }); } disk();
    if (size && n < size) throw new Error('пришло ' + Math.round(n / 1024) + ' из ' + Math.round(size / 1024) + ' КБ');
  });
  const h = crypto.createHash('sha256'); for await (const c of fsSync.createReadStream(to)) h.update(c);
  if (h.digest('hex') !== sha) { await fs.rm(to, {force: true}); throw Object.assign(new Error(nm + ': sha256 не совпал со списком пакетов'), {final: true}); }
}
// список пакетов Debian/Termux: имя → поля
function txPkgs(t) { const P = {}; for (const bl of t.split('\n\n')) { const m = {}; for (const l of bl.split('\n')) { if (!l || l[0] === ' ') continue; const i = l.indexOf(':'); if (i > 0) m[l.slice(0, i)] = l.slice(i + 1).trim(); } if (m.Package) P[m.Package] = m; } return P; }
// зависимости chromium по цепочке (альтернативы «a | b» — первая, что есть; пропуски — TXSKIP)
function txResolve(P, roots) {
  const prov = {}; for (const [k, m] of Object.entries(P)) for (const x of String(m.Provides || '').split(',')) { const n = x.trim().split(/[ (]/)[0]; if (n && !prov[n]) prov[n] = k; }
  const out = [], seen = new Set(), q = [...roots], miss = new Set();
  while (q.length) { const n = q.shift(); if (seen.has(n)) continue; seen.add(n); const r = P[n] ? n : prov[n]; if (!r) { miss.add(n); continue; } if (r !== n) { if (seen.has(r)) continue; seen.add(r); } out.push(r);
    for (const k of ['Pre-Depends', 'Depends']) for (const alt of String(P[r][k] || '').split(',').filter(x => x.trim())) {
      const pick = alt.split('|').map(a => a.trim().split(/[ (:]/)[0]).find(a => P[a] || prov[a]); if (!pick) { miss.add(alt.trim()); continue; } if (!TXSKIP.has(pick)) q.push(pick); } }
  return {list: out, miss: [...miss]};
}
// .deb: член data.tar.xz → поток → tar потоком в свою папку (всё из data/data/com.termux/files/usr/; абсолютные ссылки — на неё; жёсткие — копией)
async function txDeb(deb, to) {
  const fh = await fs.open(deb, 'r'); let off = 8, mem = null;
  try { const g = Buffer.alloc(8); await fh.read(g, 0, 8, 0); if (g.toString('latin1') !== '!<arch>\n') throw new Error(path.basename(deb) + ': не .deb');
    const st = await fh.stat(), h = Buffer.alloc(60);
    while (off + 60 <= st.size) { await fh.read(h, 0, 60, off); const nm = h.toString('latin1', 0, 16).trim().replace(/\/$/, ''), sz = parseInt(h.toString('latin1', 48, 58).trim(), 10);
      if (nm.startsWith('data.tar')) { if (nm !== 'data.tar.xz') throw new Error(path.basename(deb) + ': ' + nm + ' — не xz'); mem = {s: off + 60, e: off + 60 + sz - 1}; break; }
      off += 60 + sz + (sz & 1); } } finally { await fh.close(); }
  if (!mem) throw new Error(path.basename(deb) + ': нет data.tar');
  const p = await unxzSpawn(), rs = fsSync.createReadStream(deb, {start: mem.s, end: mem.e}); rs.on('error', () => p.stdin.destroy()); rs.pipe(p.stdin); p.on('close', () => rs.destroy());
  const [n] = await Promise.all([txTar(p.stdout, to), p.done]); return n;
}
async function txTar(src, to) {
  const base = path.resolve(to), hard = []; let buf = Buffer.alloc(0), n = 0, cur = null, left = 0, pad = 0, ln = null, ll = null, ext = null, extBuf = null;
  const safe = rel => { const f = path.resolve(base, rel); if (f !== base && !f.startsWith(base + path.sep)) throw new Error('пакет: путь вне папки'); return f; };
  let we = null; const disk = () => { if (we) throw new Error('запись на диск: ' + we.message + (we.code === 'ENOSPC' ? ' (нет места на телефоне)' : '')); };
  const rb = await fs.realpath(base), inside = async f => { const d = await fs.realpath(path.dirname(f)); if (d !== rb && !d.startsWith(rb + path.sep)) throw new Error('пакет: путь через ссылку вне папки'); };
  const str = (b, a, z) => { let e = a; while (e < a + z && b[e]) e++; return b.toString('utf8', a, e); };
  for await (const ch of src) { buf = buf.length ? Buffer.concat([buf, ch]) : ch;
    for (;;) {
      if (left > 0) { const k = Math.min(left, buf.length); if (!k) break; const part = buf.subarray(0, k); buf = buf.subarray(k); left -= k;
        if (cur) { disk(); if (!cur.write(part)) await new Promise(r => { cur.once('drain', r); cur.once('error', r); }); disk(); } else if (extBuf) extBuf.push(part);
        if (left) break; if (cur) { const w = cur; cur = null; await new Promise(r => { w.end(r); w.once('error', r); }); disk(); } if (extBuf) { const d = Buffer.concat(extBuf); extBuf = null;
          if (ext === 'L') ln = str(d, 0, d.length); else if (ext === 'K') ll = str(d, 0, d.length); else for (const l of d.toString('utf8').split('\n')) { const m = /^\d+ (path|linkpath)=(.*)$/.exec(l); if (m) { if (m[1] === 'path') ln = m[2]; else ll = m[2]; } } }
        continue; }
      if (pad > 0) { const k = Math.min(pad, buf.length); buf = buf.subarray(k); pad -= k; if (pad) break; continue; }
      if (buf.length < 512) break; const h = buf.subarray(0, 512); buf = buf.subarray(512); if (!h[0]) continue;
      const t = String.fromCharCode(h[156] || 48), size = parseInt(str(h, 124, 12).trim() || '0', 8) || 0, mode = parseInt(str(h, 100, 8).trim() || '644', 8);
      const pre = str(h, 345, 155); let name = ln != null ? ln : (pre ? pre + '/' : '') + str(h, 0, 100), link = ll != null ? ll : str(h, 157, 100); ln = ll = null;
      left = size; pad = Math.ceil(size / 512) * 512 - size;
      if ('LKx'.includes(t)) { ext = t; extBuf = []; if (!size) { extBuf = null; } continue; }
      name = name.replace(/^\.\//, ''); if (!name.startsWith(TXPFX)) { continue; } const rel = name.slice(TXPFX.length); if (!rel) continue; const f = safe(rel);
      if (t === '5') { await fs.mkdir(f, {recursive: true}); continue; }
      await fs.mkdir(path.dirname(f), {recursive: true}); await inside(f);
      if (t === '2') { const L = link.startsWith('/' + TXPFX) ? path.join(base, link.slice(TXPFX.length + 1)) : link; await fs.rm(f, {force: true}); await fs.symlink(L, f); n++; continue; }
      if (t === '1') { const L = link.replace(/^\.?\//, ''); if (L.startsWith(TXPFX)) hard.push([safe(L.slice(TXPFX.length)), f]); n++; continue; }
      if (t === '0' || t === '\0') { await fs.rm(f, {force: true}); cur = fsSync.createWriteStream(f, {mode: mode & 0o111 ? 0o755 : 0o644}); cur.on('error', e => { we = we || e; }); n++; if (!size) { const w = cur; cur = null; await new Promise(r => { w.end(r); w.once('error', r); }); disk(); } continue; }
    } }
  for (const [a, b] of hard) await fs.copyFile(a, b); // нет файла, на который жёсткая ссылка, — ошибка установки
  return n;
}
// поставить: списки, зависимости, скачивание всех пакетов (готовые — не заново), распаковка, пробный запуск, уборка лишнего
async function chrInstall() {
  CHR.st = 'install'; CHR.err = ''; const dd = path.join(TXD, 'debs'); await fs.mkdir(dd, {recursive: true}); await fs.rm(path.join(TXD, 'ok'), {force: true}); // полураспакованный — не готов
  const P = {};
  for (const [u, rel] of TXREPOS) { txLog('список пакетов ' + rel + '…');
    const ir = (await txGet(u + 'dists/' + rel + '/InRelease', 4e6)).toString(), sha = {}; let inS = false;
    for (const l of ir.split('\n')) { if (/^SHA256:/.test(l)) { inS = true; continue; } if (inS && !/^ /.test(l)) inS = false; if (inS) { const f = l.trim().split(/\s+/); if (f.length === 3) sha[f[2]] = f[0]; } }
    // список пакетов: репозиторий Termux теперь собирает aptly (видно 24.12.2026) — Packages.xz в нём нет, есть Packages.gz, .bz2 и без сжатия; берётся первый, какой есть
    const pb = 'main/binary-aarch64/Packages', px = ['.xz', '.gz', ''].map(e => pb + e).find(f => sha[f]);
    if (!px) throw new Error(rel + ': в InRelease нет списка пакетов ' + pb + (ir.includes('-----BEGIN PGP SIGNED MESSAGE-----') ? '' : ' (ответ сервера — не InRelease: ' + ir.slice(0, 80).replace(/\s+/g, ' ') + ')'));
    const xb = await txGet(u + 'dists/' + rel + '/' + px, 64e6); if (crypto.createHash('sha256').update(xb).digest('hex') !== sha[px]) throw new Error(rel + ': список пакетов не совпал с InRelease (sha256)');
    const m = txPkgs((px.endsWith('.xz') ? await unxzBuf(xb) : px.endsWith('.gz') ? zlib.gunzipSync(xb) : xb).toString()); for (const [k, v] of Object.entries(m)) { v._repo = u; if (!P[k]) P[k] = v; } }
  if (!P.chromium) throw new Error('в Termux нет пакета chromium');
  const {list} = txResolve(P, ['chromium']); CHR.m = list.length; CHR.all = list.reduce((a, k) => a + (+P[k].Size || 0), 0); CHR.mb = 0;
  txLog('нужно пакетов ' + list.length + ', всего ' + Math.round(CHR.all / 1048576) + ' МБ (chromium ' + P.chromium.Version + ')');
  for (let i = 0; i < list.length; i++) { const k = list[i], m = P[k]; CHR.n = i + 1; txLog('скачиваю: пакет ' + (i + 1) + ' из ' + list.length + ' — ' + k);
    await txDl(m._repo + m.Filename, path.join(dd, k + '.deb'), m.SHA256, +m.Size || 0, b => { CHR.mb += b; }); }
  const root = txRoot(); await fs.rm(root, {recursive: true, force: true}); await fs.mkdir(root, {recursive: true});
  for (let i = 0; i < list.length; i++) { CHR.n = i + 1; txLog('распаковываю: пакет ' + (i + 1) + ' из ' + list.length + ' — ' + list[i]); await txDeb(path.join(dd, list[i] + '.deb'), root); }
  txLog('пробный запуск…'); const t = await brStartTx('dmm-check', 'self', {name: 'Chromium', bin: txBin(), tx: true}); try { await t.c.send('Browser.getVersion', {}, 30000); } finally { await brEnd(t); }
  // удалось — убрать кэш и то, что браузеру точно не нужно (.so не трогаются: браузер может подгрузить их позже)
  await fs.rm(dd, {recursive: true, force: true});
  for (const d of ['include', 'share/doc', 'share/man', 'share/info', 'lib/pkgconfig', 'lib/cmake']) await fs.rm(path.join(root, d), {recursive: true, force: true});
  for (const f of await fs.readdir(path.join(root, 'lib')).catch(() => [])) if (/^python\d/.test(f) || /\.a$/.test(f)) await fs.rm(path.join(root, 'lib', f), {recursive: true, force: true});
  await fs.writeFile(path.join(TXD, 'ok'), P.chromium.Version); CHR.st = 'ready'; CHR.ver = P.chromium.Version; txLog('готов: Chromium ' + P.chromium.Version);
  if (brFails()) { cfg.brFail.n = 0; await saveCfg(); } // поставился — счётчик неудач самоустановки заново (запрос 44, решение 2)
}
const chrReady = async () => { if (CHR.st === 'ready') return true; if (chrP) return false; if (await exists(path.join(TXD, 'ok')) && await exists(txBin())) { CHR.st = 'ready'; CHR.ver = (await fs.readFile(path.join(TXD, 'ok'), 'utf8')).trim(); return true; } return false; };
// браузер для агентов есть всегда (запрос 44, решение 2): рабочий процесс сам ставит его через 30 с после запуска (DMM Helper — Chromium Termux, компьютер без своего браузера — Chrome for Testing);
// неудача — снова через 30 минут; после трёх подряд — только когда агенту нужна сессия. Счётчик — в настройках, сбрасывается удачей и новой версией помощника. DMM_BR_AUTO=0 — выключено (тесты)
const BRA_MAX = 3;
const brFails = () => { if (!cfg.brFail || cfg.brFail.v !== VERSION) cfg.brFail = {v: VERSION, n: 0}; return cfg.brFail.n; };
let BRT = null; const brLater = () => { clearTimeout(BRT); BRT = setTimeout(brAuto, 30 * 60000); BRT.unref(); }; // одна следующая попытка самоустановки (и после «Поставить сейчас»)
async function brAuto() {
  if (process.env.DMM_BR_AUTO === '0') return; brFails();
  if (TXON && await chrReady()) { if (cfg.brFail.n) { cfg.brFail.n = 0; await saveCfg(); } return; } // уже стоит (в том числе поставлен по запросу агента)
  if (brFails() >= BRA_MAX) return;
  let ok = false;
  try {
    if (TXON) { if (DMMAPP && APKV < 5) return; if (await chrReady()) ok = true;
      else { if (!chrP) chrP = chrInstall().catch(e => { CHR.st = 'error'; CHR.err = String((e && e.message) || e); txLog('ошибка: ' + CHR.err); }).finally(() => { chrP = null; }); await chrP; ok = CHR.st === 'ready'; } }
    else { if (TERMUX || !CFT_PF) return; const L = await brList(), f = L[0]; if (f && (f.name !== 'Chrome for Testing' || await exists(f.bin))) return; await brBin(''); ok = true; }
  } catch (e) { console.log('Браузер для агентов не поставился: ' + ((e && e.message) || e)); }
  if (ok) { if (cfg.brFail.n) { cfg.brFail.n = 0; await saveCfg(); } return; }
  cfg.brFail.n++; await saveCfg(); if (cfg.brFail.n < BRA_MAX) brLater();
}
// браузер для сессии: готов — он; нет — установка в фоне, агенту — понятный ответ
async function chrBin() {
  if (DMMAPP && APKV < 5) throw new Error('браузер для агентов нужен DMM Helper сборки 5 или новее: обновите DMM Helper');
  if (await chrReady()) return {name: 'Chromium', bin: txBin(), tx: true};
  if (!chrP) chrP = chrInstall().catch(e => { CHR.st = 'error'; CHR.err = String((e && e.message) || e); txLog('ошибка: ' + CHR.err); }).finally(() => { chrP = null; });
  throw new Error('браузер для агентов ставится в фоне (' + (CHR.m ? 'пакет ' + CHR.n + ' из ' + CHR.m + ', ' + Math.round(CHR.mb / 1048576) + ' из ' + Math.round(CHR.all / 1048576) + ' МБ' : CHR.msg || 'начало') + '); ход — в окне помощника. Повторите через несколько минут');
}
// DevTools через канал: сообщения JSON, каждое — с нулевым байтом в конце; команды вкладки — с sessionId
function cdpPipe(p) {
  const c = {n: 0, cb: new Map(), ev: new Map(), sid: ''}; let buf = '';
  p.stdio[4].on('data', d => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\0')) >= 0) { const m = buf.slice(0, i); buf = buf.slice(i + 1); let j; try { j = JSON.parse(m); } catch (e) { continue; }
    if (j.id) { const f = c.cb.get(j.id); if (f) { c.cb.delete(j.id); j.error ? f.bad(new Error(j.error.message)) : f.ok(j.result); } } else (c.ev.get(j.method) || []).forEach(f => f(j.params)); } });
  const end = () => { if (c.closed) return; c.closed = true; c.cb.forEach(f => f.bad(new Error('браузер закрыт'))); c.cb.clear(); (c.onclose || (() => {}))(); };
  p.stdio[4].on('close', end); p.stdio[4].on('error', end); p.stdio[3].on('error', () => {});
  c.raw = (method, params = {}, t = 30000, sessionId) => new Promise((ok, bad) => { if (c.closed) return bad(new Error('браузер закрыт')); const id = ++c.n; c.cb.set(id, {ok, bad});
    p.stdio[3].write(JSON.stringify(sessionId ? {id, method, params, sessionId} : {id, method, params}) + '\0');
    setTimeout(() => { if (c.cb.has(id)) { c.cb.delete(id); bad(new Error('браузер не ответил')); } }, t); });
  c.send = (method, params = {}, t = 30000) => c.raw(method, params, t, /^(Browser|Target)\./.test(method) ? '' : c.sid);
  c.close = () => { try { p.stdio[3].end(); } catch (e) {} };
  return c;
}
async function brStartTx(id, o, B) {
  const dir = path.join(BR_DIR, crypto.createHash('sha1').update(o + '|' + id).digest('hex').slice(0, 16)), root = txRoot(), tmp = path.join(dir, 'tmp');
  await fs.rm(dir, {recursive: true, force: true}); await fs.mkdir(tmp, {recursive: true});
  const fc = path.join(dir, 'fonts.conf'); await fs.writeFile(fc, '<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>/system/fonts</dir><dir>/product/fonts</dir>' + (DMMAPP ? '' : '<dir>/usr/share/fonts</dir>') + '<cachedir>' + path.join(dir, 'fc') + '</cachedir></fontconfig>');
  const env = Object.assign({}, process.env, {LD_LIBRARY_PATH: path.join(root, 'lib') + ':' + path.dirname(B.bin), PREFIX: root, HOME: dir, TMPDIR: tmp, FONTCONFIG_FILE: fc});
  const p = spawn(B.bin, ['--remote-debugging-pipe', '--user-data-dir=' + path.join(dir, 'prof'), '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run', '--lang=ru-RU', '--window-size=1280,800', 'about:blank'],
    {env, cwd: dir, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']});
  let err = ''; p.on('error', e => { err = e.message; });
  const c = cdpPipe(p); let pg = null;
  for (let i = 0; i < 300 && !pg && !err && p.exitCode == null && !c.closed; i++) { try { pg = ((await c.send('Target.getTargets', {}, 2000)).targetInfos || []).find(t => t.type === 'page'); } catch (e) {} if (!pg) await wait(100); }
  if (!pg) { try { p.kill(); } catch (e) {} fs.rm(dir, {recursive: true, force: true}).catch(() => {}); throw new Error('браузер не запустился' + (err ? ': ' + err : p.exitCode != null ? ': код выхода ' + p.exitCode + (p.exitCode > 128 ? ' (сигнал ' + (p.exitCode - 128) + ')' : '') : '')); }
  try { c.sid = (await c.send('Target.attachToTarget', {targetId: pg.targetId, flatten: true})).sessionId; await c.send('Page.enable'); } catch (e) { try { p.kill(); } catch (x) {} throw new Error('браузер не подключился: ' + e.message); }
  await c.send('Page.bringToFront').catch(() => {}); await c.send('Emulation.setFocusEmulationEnabled', {enabled: true}).catch(() => {}); // без окна страница иначе не получает клавиши
  const s = {id, o, p, dir, c, head: true, browser: B.name, pid: p.pid}, nm = id.split('|').pop();
  if (o !== 'self') BR.set(o + '|' + id, s);
  c.onclose = () => { if (!s.end && !s.dead) s.dead = 'браузер сессии «' + nm + '» закрыт'; };
  p.on('exit', () => { c.close(); if (!s.end) s.dead = 'браузер сессии «' + nm + '» закрыт (процесс ' + s.pid + ' завершён)'; fs.rm(dir, {recursive: true, force: true}).catch(() => {}); });
  return s;
}
const brEval = async (s, expr) => { const r = await s.c.send('Runtime.evaluate', {expression: expr, awaitPromise: true, returnByValue: true}, 60000);
  if (r.exceptionDetails) throw new Error(((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text || 'ошибка скрипта').split('\n')[0]); return (r.result || {}).value; };
// проверки помощника — в своём мире страницы: его переменные и обработчики странице не видны
async function brIso(s, expr) {
  for (let k = 0; ; k++) {
    if (!s.ctx) { const t = await s.c.send('Page.getFrameTree'); s.ctx = (await s.c.send('Page.createIsolatedWorld', {frameId: t.frameTree.frame.id, worldName: 'dmm'})).executionContextId; }
    try { const r = await s.c.send('Runtime.evaluate', {expression: expr, contextId: s.ctx, awaitPromise: true, returnByValue: true}, 60000);
      if (r.exceptionDetails) throw new Error(((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text || 'ошибка').split('\n')[0]); return (r.result || {}).value; }
    catch (e) { s.ctx = 0; if (k || !/context/i.test(e.message)) throw e; }
  }
}
const brReady = async (s, ms = 15000) => { const t = Date.now() + ms; await wait(150); while (Date.now() < t) { try { if (await brIso(s, 'document.readyState') === 'complete') return; } catch (e) {} await wait(150); } };
const brPage = async s => brIso(s, '({url:location.href,title:document.title})');

// ---------- ввод как у человека: курсор по кривой с переменной скоростью, нажатие и отпускание с паузой, ввод по одной клавише, прокрутка колесом
const rnd = (a, b) => a + Math.random() * (b - a);
const gss = () => { let u = 0; while (!u) u = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random()); };
// путь курсора [[x, y, пауза мс]]: кривая Безье со случайным изгибом, разгон и торможение (минимальный рывок), время — по закону Фиттса
function trail(x0, y0, x1, y1, w) {
  const dx = x1 - x0, dy = y1 - y0, d = Math.hypot(dx, dy); if (d < 0.5) return [];
  const T = (80 + 140 * Math.log2(d / Math.max(w || 20, 4) + 1)) * rnd(0.85, 1.2), n = Math.max(4, Math.round(T / rnd(8, 12)));
  const px = -dy / d, py = dx / d, b = Math.min(d * rnd(0.04, 0.22), 120) * (Math.random() < 0.5 ? -1 : 1), a1 = rnd(0.2, 0.4), a2 = rnd(0.6, 0.8);
  const c1 = [x0 + dx * a1 + px * b * rnd(0.5, 1.2), y0 + dy * a1 + py * b * rnd(0.5, 1.2)], c2 = [x0 + dx * a2 + px * b * rnd(0.3, 0.9), y0 + dy * a2 + py * b * rnd(0.3, 0.9)], out = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = t * t * t * (10 - 15 * t + 6 * t * t), m = 1 - u, j = i < n ? 0.35 : 0;
    out.push([m * m * m * x0 + 3 * m * m * u * c1[0] + 3 * m * u * u * c2[0] + u * u * u * x1 + gss() * j, m * m * m * y0 + 3 * m * m * u * c1[1] + 3 * m * u * u * c2[1] + u * u * u * y1 + gss() * j, Math.max(4, T / n * rnd(0.7, 1.3))]);
  }
  return out;
}
// к цели — иногда с перелётом и поправкой, как рукой
const reach = (x0, y0, x1, y1, w) => { const d = Math.hypot(x1 - x0, y1 - y0);
  if (d > 250 && Math.random() < 0.35) { const k = rnd(0.03, 0.07), ox = x1 + (x1 - x0) * k + gss() * 3, oy = y1 + (y1 - y0) * k + gss() * 3; return trail(x0, y0, ox, oy, w).concat(trail(ox, oy, x1, y1, w)); }
  return trail(x0, y0, x1, y1, w); };
// пауза перед следующей клавишей: обычно 60–250 мс, после пробела и знаков дольше, иногда раздумье
const gap = ch => Math.min(900, Math.max(35, Math.exp(Math.log(115) + gss() * 0.35))) + (/[\s.,!?;:]/.test(ch) ? rnd(40, 160) : 0) + (Math.random() < 0.05 ? rnd(250, 700) : 0);
// клавиши: физическая клавиша (code), код Windows (vk), код macOS (mk), с Shift (sh); русские буквы — на своих местах (ЙЦУКЕН)
const KEYC = {};
{ const MK = {A: 0, S: 1, D: 2, F: 3, H: 4, G: 5, Z: 6, X: 7, C: 8, V: 9, B: 11, Q: 12, W: 13, E: 14, R: 15, Y: 16, T: 17, 1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23, Equal: 24, 9: 25, 7: 26, Minus: 27, 8: 28, 0: 29,
    BracketRight: 30, O: 31, U: 32, BracketLeft: 33, I: 34, P: 35, L: 37, J: 38, Quote: 39, K: 40, Semicolon: 41, Backslash: 42, Comma: 43, Slash: 44, N: 45, M: 46, Period: 47, Backquote: 50};
  const put = (ch, code, vk, mk, sh) => { if (!(ch in KEYC)) KEYC[ch] = {code, vk, mk, sh: !!sh}; };
  for (let i = 0; i < 26; i++) { const L = String.fromCharCode(65 + i); put(L.toLowerCase(), 'Key' + L, 65 + i, MK[L]); put(L, 'Key' + L, 65 + i, MK[L], 1); }
  '1234567890'.split('').forEach((d, i) => { put(d, 'Digit' + d, 48 + +d, MK[d]); put('!@#$%^&*()'[i], 'Digit' + d, 48 + +d, MK[d], 1); });
  [['Backquote', 192, '`~'], ['Minus', 189, '-_'], ['Equal', 187, '=+'], ['BracketLeft', 219, '[{'], ['BracketRight', 221, ']}'], ['Backslash', 220, '\\|'], ['Semicolon', 186, ';:'], ['Quote', 222, '\'"'], ['Comma', 188, ',<'], ['Period', 190, '.>'], ['Slash', 191, '/?']]
    .forEach(([c, v, p]) => { put(p[0], c, v, MK[c]); put(p[1], c, v, MK[c], 1); });
  'KeyQй KeyWц KeyEу KeyRк KeyTе KeyYн KeyUг KeyIш KeyOщ KeyPз BracketLeftх BracketRightъ KeyAф KeySы KeyDв KeyFа KeyGп KeyHр KeyJо KeyKл KeyLд Semicolonж Quoteэ KeyZя KeyXч KeyCс KeyVм KeyBи KeyNт KeyMь Commaб Periodю Backquoteё'
    .split(' ').forEach(x => { const c = x.slice(0, -1), l = x.slice(-1), k = Object.values(KEYC).find(v => v.code === c); put(l, c, k.vk, k.mk); put(l.toUpperCase(), c, k.vk, k.mk, 1); });
  put(' ', 'Space', 32, 49); }
const KEYS = {Enter: {code: 'Enter', vk: 13, mk: 36, xk: 0xff0d, text: '\r'}, Tab: {code: 'Tab', vk: 9, mk: 48, xk: 0xff09}, Escape: {code: 'Escape', vk: 27, mk: 53, xk: 0xff1b}, Backspace: {code: 'Backspace', vk: 8, mk: 51, xk: 0xff08},
  Delete: {code: 'Delete', vk: 46, mk: 117, xk: 0xffff, ext: 1}, Space: {key: ' ', code: 'Space', vk: 32, mk: 49, xk: 0x20, text: ' '}, ArrowLeft: {code: 'ArrowLeft', vk: 37, mk: 123, xk: 0xff51, ext: 1},
  ArrowUp: {code: 'ArrowUp', vk: 38, mk: 126, xk: 0xff52, ext: 1}, ArrowRight: {code: 'ArrowRight', vk: 39, mk: 124, xk: 0xff53, ext: 1}, ArrowDown: {code: 'ArrowDown', vk: 40, mk: 125, xk: 0xff54, ext: 1},
  Shift: {code: 'ShiftLeft', vk: 16, wv: 0xa0, mk: 56, xk: 0xffe1, m: 8}, Control: {code: 'ControlLeft', vk: 17, wv: 0xa2, mk: 59, xk: 0xffe3, m: 2}, Meta: {code: 'MetaLeft', vk: 91, mk: 55, xk: 0xffeb, m: 4}};
const MODK = MAC ? 'Meta' : 'Control';

// ввод «браузер»: события мыши и клавиатуры через протокол DevTools; координаты — пиксели видимой части страницы
function cdpDev(s) {
  let mods = 0;
  const M = (type, o) => s.c.send('Input.dispatchMouseEvent', Object.assign({type, x: s.mx, y: s.my, modifiers: mods}, o));
  const K = (type, key, k, o) => s.c.send('Input.dispatchKeyEvent', Object.assign({type, key, code: k.code || '', windowsVirtualKeyCode: k.vk || 0, nativeVirtualKeyCode: k.vk || 0, modifiers: mods}, o));
  const D = {
    async go(x, y, w) {
      if (s.mx == null) { const v = await brIso(s, '[innerWidth,innerHeight]'); s.mx = v[0] * rnd(0.3, 0.7); s.my = v[1] * rnd(0.3, 0.7); }
      for (const [px, py, dt] of reach(s.mx, s.my, x, y, w)) { await wait(dt); s.mx = px; s.my = py; await M('mouseMoved', {button: 'none', buttons: 0}); } },
    btn: d => M(d ? 'mousePressed' : 'mouseReleased', {button: 'left', buttons: d ? 1 : 0, clickCount: 1}),
    wheel: n => M('mouseWheel', {deltaX: 0, deltaY: 100 * n}),
    async key(name, d) { const k = KEYS[name];
      if (k.m) { if (d) mods |= k.m; else mods &= ~k.m; await K(d ? 'rawKeyDown' : 'keyUp', name, k); return; }
      await K(d ? (k.text ? 'keyDown' : 'rawKeyDown') : 'keyUp', k.key || name, k, d && k.text ? {text: k.text, unmodifiedText: k.text} : {}); },
    async char(ch) { const k = KEYC[ch] || {}, sh = k.sh && !(mods & 8);
      if (sh) { await D.key('Shift', 1); await wait(rnd(25, 70)); }
      const cmd = mods & 6; // с Ctrl или Cmd — сочетание, не текст
      await K(cmd ? 'rawKeyDown' : 'keyDown', ch, k, cmd ? (MAC && ch === 'a' ? {commands: ['selectAll']} : {}) : {text: ch, unmodifiedText: ch});
      await wait(rnd(40, 110)); await K('keyUp', ch, k);
      if (sh) { await wait(rnd(10, 45)); await D.key('Shift', 0); } },
    done() {}
  };
  return D;
}

// ввод «система»: настоящие курсор и клавиатура устройства — Linux X11 (XTEST), Windows (SendInput), macOS (CGEvent); Android — касания пальцем (служба специальных возможностей).
// Окно сессии — на передний план; действия всех сессий — по очереди; курсор доводится до точки по движению мыши на самой странице
let OSX = null, osQ = Promise.resolve();
const osLock = fn => { const r = osQ.then(fn, fn); osQ = r.catch(() => {}); return r; };
const osIn = async () => OSX && !OSX.dead ? OSX : (OSX = await (TERMUX ? andIn() : WIN ? winIn() : MAC ? macIn() : x11In()));
const track = s => brIso(s, '(()=>{const t=window.__t||(window.__t={n:0});if(!t.on){t.on=1;addEventListener("mousemove",e=>{t.x=e.clientX;t.y=e.clientY;t.n++},true)}return {x:t.x,y:t.y,n:t.n}})()');
function osDev(s, X) {
  const os2 = (x, y) => [s.cal.ox + x * s.cal.f, s.cal.oy + y * s.cal.f];
  const D = {
    async go(x, y, w) {
      const t0 = await track(s), [tx, ty] = os2(x, y), p = await X.pos(); let pts = reach(p[0], p[1], tx, ty, (w || 20) * s.cal.f);
      if (!pts.length) pts = trail(p[0], p[1], p[0] + 2, p[1] + 1, 4).concat(trail(p[0] + 2, p[1] + 1, tx, ty, 4)); // уже на месте — рука всё равно чуть дрогнет
      await X.path(pts);
      for (let k = 0; ; k++) {
        await wait(60); const m = await track(s);
        if (!m || m.n === t0.n) throw new Error('курсор не попадает в окно сессии: окно закрыто другим окном или свёрнуто');
        const ex = x - m.x, ey = y - m.y; if (Math.abs(ex) <= 1.5 && Math.abs(ey) <= 1.5) return;
        if (k > 3) throw new Error('курсор не встаёт на точку элемента');
        s.cal.ox += ex * s.cal.f; s.cal.oy += ey * s.cal.f; const q = await X.pos(); t0.n = m.n;
        await X.path(trail(q[0], q[1], q[0] + ex * s.cal.f, q[1] + ey * s.cal.f, 4));
      } },
    btn: d => X.btn(d), wheel: n => X.wheel(n), key: (name, d) => X.key(KEYS[name], d), char: ch => X.char(ch), done: () => X.done()
  };
  return D;
}
async function osFront(s, X) {
  await s.c.send('Page.bringToFront'); if (WIN || MAC) await X.front(s.p.pid);
  for (let i = 0; i < 10 && !(await brIso(s, 'document.hasFocus()')); i++) await wait(100);
  const v = await brIso(s, '({sx:screenX,sy:screenY,ow:outerWidth,iw:innerWidth,oh:outerHeight,ih:innerHeight,r:devicePixelRatio})');
  if (s.cal && s.cal.sx === v.sx && s.cal.sy === v.sy && s.cal.r === v.r) return; // окно не двигали — прежняя привязка
  const f = MAC ? 1 : v.r, bx = Math.max(0, (v.ow - v.iw) / 2), top = Math.max(0, v.oh - v.ih - bx);
  s.cal = {sx: v.sx, sy: v.sy, r: v.r, f, ox: (v.sx + bx) * f, oy: (v.sy + top) * f};
}
// процесс с командами по строкам: команда → строка ответа («!» — ошибка); первая строка — готовность
function lineProc(cmd, args, name) {
  const p = spawn(cmd, args, {stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true}), q = [], X = {dead: false}; let buf = '', err = '';
  const fail = e => { X.dead = true; q.splice(0).forEach(w => w.bad(new Error(name + ': ' + ((err.trim().split('\n').pop() || '') || e)))); };
  p.stdout.setEncoding('utf8'); p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); const w = q.shift(); if (w) l[0] === '!' ? w.bad(new Error(l.slice(1))) : w.ok(l); } });
  p.stderr.on('data', d => { err = (err + d).slice(-2000); }); p.on('exit', () => fail('процесс завершился')); p.on('error', e => fail(e.message));
  X.ready = new Promise((ok, bad) => q.push({ok, bad: e => { try { p.kill(); } catch (x) {} bad(e); }})); // не готов (нет разрешения) — процесс не нужен
  X.cmd = l => new Promise((ok, bad) => { if (X.dead) return bad(new Error(name + ' не работает')); q.push({ok, bad}); p.stdin.write(l + '\n'); });
  process.on('exit', () => { try { p.kill(); } catch (e) {} });
  return X;
}
const pathCmd = pts => 'path ' + pts.map(([x, y, t]) => Math.round(x) + ' ' + Math.round(y) + ' ' + Math.round(t)).join(' ');
// Windows: SendInput из PowerShell (C#), координаты — физические пиксели; раскладка — та, что у окна на переднем плане
const WIN_CS = `using System; using System.Runtime.InteropServices; using System.Threading;
public static class DmmIn {
  [StructLayout(LayoutKind.Sequential)] public struct MI { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] public struct KI { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] public struct UN { [FieldOffset(0)] public MI mi; [FieldOffset(0)] public KI ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INP { public uint type; public UN u; }
  [StructLayout(LayoutKind.Sequential)] public struct PT { public int x; public int y; }
  public delegate bool EWP(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INP[] a, int sz);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out PT p);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern short VkKeyScanExW(char c, IntPtr hkl);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyExW(uint c, uint t, IntPtr hkl);
  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint t);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowTextLengthW(IntPtr h);
  [DllImport("user32.dll")] static extern bool EnumWindows(EWP f, IntPtr l);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("user32.dll")] static extern short GetKeyState(int vk);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint p);
  static Random R = new Random();
  public static void Init() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { } timeBeginPeriod(1); }
  static void Put(INP i) { SendInput(1, new INP[] { i }, Marshal.SizeOf(typeof(INP))); }
  static void Mouse(uint f, int x, int y, int d) { INP i = new INP(); i.type = 0; i.u.mi.dx = x; i.u.mi.dy = y; i.u.mi.data = unchecked((uint)d); i.u.mi.flags = f; Put(i); }
  static IntPtr Hkl() { uint p; return GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), out p)); }
  static void Key(int vk, bool down, bool ext) { INP i = new INP(); i.type = 1; i.u.ki.vk = (ushort)vk; i.u.ki.scan = (ushort)MapVirtualKeyExW((uint)vk, 0, Hkl()); i.u.ki.flags = (down ? 0u : 2u) | (ext ? 1u : 0u); Put(i); }
  static void Uni(int c, bool down) { INP i = new INP(); i.type = 1; i.u.ki.scan = (ushort)c; i.u.ki.flags = 4u | (down ? 0u : 2u); Put(i); }
  static void Move(int x, int y) { int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    Mouse(0x0001 | 0x4000 | 0x8000, (int)Math.Round((x - vx) * 65535.0 / Math.Max(1, vw - 1)), (int)Math.Round((y - vy) * 65535.0 / Math.Max(1, vh - 1)), 0); }
  static void Sl(int a, int b) { Thread.Sleep(R.Next(a, b)); }
  public static string Do(string l) {
    string[] a = l.Split(' ');
    switch (a[0]) {
      case "pos": { PT p; GetCursorPos(out p); return p.x + " " + p.y; }
      case "path": for (int j = 1; j + 2 < a.Length; j += 3) { Thread.Sleep(int.Parse(a[j + 2])); Move(int.Parse(a[j]), int.Parse(a[j + 1])); } return "ok";
      case "btn": Mouse(a[1] == "1" ? 0x0002u : 0x0004u, 0, 0, 0); return "ok";
      case "wheel": Mouse(0x0800, 0, 0, int.Parse(a[1])); return "ok";
      case "key": Key(int.Parse(a[1]), a[2] == "1", a[3] == "1"); return "ok";
      case "char": {
        int c = int.Parse(a[1]); short v = c > 0xffff ? (short)-1 : VkKeyScanExW((char)c, Hkl());
        if (v == -1) { foreach (char u in char.ConvertFromUtf32(c)) { Uni(u, true); Sl(40, 100); Uni(u, false); } return "ok"; }
        int sh = (v >> 8) & 0xff, vk = v & 0xff; bool S = ((sh & 1) != 0) ^ (char.IsLetter((char)c) && (GetKeyState(0x14) & 1) != 0);
        if (S) { Key(0xA0, true, false); Sl(25, 70); } if ((sh & 2) != 0) Key(0xA2, true, false); if ((sh & 4) != 0) Key(0xA4, true, false);
        Key(vk, true, false); Sl(40, 110); Key(vk, false, false);
        if ((sh & 4) != 0) Key(0xA4, false, false); if ((sh & 2) != 0) Key(0xA2, false, false); if (S) { Sl(10, 45); Key(0xA0, false, false); } return "ok"; }
      case "front": {
        uint pid = uint.Parse(a[1]); IntPtr w = IntPtr.Zero;
        EnumWindows(delegate (IntPtr h, IntPtr x) { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h) && GetWindowTextLengthW(h) > 0) { w = h; return false; } return true; }, IntPtr.Zero);
        if (w == IntPtr.Zero) return "!окно браузера не найдено";
        if (IsIconic(w)) ShowWindow(w, 9);
        IntPtr f = GetForegroundWindow();
        if (f != w) { uint p; uint t = GetWindowThreadProcessId(f, out p), me = GetCurrentThreadId(); AttachThreadInput(me, t, true); BringWindowToTop(w); SetForegroundWindow(w); AttachThreadInput(me, t, false); }
        Thread.Sleep(150); return GetForegroundWindow() == w ? "ok" : "!окно браузера не выходит на передний план"; }
    }
    return "!неизвестная команда";
  }
}`;
async function winIn() {
  const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8\nAdd-Type -TypeDefinition @'\n" + WIN_CS + "\n'@\n[DmmIn]::Init()\n[Console]::Out.WriteLine('ready')\n" +
    "while(($l=[Console]::In.ReadLine()) -ne $null){ try{ $r=[DmmIn]::Do($l) }catch{ $r='!'+$_.Exception.Message }; [Console]::Out.WriteLine($r); [Console]::Out.Flush() }";
  const L = lineProc('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], 'системный ввод Windows');
  await L.ready;
  return Object.assign(L, {pos: async () => (await L.cmd('pos')).split(' ').map(Number), path: pts => pts.length ? L.cmd(pathCmd(pts)) : null, btn: d => L.cmd('btn ' + (d ? 1 : 0)), wheel: n => L.cmd('wheel ' + (-120 * n)),
    key: (k, d) => L.cmd('key ' + (k.wv || k.vk) + ' ' + (d ? 1 : 0) + ' ' + (k.ext ? 1 : 0)), char: ch => L.cmd('char ' + ch.codePointAt(0)), front: pid => L.cmd('front ' + pid), done() {}});
}
// macOS: события CGEvent из JavaScript for Automation; нужно разрешение «Универсальный доступ»
const MAC_JS = `ObjC.import('Cocoa'); ObjC.import('ApplicationServices');
const out = t => $.NSFileHandle.fileHandleWithStandardOutput.writeData($(t + '\\n').dataUsingEncoding(4));
const src = $.CGEventSourceCreate(1), post = e => $.CGEventPost(0, e), nap = ms => $.NSThread.sleepForTimeInterval(ms / 1000), here = () => $.CGEventGetLocation($.CGEventCreate(src));
let held = false;
const act = a => { switch (a[0]) {
  case 'pos': { const p = here(); return Math.round(p.x) + ' ' + Math.round(p.y); }
  case 'path': for (let j = 1; j + 2 < a.length; j += 3) { nap(+a[j + 2]); post($.CGEventCreateMouseEvent(src, held ? 6 : 5, {x: +a[j], y: +a[j + 1]}, 0)); } return 'ok';
  case 'btn': { held = a[1] === '1'; const e = $.CGEventCreateMouseEvent(src, held ? 1 : 2, here(), 0); $.CGEventSetIntegerValueField(e, 1, 1); post(e); return 'ok'; }
  case 'wheel': post($.CGEventCreateScrollWheelEvent2(src, 1, 1, -(+a[1]), 0, 0)); return 'ok';
  case 'key': { const e = $.CGEventCreateKeyboardEvent(src, +a[1], a[2] === '1'); $.CGEventSetFlags(e, +a[3]); post(e); return 'ok'; }
  case 'char': { const u = a[1].split(',').map(Number); for (const d of [true, false]) { const e = $.CGEventCreateKeyboardEvent(src, +a[2], d); $.CGEventSetFlags(e, +a[3]); $.CGEventKeyboardSetUnicodeString(e, u.length, u); post(e); if (d) nap(40 + Math.random() * 70); } return 'ok'; }
  case 'front': { const p = $.NSRunningApplication.runningApplicationWithProcessIdentifier(+a[1]); if (!p || (p.isNil && p.isNil())) return '!окно браузера не найдено'; p.activateWithOptions(3); nap(250); return p.active ? 'ok' : '!окно браузера не выходит на передний план'; }
} return '!неизвестная команда'; };
out($.AXIsProcessTrustedWithOptions($({AXTrustedCheckOptionPrompt: true})) ? 'ready' : '!нет разрешения «Универсальный доступ»: Системные настройки → Конфиденциальность и безопасность → Универсальный доступ — включите помощника');
const inp = $.NSFileHandle.fileHandleWithStandardInput; let buf = '';
for (;;) { const d = inp.availableData; if (!d.length) break; buf += $.NSString.alloc.initWithDataEncoding(d, 4).js; let i;
  while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let r; try { r = act(l.split(' ')); } catch (e) { r = '!' + e.message; } out(r); } }`;
async function macIn() {
  const L = lineProc('osascript', ['-l', 'JavaScript', '-e', MAC_JS], 'системный ввод macOS'); await L.ready;
  const flg = () => (L.mods || 0);
  return Object.assign(L, {pos: async () => (await L.cmd('pos')).split(' ').map(Number), path: pts => pts.length ? L.cmd(pathCmd(pts)) : null, btn: d => L.cmd('btn ' + (d ? 1 : 0)), wheel: n => L.cmd('wheel ' + n),
    key: (k, d) => { if (k.m) L.mods = d ? flg() | {8: 0x20000, 2: 0x40000, 4: 0x100000}[k.m] : flg() & ~{8: 0x20000, 2: 0x40000, 4: 0x100000}[k.m]; return L.cmd('key ' + k.mk + ' ' + (d ? 1 : 0) + ' ' + flg()); },
    async char(ch) { const k = KEYC[ch] || {mk: 0}, sh = k.sh && !(flg() & 0x20000);
      if (sh) { await this.key(KEYS.Shift, 1); await wait(rnd(25, 70)); }
      await L.cmd('char ' + Array.from({length: ch.length}, (_, i) => ch.charCodeAt(i)).join(',') + ' ' + k.mk + ' ' + flg());
      if (sh) { await wait(rnd(10, 45)); await this.key(KEYS.Shift, 0); } },
    front: pid => L.cmd('front ' + pid), done() {}});
}
// Linux: X11, расширение XTEST — события сервера X, как от мыши и клавиатуры; символа нет на раскладке — временно на свободную клавишу
const XCYR = 'ђѓёєѕіїјљњћќґўџ№ЂЃЁЄЅІЇЈЉЊЋЌҐЎЏюабцдефгхийклмнопярстужвьызшэщчъЮАБЦДЕФГХИЙКЛМНОПЯРСТУЖВЬЫЗШЭЩЧЪ';
const xsym = ch => { const c = ch.codePointAt(0); if (ch === '\n') return 0xff0d; if (ch === '\t') return 0xff09; if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff)) return c; const i = XCYR.indexOf(ch); return i >= 0 ? 0x6a1 + i : 0x1000000 + c; };
async function x11In() {
  const m = String(process.env.DISPLAY || '').match(/^([^:]*):(\d+)(?:\.\d+)?$/);
  if (!m) throw new Error('системный ввод: нет экрана X11' + (process.env.WAYLAND_DISPLAY ? ' (Wayland не даёт программам управлять вводом)' : '') + ' — выберите ввод «браузер»');
  const host = m[1] === 'unix' ? '' : m[1], dn = m[2], X = {dead: false};
  const so = await new Promise((ok, bad) => { const c = host ? net.connect(6000 + +dn, host) : net.connect('/tmp/.X11-unix/X' + dn); c.once('connect', () => ok(c)); c.once('error', e => bad(new Error('системный ввод: нет связи с экраном X11: ' + e.message))); });
  let an = Buffer.alloc(0), ad = Buffer.alloc(0);
  try { const b = await fs.readFile(process.env.XAUTHORITY || path.join(os.homedir(), '.Xauthority')); let p = 0; const rd = () => { const n = b.readUInt16BE(p), v = b.subarray(p + 2, p + 2 + n); p += 2 + n; return v; };
    while (p + 2 <= b.length) { p += 2; rd(); const num = rd().toString(), nm = rd(), data = rd(); if ((num === dn || !num) && nm.toString() === 'MIT-MAGIC-COOKIE-1') { an = nm; ad = data; break; } } } catch (e) {}
  const pad = n => (4 - n % 4) % 4, q = new Map(); let buf = Buffer.alloc(0), seq = 0, setup = null;
  const hello = new Promise((ok, bad) => { setup = {ok, bad}; });
  so.on('data', d => { buf = Buffer.concat([buf, d]);
    if (setup) { if (buf.length < 8) return; const L = 8 + 4 * buf.readUInt16LE(6); if (buf.length < L) return; const r = buf.subarray(0, L), w = setup; buf = buf.subarray(L); setup = null;
      if (r[0] === 1) w.ok(r); else w.bad(new Error('системный ввод: экран X11 не пускает' + (r[0] === 0 ? ': ' + r.toString('latin1', 8, 8 + r[1]) : ''))); }
    while (!setup && buf.length >= 32) { const t = buf[0] & 0x7f, L = t === 1 ? 32 + 4 * buf.readUInt32LE(4) : 32; if (buf.length < L) break; const r = buf.subarray(0, L); buf = buf.subarray(L);
      if (t <= 1) { const w = q.get(r.readUInt16LE(2)); if (w) { q.delete(r.readUInt16LE(2)); t ? w.ok(r) : w.bad(new Error('X11: ошибка ' + r[1])); } } } });
  const end = () => { X.dead = true; if (setup) setup.bad(new Error('системный ввод: экран X11 закрыл связь')); q.forEach(w => w.bad(new Error('системный ввод: связь с экраном X11 прервалась'))); q.clear(); };
  so.on('close', end); so.on('error', end);
  { const h = Buffer.alloc(12 + an.length + pad(an.length) + ad.length + pad(ad.length)); h.write('l', 0, 'latin1'); h.writeUInt16LE(11, 2); h.writeUInt16LE(an.length, 6); h.writeUInt16LE(ad.length, 8); an.copy(h, 12); ad.copy(h, 12 + an.length + pad(an.length)); so.write(h); }
  const S = await hello, vl = S.readUInt16LE(24), minK = S[34], maxK = S[35], root = S.readUInt32LE(40 + vl + pad(vl) + 8 * S[29]);
  const R = (op, b1, data, rep) => { const b = Buffer.alloc(4 + data.length); b[0] = op; b[1] = b1; b.writeUInt16LE(b.length / 4, 2); data.copy(b, 4); seq = (seq + 1) & 0xffff; const n = seq; so.write(b); return rep ? new Promise((ok, bad) => q.set(n, {ok, bad})) : null; };
  const ext = async nm => { const n = Buffer.from(nm, 'latin1'), d = Buffer.alloc(4 + n.length + pad(n.length)); d.writeUInt16LE(n.length, 0); n.copy(d, 4); const r = await R(98, 0, d, true); return r[8] ? r[9] : 0; };
  const XT = await ext('XTEST'); if (!XT) throw new Error('системный ввод: у экрана X11 нет расширения XTEST');
  const XK = await ext('XKEYBOARD'); if (XK) { const d = Buffer.alloc(4); d.writeUInt16LE(1, 0); await R(XK, 0, d, true); }
  const sync = () => R(43, 0, Buffer.alloc(0), true);
  const fake = (type, det, x = 0, y = 0) => { const d = Buffer.alloc(32); d[0] = type; d[1] = det; d.writeUInt32LE(type === 6 ? root : 0, 8); d.writeInt16LE(Math.round(x), 20); d.writeInt16LE(Math.round(y), 22); R(XT, 2, d); };
  let per = 0, ks = [], spare = 0, used = false;
  { const d = Buffer.alloc(4); d[0] = minK; d[1] = maxK - minK + 1; const r = await R(101, 0, d, true); per = r[1];
    for (let k = minK; k <= maxK; k++) ks[k] = Array.from({length: per}, (_, j) => r.readUInt32LE(32 + ((k - minK) * per + j) * 4)); }
  const st = async () => { if (!XK) return {g: 0, lock: 0}; const d = Buffer.alloc(4); d.writeUInt16LE(0x100, 0); const r = await R(XK, 4, d, true); return {g: r[12] & 3, lock: r[11]}; };
  const code = sym => { for (let k = minK; k <= maxK; k++) if (ks[k].includes(sym)) return k; return 0; };
  // клавиша символа в текущей группе раскладки: 0–1 столбцы — первая группа, 2–3 — вторая (у клавиши без второй группы — первая)
  const find = (sym, g) => { if (g > 1) return null; for (let k = minK; k <= maxK; k++) { const r = ks[k], b = g && (r[2] || r[3]) ? 2 : 0; if (r[b] === sym) return {k, sh: false}; if (r[b + 1] === sym) return {k, sh: true}; } return null; };
  const SHK = code(0xffe1) || code(0xffe2);
  const press = async (k, sh) => { if (sh) { fake(2, SHK); await wait(rnd(25, 70)); } fake(2, k); await sync(); await wait(rnd(40, 110)); fake(3, k); if (sh) { await wait(rnd(10, 45)); fake(3, SHK); } await sync(); };
  const remap = sym => { const d = Buffer.alloc(4 + 4 * per); d[0] = spare; d[1] = per; for (let j = 0; j < per; j++) d.writeUInt32LE(sym, 4 + 4 * j); R(100, 1, d); };
  return Object.assign(X, {
    pos: async () => { const d = Buffer.alloc(4); d.writeUInt32LE(root, 0); const r = await R(38, 0, d, true); return [r.readInt16LE(16), r.readInt16LE(18)]; },
    path: async pts => { for (const [x, y, t] of pts) { await wait(t); fake(6, 0, x, y); } await sync(); },
    btn: async d => { fake(d ? 4 : 5, 1); await sync(); },
    wheel: async n => { const b = n > 0 ? 5 : 4; for (let i = 0; i < Math.abs(n); i++) { fake(4, b); fake(5, b); } await sync(); },
    key: async (k, d) => { const c = code(k.xk); if (!c) throw new Error('системный ввод: нет клавиши ' + k.code); fake(d ? 2 : 3, c); await sync(); },
    async char(ch) {
      const s0 = await st(), sym = xsym(ch); let f = find(sym, s0.g);
      if (!f && ch.toLowerCase() !== ch) { const l = find(xsym(ch.toLowerCase()), s0.g); if (l && !l.sh) f = {k: l.k, sh: true}; }
      if (f) return press(f.k, ch.toLowerCase() !== ch.toUpperCase() && s0.lock & 2 ? !f.sh : f.sh);
      if (!spare) for (let k = maxK; k >= minK && !spare; k--) if (ks[k].every(v => !v)) spare = k;
      if (!spare) throw new Error('системный ввод: нет свободной клавиши для «' + ch + '»');
      remap(sym); used = true; await sync(); await wait(40); await press(spare, false); },
    async done() { if (!used) return; used = false; await wait(150); remap(0); await sync(); },
    wm: x11Win(R, root, S, sync)
  });
}
// окна приложений на экране X11: клиентские окна (снизу вверх) с процессом и рамкой на экране, снимок области, окно в точке, на передний план, закрыть
function x11Win(R, root, S, sync) {
  const pad = n => (4 - n % 4) % 4, u32 = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeUInt32LE(x >>> 0, 4 * i)); return b; };
  const vl = S.readUInt16LE(24), f0 = 40 + vl + pad(vl), scr = f0 + 8 * S[29], SW = S.readUInt16LE(scr + 20), SH = S.readUInt16LE(scr + 22);
  const bpp = (Array.from({length: S[29]}, (_, i) => S.subarray(f0 + 8 * i, f0 + 8 * i + 8)).find(f => f[0] === 24) || [24, 32])[1];
  const AT = new Map(), atom = async nm => { if (AT.has(nm)) return AT.get(nm); const n = Buffer.from(nm, 'latin1'), d = Buffer.alloc(4 + n.length + pad(n.length)); d.writeUInt16LE(n.length, 0); n.copy(d, 4);
    const a = (await R(16, 0, d, true)).readUInt32LE(8); AT.set(nm, a); return a; };
  const prop = async (w, nm, n) => { const r = await R(20, 0, u32(w, await atom(nm), 0, 0, n), true); return {fmt: r[1], type: r.readUInt32LE(8), n: r.readUInt32LE(16), d: r.subarray(32)}; };
  const card = async (w, nm) => { const p = await prop(w, nm, 1); return p.fmt === 32 && p.n ? p.d.readUInt32LE(0) : 0; };
  const kids = async w => { const r = await R(15, 0, u32(w), true), n = r.readUInt16LE(16); return {parent: r.readUInt32LE(12), ch: Array.from({length: n}, (_, i) => r.readUInt32LE(32 + 4 * i))}; };
  // заголовок: UTF-8; у старых программ — COMPOUND_TEXT (латиница, кириллица ISO 8859-5, вставки UTF-8) или Latin-1
  const ctext = d => { let o = '', g = 'A', u = false;
    for (let i = 0; i < d.length; i++) { const c = d[i];
      if (c === 0x1b) { const e = d.toString('latin1', i + 1, i + 3); i += 2; if (e === '%G') u = true; else if (e === '%@') u = false; else if (e[0] === '-') g = e[1]; continue; }
      if (u) { let j = i; while (j < d.length && d[j] !== 0x1b) j++; o += d.toString('utf8', i, j); i = j - 1; continue; }
      const r = c | 0x80; o += c < 0x80 ? String.fromCharCode(c) : String.fromCharCode(g !== 'L' || r === 0xa0 || r === 0xad ? r : r === 0xf0 ? 0x2116 : r === 0xfd ? 0xa7 : 0x360 + r); }
    return o; };
  const title = async w => { for (const nm of ['_NET_WM_NAME', 'WM_NAME']) { try { const p = await prop(w, nm, 256); if (!p.n) continue; const d = p.d.subarray(0, p.n * p.fmt / 8);
    return nm === '_NET_WM_NAME' || p.type === await atom('UTF8_STRING') ? d.toString('utf8') : p.type === await atom('COMPOUND_TEXT') ? ctext(d) : d.toString('latin1'); } catch (e) {} } return ''; };
  const top = async w => { for (let i = 0; i < 8; i++) { const k = await kids(w); if (!k.parent || k.parent === root) return w; w = k.parent; } return w; };
  const ev = async (dst, mask, type, l) => { const e = Buffer.alloc(32); e[0] = 33; e[1] = 32; e.writeUInt32LE(dst.w, 4); e.writeUInt32LE(await atom(type), 8); l.forEach((x, i) => e.writeUInt32LE(x >>> 0, 12 + 4 * i));
    R(25, 0, Buffer.concat([u32(dst.to, mask), e])); };
  const wmOn = async () => { try { return !!(await card(root, '_NET_SUPPORTING_WM_CHECK')); } catch (e) { return false; } };
  const W = {
    sw: SW, sh: SH,
    // окна снизу вверх: {id, top — окно у корня (рамка), pid, x, y, w, h — на экране, vis, title, pop — всплывающее (меню, подсказка; процесс может быть неизвестен — 0)}
    async list() {
      let L = []; const wm = await wmOn(), rk = (await kids(root)).ch;
      if (wm) try { const p = await prop(root, '_NET_CLIENT_LIST_STACKING', 4096); if (p.fmt === 32) for (let i = 0; i < p.n; i++) L.push(p.d.readUInt32LE(4 * i)); } catch (e) {}
      let ex = new Set(); if (L.length) { const S2 = new Set(L); ex = new Set(rk.filter(w => !S2.has(w))); L = L.concat([...ex]); } else L = rk; // у диспетчера окон всплывающие — не в списке клиентов, они поверх
      const out = [];
      for (const w of L) { try {
        const a = await R(3, 0, u32(w), true), pop = !!a[27]; if (pop ? a[26] !== 2 : ex.has(w)) continue;
        let c = w, pid = await card(w, '_NET_WM_PID');
        if (!pid && !pop) for (const k of (await kids(w)).ch) { pid = await card(k, '_NET_WM_PID'); if (pid) { c = k; break; } }
        if (!pid && !pop) continue;
        const g = await R(14, 0, u32(c), true), t = await R(40, 0, Buffer.concat([u32(c, root), Buffer.alloc(4)]), true), ac = c === w ? a : await R(3, 0, u32(c), true);
        out.push({id: c, top: await top(c), pid, x: t.readInt16LE(12), y: t.readInt16LE(14), w: g.readUInt16LE(16), h: g.readUInt16LE(18), vis: ac[26] === 2 && a[26] === 2, title: pop ? '' : await title(c), pop});
      } catch (e) {} }
      return out;
    },
    // окно в точке экрана: клиентское окно (с процессом) или null
    async at(x, y) { const d = Buffer.alloc(12); d.writeUInt32LE(root, 0); d.writeUInt32LE(root, 4); d.writeInt16LE(Math.round(x), 8); d.writeInt16LE(Math.round(y), 10);
      const ch = (await R(40, 0, d, true)).readUInt32LE(8); if (!ch) return null; return (await W.list()).find(v => v.top === ch || v.id === ch) || {id: ch, pid: 0}; },
    // процесс окна в фокусе ввода (0 — неизвестен)
    async focus() {
      let f = 0; try { if (await wmOn()) f = await card(root, '_NET_ACTIVE_WINDOW'); } catch (e) {}
      if (!f) f = (await R(43, 0, Buffer.alloc(0), true)).readUInt32LE(8); if (f <= 1) return 0;
      let t = f; try { t = await top(f); } catch (e) {} const v = (await W.list()).find(x => !x.pop && (x.id === f || x.top === t)); return v ? v.pid : 0;
    },
    async front(v) {
      if (await wmOn()) await ev({w: v.id, to: root}, 0x180000, '_NET_ACTIVE_WINDOW', [2, 0, 0]);
      else { R(8, 0, u32(v.top)); R(12, 0, Buffer.concat([u32(v.top), Buffer.from([0x40, 0, 0, 0]), u32(0)])); R(42, 2, u32(v.id, 0)); }
      await sync();
    },
    async close(v) { if (await wmOn()) await ev({w: v.id, to: root}, 0x180000, '_NET_CLOSE_WINDOW', [0, 2]); else await ev({w: v.id, to: v.id}, 0, 'WM_PROTOCOLS', [await atom('WM_DELETE_WINDOW'), 0]); await sync(); },
    // снимок области экрана: {w, h, px — RGBA}
    async grab(x, y, w, h) {
      const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y)), x1 = Math.min(SW, Math.round(x + w)), y1 = Math.min(SH, Math.round(y + h));
      if (x1 <= x0 || y1 <= y0) throw new Error('окно за краем экрана');
      if (bpp !== 32) throw new Error('снимок окна: экран X11 с ' + bpp + ' бит на точку не поддерживается');
      const d = Buffer.alloc(16); d.writeUInt32LE(root, 0); d.writeInt16LE(x0, 4); d.writeInt16LE(y0, 6); d.writeUInt16LE(x1 - x0, 8); d.writeUInt16LE(y1 - y0, 10); d.writeUInt32LE(0xffffffff, 12);
      const r = await R(73, 2, d, true), W2 = x1 - x0, H2 = y1 - y0, src = r.subarray(32), px = Buffer.alloc(W2 * H2 * 4);
      for (let i = 0; i < W2 * H2; i++) { px[4 * i] = src[4 * i + 2]; px[4 * i + 1] = src[4 * i + 1]; px[4 * i + 2] = src[4 * i]; px[4 * i + 3] = 255; }
      return {x: x0, y: y0, w: W2, h: H2, px};
    }
  };
  return W;
}

// ввод действия: «система» — по очереди, окно — вперёд; иначе — через DevTools
async function inDo(s, b, o, fn) {
  if (b.input !== 'os') return fn(cdpDev(s));
  if (s.head) throw new Error('системный ввод: браузер открыт без экрана — выберите ввод «браузер»');
  return osLock(async () => { const X = await osIn(); await osFront(s, X); const D = osDev(s, X); try { return await fn(D); } finally { await D.done(); } });
}
const tap = async (D, name) => { await D.key(name, 1); await wait(rnd(50, 120)); await D.key(name, 0); };
// элемент по селектору и номеру: рамка в пикселях видимой части
const ELQ = (sel, i, tail) => `(()=>{let L;try{L=[...document.querySelectorAll(${JSON.stringify(String(sel))})]}catch(e){return null}const e=L[${+i || 0}];if(!e)return null;${tail}})()`;
// цель действия: точка (x, y — пиксели видимой части) или элемент (sel, i); элемент за краем — прокрутка колесом; точка на элементе — не точно в центре, как рукой
async function aim(s, D, b) {
  if (b.sel == null) return {x: +b.x, y: +b.y, w: 16};
  let moved = false, dir = s.wdir || 1, last = null, same = 0;
  const q = v => Math.max(-0.35, Math.min(0.35, v));
  for (let k = 0; k < 60; k++) {
    const r = await brIso(s, ELQ(b.sel, b.i, 'const r=e.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height,W:innerWidth,H:innerHeight}'));
    if (!r) throw new Error('элемент не найден: ' + b.sel + (b.i ? ' №' + b.i : '')); if (!r.w || !r.h) throw new Error('элемент не виден: ' + b.sel);
    const c = r.y + r.h / 2; if (last != null) same = Math.abs(c - last) < 1 ? same + 1 : 0;
    // удобно виден — или виден, а дальше страница не прокручивается: точка на видимой части элемента
    if ((c >= r.H * 0.08 && c <= r.H * 0.92) || (c >= 0 && c <= r.H && same)) {
      const y0 = Math.max(r.y, 0), y1 = Math.min(r.y + r.h, r.H), cy = (y0 + y1) / 2, hh = Math.max(1, y1 - y0);
      for (let t = 0; t < 8; t++) { const x = r.x + r.w / 2 + q(gss() / 6) * r.w, y = cy + q(gss() / 6) * hh;
        if (await brIso(s, ELQ(b.sel, b.i, `const p=document.elementFromPoint(${x},${y});return !!p&&(p===e||e.contains(p))`))) return {x, y, w: Math.min(r.w, hh)}; }
      return {x: r.x + r.w / 2, y: cy, w: Math.min(r.w, hh)};
    }
    if (same > 3) break;
    if (!moved) { moved = true; await D.go(r.W * rnd(0.35, 0.65), r.H * rnd(0.35, 0.65), 300); await wait(rnd(80, 200)); }
    if (last != null && !same && Math.abs(c - r.H / 2) > Math.abs(last - r.H / 2) + 1) dir = s.wdir = -dir; // колесо крутит в другую сторону — наоборот
    last = c; const n = Math.min(Math.ceil(Math.abs(c - r.H * 0.4) / 100), Math.round(rnd(2, 5)));
    for (let j = 0; j < n; j++) { await D.wheel((c < r.H * 0.08 ? -1 : 1) * dir); await wait(rnd(30, 80)); }
    await wait(rnd(120, 350));
  }
  throw new Error('элемент не прокручивается в видимую часть: ' + b.sel);
}
const editable = s => brIso(s, '(()=>{const e=document.activeElement;if(!e||!(e.isContentEditable||/^(input|textarea)$/i.test(e.tagName)))return null;return {has:String(e.value!=null?e.value:e.innerText||"").length>0}})()');
const BACT = {open: 'открыть адрес', click: 'нажать', type: 'ввести текст', key: 'нажать клавишу', scroll: 'прокрутить', eval: 'выполнить скрипт', shot: 'снимок экрана'};
H['/browser'] = async (b, o) => {
  permNeed('browser');
  const op = String(b.op || '');
  if (op === 'list') return {sessions: [...BR.values()].filter(x => x.o === o && !x.dead).map(x => x.id)};
  if (op === 'browsers') return {browsers: (await brList()).map(x => x.name)};
  const id = String(b.session || '').trim().slice(0, 300); if (!id) throw new Error('не указана сессия');
  const key = o + '|' + id, nm = id.split('|').pop(); let s = BR.get(key);
  if (op === 'close') { if (s) { await brEnd(s); BR.delete(key); } return {closed: !!s}; }
  // начать сессию: идёт — та же; закрыта не через помощника — новая
  if (op === 'start') {
    if (s && !s.dead) return {session: nm, browser: s.browser, pid: s.pid, started: false};
    await sesAsk(o, 'Начать сессию браузера', 'Сессия: ' + nm + (b.browser ? '\nБраузер: ' + b.browser : ''), true);
    if (s) { await brEnd(s); BR.delete(key); }
    s = await brStart(id, o, b.browser); return {session: nm, browser: s.browser, pid: s.pid, started: true};
  }
  if (!s) throw new Error('сессия «' + nm + '» не начата: сначала «Браузер: начать сессию»');
  if (s.dead) throw new Error(s.dead);
  if (s.manual > Date.now()) throw new Error('пользователь входит в аккаунт в окне помощника (сессия «' + nm + '») — подождите и повторите'); // запрос 44, решение 1
  if (BACT[op] && !(op === 'type' && b.aid && s.aid === b.aid)) await sesAsk(o, 'Браузер: ' + BACT[op], 'Сессия: ' + nm + (op === 'open' ? '\nАдрес: ' + b.url : '') + (b.desc ? '\n' + b.desc : ''), false);
  if (s.manual > Date.now()) throw new Error('пользователь входит в аккаунт в окне помощника (сессия «' + nm + '») — подождите и повторите'); // и после подтверждения
  if (op === 'type') s.aid = b.aid; // части одного ввода — одно подтверждение
  if (op === 'open') { const u = String(b.url || ''); let x; try { x = new URL(u); } catch (e) {} if (!x || !/^https?:$/.test(x.protocol)) throw new Error('нужен адрес http(s)');
    await s.c.send('Page.navigate', {url: u, transitionType: 'typed'}); await brReady(s);
    // пустая страница (телефон в фоне мог придержать загрузку) — подождать и открыть ещё раз, один раз (запрос 44, решение 1)
    if (s.c.sid && !(await brIso(s, '(document.title||"")+((document.body&&document.body.innerText)||"")').catch(() => ''))) { await wait(2000); await s.c.send('Page.navigate', {url: u, transitionType: 'typed'}); await brReady(s); }
    return Object.assign({session: nm}, await brPage(s)); }
  // снимок видимой части для нейросети: k — пикселей снимка на пиксель страницы
  if (op === 'see') {
    const m = await s.c.send('Page.getLayoutMetrics'), v = m.cssVisualViewport || m.visualViewport, w = v.clientWidth, h = v.clientHeight;
    let k = Math.min(1, (+b.max || 1280) / w, Math.sqrt((+b.mp || 1.1e6) / (w * h)));
    if (b.img === false) return Object.assign({w, h, k}, await brPage(s));
    const r = await brIso(s, 'devicePixelRatio'), shot = await s.c.send('Page.captureScreenshot', {format: 'png', clip: {x: v.pageX, y: v.pageY, width: w, height: h, scale: k / r}});
    k = Buffer.from(shot.data.slice(0, 64), 'base64').readUInt32BE(16) / w;
    return Object.assign({w, h, k, png: shot.data}, await brPage(s)); }
  // элементы по CSS-селектору: тег, текст, атрибуты, рамка в пикселях видимой части
  if (op === 'css') { const r = await brIso(s, `(()=>{let L;try{L=[...document.querySelectorAll(${JSON.stringify(String(b.sel || ''))})]}catch(e){return null}
      const W=innerWidth,H=innerHeight,cut=(v,n)=>v==null?undefined:String(v).replace(/\\s+/g," ").trim().slice(0,n)||undefined,at=(e,a,n)=>cut(e.getAttribute(a),n);
      return {n:L.length,items:L.slice(0,30).map((e,i)=>{const r=e.getBoundingClientRect(),st=getComputedStyle(e),vis=r.width>0&&r.height>0&&st.visibility!=="hidden";
        const pw=/^password$/i.test(e.type||"");return {i,tag:e.tagName.toLowerCase(),text:cut(e.innerText||(pw?"":e.value)||e.alt,80),id:cut(e.id,40),name:at(e,"name",40),type:at(e,"type",20),role:at(e,"role",20),label:at(e,"aria-label",60),placeholder:at(e,"placeholder",60),title:at(e,"title",60),href:at(e,"href",80),
          x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),hidden:vis?undefined:true,off:vis&&(r.bottom<0||r.top>H||r.right<0||r.left>W)?true:undefined}})}})()`);
    if (!r) throw new Error('неверный селектор: ' + b.sel); return r; }
  if (op === 'scroll') return inDo(s, b, o, async D => { const v = await brIso(s, '[innerWidth,innerHeight]'); await D.go(v[0] * rnd(0.35, 0.65), v[1] * rnd(0.35, 0.65), 300); await wait(rnd(80, 200));
    const n = Math.max(1, Math.round(Math.abs(+b.dy || 0) / 100)); for (let j = 0; j < n; j++) { await D.wheel((+b.dy < 0 ? -1 : 1) * (s.wdir || 1)); await wait(rnd(30, 80)); if (j % 5 === 4) await wait(rnd(120, 300)); }
    await wait(300); return Object.assign({scroll: await brIso(s, 'scrollY')}, await brPage(s)); });
  if (op === 'click') return inDo(s, b, o, async D => { const t = await aim(s, D, b); await D.go(t.x, t.y, t.w); await wait(rnd(60, 160));
    await D.btn(1); await wait(rnd(50, 130)); await D.btn(0); await brReady(s, 10000); return Object.assign({clicked: true}, await brPage(s)); });
  // ввод: нажать на поле (если указано), стереть прежнее (выделить всё, Backspace), печатать по клавише; без цели — в поле, где курсор ввода
  if (op === 'type') return inDo(s, b, o, async D => {
    if (b.sel != null || b.x != null) { const t = await aim(s, D, b); await D.go(t.x, t.y, t.w); await wait(rnd(60, 160)); await D.btn(1); await wait(rnd(50, 130)); await D.btn(0); await wait(rnd(150, 350)); }
    const f = await editable(s); if (!f) throw new Error('в этот элемент нельзя ввести текст');
    if (b.input === 'os' && !(await brIso(s, 'document.hasFocus()'))) throw new Error('окно сессии не в фокусе — ввод отменён');
    if (f.has && b.clear !== false) { await D.key(MODK, 1); await wait(rnd(40, 90)); await D.char('a'); await wait(rnd(20, 60)); await D.key(MODK, 0); await wait(rnd(80, 200)); await tap(D, 'Backspace'); await wait(rnd(100, 250)); }
    const v = [...String(b.value ?? '')];
    for (let i = 0; i < v.length; i++) {
      if (b.input === 'os' && i % 8 === 0 && !(await brIso(s, 'document.hasFocus()'))) throw new Error('окно сессии потеряло фокус — ввод остановлен');
      if (v[i] === '\n') await tap(D, 'Enter'); else if (v[i] === '\t') await tap(D, 'Tab'); else await D.char(v[i]);
      await wait(gap(v[i]));
    }
    if (b.enter) { await wait(rnd(150, 400)); await tap(D, 'Enter'); await brReady(s, 10000); }
    return Object.assign({typed: v.length}, await brPage(s)); });
  if (op === 'key') { const k = String(b.key || 'Enter'); if (!KEYS[k] || KEYS[k].m) throw new Error('клавиша: Enter, Tab, Escape, Backspace, Delete, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight');
    return inDo(s, b, o, async D => { if (b.input === 'os' && !(await brIso(s, 'document.hasFocus()'))) throw new Error('окно сессии не в фокусе — нажатие отменено');
      await tap(D, k); await brReady(s, 10000); return brPage(s); }); }
  // текст: страницы, элемента (sel, i) или элемента в точке (x, y)
  if (op === 'read') { const mx = Math.max(500, Math.min(200000, +b.max || 30000));
    // значение поля пароля не отдаётся (запрос 44, решение 1)
    const t = b.sel != null ? await brIso(s, ELQ(b.sel, b.i, 'return String(e.innerText||(/^password$/i.test(e.type||"")?"":e.value)||"")')) : b.x != null ? await brIso(s, `(()=>{const v=e=>String(e.innerText||(/^password$/i.test(e.type||"")?"":e.value)||"");let e=document.elementFromPoint(${+b.x},${+b.y});for(let i=0;e&&i<3&&!v(e).trim();i++)e=e.parentElement;return e?v(e):null})()`) : await brIso(s, 'document.body?document.body.innerText:""');
    if (t == null) throw new Error('элемент не найден'); return Object.assign(await brPage(s), {text: String(t).slice(0, mx)}); }
  if (op === 'eval') { const v = await brEval(s, String(b.script || '')); return {value: v === undefined ? null : v}; }
  if (op === 'shot') { const r = await s.c.send('Page.captureScreenshot', {format: 'png'}); const f = within(b.path || 'screenshots/' + id.split('|').pop().replace(/[^\wЀ-ӿ.-]+/g, '_') + '-' + Date.now() + '.png');
    await fs.mkdir(path.dirname(f), {recursive: true}); await fs.writeFile(f, Buffer.from(r.data, 'base64')); return {path: path.relative(DIR, f)}; }
  throw new Error('действие: open, see, css, scroll, click, type, key, read, eval, shot, close');
};
process.on('exit', () => BR.forEach(s => { try { s.p.kill(); } catch (e) {} }));

// ---------- приложения: сессия — запущенное приложение (процесс и его окна); действия — настоящими курсором и клавиатурой, как человек.
// Элемент ищет нейросеть страницы: снимок окна, цвет пикселей, элементы окна (доступность: Linux — AT-SPI, Windows — UI Automation, macOS — System Events).
// Помощник следит за процессом: приложение закрыли — следующее действие возвращает ошибку
// Android: «процесс» окна — пакет приложения (строка); сессия жива, пока её не закрыли
const alive = pid => { if (!pid) return false; if (typeof pid === 'string') return true; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// PNG: сборка из RGBA, разбор (снимки Windows и macOS), уменьшение — средним по площади
const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return b => { let c = -1; for (let i = 0; i < b.length; i++) c = t[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }; })();
function pngEnc(im) {
  const {w, h, px} = im, L = w * 3 + 1, raw = Buffer.alloc(L * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const s = 4 * (y * w + x), d = y * L + 1 + 3 * x; raw[d] = px[s]; raw[d + 1] = px[s + 1]; raw[d + 2] = px[s + 2]; }
  const ch = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4, 'latin1'); d.copy(b, 8); b.writeUInt32BE(CRC(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const hd = Buffer.alloc(13); hd.writeUInt32BE(w, 0); hd.writeUInt32BE(h, 4); hd[8] = 8; hd[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ch('IHDR', hd), ch('IDAT', zlib.deflateSync(raw)), ch('IEND', Buffer.alloc(0))]);
}
function pngDec(b) {
  if (b.length < 8 || b.readUInt32BE(0) !== 0x89504e47) throw new Error('снимок окна: не PNG');
  let p = 8, w = 0, h = 0, ct = 0, bd = 0, il = 0; const id = [];
  while (p + 8 <= b.length) { const n = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + n); p += 12 + n;
    if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); bd = d[8]; ct = d[9]; il = d[12]; } else if (t === 'IDAT') id.push(d); else if (t === 'IEND') break; }
  if (bd !== 8 || (ct !== 2 && ct !== 6) || il) throw new Error('снимок окна: такой PNG не разобрать');
  const c = ct === 6 ? 4 : 3, st = w * c, raw = zlib.inflateSync(Buffer.concat(id)), px = Buffer.alloc(w * h * 4); let prev = Buffer.alloc(st), cur = Buffer.alloc(st);
  for (let y = 0; y < h; y++) { const f = raw[y * (st + 1)], o = y * (st + 1) + 1;
    for (let i = 0; i < st; i++) { const a = i >= c ? cur[i - c] : 0, up = prev[i], ul = i >= c ? prev[i - c] : 0; let v = raw[o + i];
      if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) { const q = a + up - ul, pa = Math.abs(q - a), pb = Math.abs(q - up), pc = Math.abs(q - ul); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : ul; }
      cur[i] = v & 255; }
    for (let x = 0; x < w; x++) { const d = 4 * (y * w + x); px[d] = cur[c * x]; px[d + 1] = cur[c * x + 1]; px[d + 2] = cur[c * x + 2]; px[d + 3] = 255; }
    [prev, cur] = [cur, prev]; }
  return {w, h, px};
}
function shrink(im, f) {
  if (f >= 1) return im; const W = Math.max(1, Math.round(im.w * f)), H = Math.max(1, Math.round(im.h * f)), px = Buffer.alloc(W * H * 4), fx = im.w / W, fy = im.h / H;
  for (let y = 0; y < H; y++) { const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < W; x++) { const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx)); let r = 0, g = 0, bl = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const s = 4 * (yy * im.w + xx); r += im.px[s]; g += im.px[s + 1]; bl += im.px[s + 2]; n++; }
      const d = 4 * (y * W + x); px[d] = r / n; px[d + 1] = g / n; px[d + 2] = bl / n; px[d + 3] = 255; } }
  return {w: W, h: H, px};
}

// D-Bus (Linux): сообщения по сокету, вход EXTERNAL; значения — по подписи
const dbSig = sig => { const out = []; let i = 0;
  const one = () => { const c = sig[i++]; if (c === 'a') { if (sig[i] === '{') { i++; one(); one(); i++; } else one(); } else if (c === '(') { while (sig[i] !== ')') one(); i++; } };
  while (i < sig.length) { const s0 = i; one(); out.push(sig.slice(s0, i)); } return out; };
const DAL = {y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, a: 4, '(': 8, '{': 8, v: 1, h: 4};
function dbW() {
  const ch = []; let n = 0;
  const pad = a => { const p = (a - n % a) % a; if (p) { ch.push(Buffer.alloc(p)); n += p; } }, put = b => { ch.push(b); n += b.length; };
  const w = {
    v(t, v) { const c = t[0]; pad(DAL[c] || 1);
      if (c === 'y') put(Buffer.from([v]));
      else if (c === 'b' || c === 'u' || c === 'h') { const b = Buffer.alloc(4); b.writeUInt32LE(c === 'b' ? (v ? 1 : 0) : v >>> 0); put(b); }
      else if (c === 'i') { const b = Buffer.alloc(4); b.writeInt32LE(v | 0); put(b); }
      else if (c === 's' || c === 'o') { const s = Buffer.from(String(v), 'utf8'), b = Buffer.alloc(4); b.writeUInt32LE(s.length); put(b); put(s); put(Buffer.alloc(1)); }
      else if (c === 'g') { const s = Buffer.from(String(v), 'latin1'); put(Buffer.from([s.length])); put(s); put(Buffer.alloc(1)); }
      else if (c === 'v') { w.v('g', v[0]); w.v(v[0], v[1]); }
      else if (c === '(') dbSig(t.slice(1, -1)).forEach((x, k) => w.v(x, v[k]));
      else if (c === 'a') { const lb = Buffer.alloc(4); put(lb); const et = t.slice(1); pad(DAL[et[0]] || 1); const s0 = n; for (const x of v) w.v(et, x); lb.writeUInt32LE(n - s0); }
      else throw new Error('D-Bus: тип ' + c);
      return w; },
    buf: () => Buffer.concat(ch)
  };
  return w;
}
function dbR(buf) {
  let p = 0;
  const al = a => { p += (a - p % a) % a; };
  const r = t => { const c = t[0]; al(DAL[c] || 1);
    switch (c) {
      case 'y': return buf[p++];
      case 'b': { const v = buf.readUInt32LE(p); p += 4; return !!v; }
      case 'n': { const v = buf.readInt16LE(p); p += 2; return v; }
      case 'q': { const v = buf.readUInt16LE(p); p += 2; return v; }
      case 'i': { const v = buf.readInt32LE(p); p += 4; return v; }
      case 'u': case 'h': { const v = buf.readUInt32LE(p); p += 4; return v; }
      case 'x': { const v = Number(buf.readBigInt64LE(p)); p += 8; return v; }
      case 't': { const v = Number(buf.readBigUInt64LE(p)); p += 8; return v; }
      case 'd': { const v = buf.readDoubleLE(p); p += 8; return v; }
      case 's': case 'o': { const l = buf.readUInt32LE(p); p += 4; const v = buf.toString('utf8', p, p + l); p += l + 1; return v; }
      case 'g': { const l = buf[p++], v = buf.toString('latin1', p, p + l); p += l + 1; return v; }
      case 'v': return r(r('g'));
      case '(': return dbSig(t.slice(1, -1)).map(r);
      case 'a': { const l = buf.readUInt32LE(p); p += 4; const et = t.slice(1); al(DAL[et[0]] || 1); const end = p + l;
        if (et[0] === '{') { const [kt, vt] = dbSig(et.slice(1, -1)), o = {}; while (p < end) { al(8); const k = r(kt); o[k] = r(vt); } return o; }
        const out = []; while (p < end) out.push(r(et)); return out; }
    }
    throw new Error('D-Bus: тип ' + c); };
  return {r, skip: n => { p = n; }};
}
async function dbOpen(addr) {
  let so = null, err = '';
  for (const a of String(addr || '').split(';')) {
    const m = a.match(/^unix:(.*)$/); if (!m) continue; const kv = Object.fromEntries(m[1].split(',').map(x => { const i = x.indexOf('='); return [x.slice(0, i), decodeURIComponent(x.slice(i + 1))]; }));
    const pth = kv.path || (kv.abstract ? '\0' + kv.abstract : null); if (!pth) continue;
    try { so = await new Promise((ok, bad) => { const c = net.connect(pth); c.once('connect', () => ok(c)); c.once('error', bad); }); break; } catch (e) { err = e.message; }
  }
  if (!so) throw new Error('нет связи с D-Bus' + (err ? ': ' + err : ''));
  const uid = Buffer.from(String(process.getuid ? process.getuid() : 0)).toString('hex');
  await new Promise((ok, bad) => { let t = ''; const on = d => { t += d.toString('latin1'); if (t.includes('\r\n')) { so.off('data', on); /^OK /.test(t) ? ok() : bad(new Error('D-Bus: вход не принят')); } };
    so.on('data', on); so.once('error', bad); so.write('\0AUTH EXTERNAL ' + uid + '\r\n'); });
  so.write('BEGIN\r\n');
  let buf = Buffer.alloc(0), serial = 0; const q = new Map(), D = {dead: false};
  so.on('data', d => { buf = Buffer.concat([buf, d]);
    for (;;) { if (buf.length < 16) break; const bl = buf.readUInt32LE(4), fl = buf.readUInt32LE(12), hl = 16 + fl + (8 - (16 + fl) % 8) % 8, L = hl + bl; if (buf.length < L) break;
      const m = buf.subarray(0, L); buf = buf.subarray(L); const R = dbR(m); R.r('y'); const type = R.r('y'); R.skip(12); const H = {}; R.r('a(yv)').forEach(([k, v]) => { H[k] = v; });
      if (type !== 2 && type !== 3) continue; const w = q.get(H[5]); if (!w) continue; q.delete(H[5]);
      R.skip(hl); let body = []; try { body = H[8] ? dbSig(H[8]).map(t => R.r(t)) : []; } catch (e) { w.bad(e); continue; }
      type === 2 ? w.ok(body) : w.bad(new Error((H[4] || 'D-Bus: ошибка') + (typeof body[0] === 'string' ? ': ' + body[0] : ''))); } });
  const end = () => { D.dead = true; q.forEach(w => w.bad(new Error('D-Bus: связь прервалась'))); q.clear(); };
  so.on('close', end); so.on('error', end);
  D.call = (dest, pth, iface, member, sig = '', args = [], t = 5000) => new Promise((ok, bad) => {
    if (D.dead) return bad(new Error('D-Bus: нет связи'));
    const n = serial = (serial + 1) >>> 0 || 1, b = dbW(); if (sig) dbSig(sig).forEach((x, k) => b.v(x, args[k])); const body = b.buf();
    const f = [[1, ['o', pth]], [3, ['s', member]]]; if (iface) f.push([2, ['s', iface]]); if (dest) f.push([6, ['s', dest]]); if (sig) f.push([8, ['g', sig]]);
    const h = dbW(); h.v('y', 108).v('y', 1).v('y', 0).v('y', 1).v('u', body.length).v('u', n).v('a(yv)', f); const hb = h.buf();
    const tm = setTimeout(() => { if (q.delete(n)) bad(new Error('D-Bus: нет ответа (' + member + ')')); }, t);
    q.set(n, {ok: v => { clearTimeout(tm); ok(v); }, bad: e => { clearTimeout(tm); bad(e); }}); so.write(Buffer.concat([hb, Buffer.alloc((8 - hb.length % 8) % 8), body]));
  });
  D.close = () => { try { so.end(); } catch (e) {} };
  await D.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'Hello');
  return D;
}
// доступность Linux (AT-SPI): шина доступности — из сессионной D-Bus; включается до запуска приложения (тогда оно показывает свои элементы)
let ATS = null;
async function atspi() {
  if (ATS && !ATS.dead) return ATS;
  const S = await dbOpen(process.env.DBUS_SESSION_BUS_ADDRESS || (process.getuid ? 'unix:path=/run/user/' + process.getuid() + '/bus' : ''));
  try {
    const [addr] = await S.call('org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Bus', 'GetAddress');
    await S.call('org.a11y.Bus', '/org/a11y/bus', 'org.freedesktop.DBus.Properties', 'Set', 'ssv', ['org.a11y.Status', 'IsEnabled', ['b', true]]).catch(() => {});
    return ATS = await dbOpen(addr);
  } finally { S.close(); }
}
// элементы окна v (процессы pids): роль, название, текст, значение, состояние, рамка на экране; приложения нет на шине доступности — null.
// Окно — по заголовку (иначе первое показанное); GTK4 знает рамки только относительно окна — тогда от места окна v
async function atTree(pids, v) {
  let A; try { A = await atspi(); } catch (e) { return null; }
  const C = (b, p, i, m, sig, a) => A.call(b, p, i, m, sig, a, 4000), ACC = 'org.a11y.atspi.Accessible', P = 'org.freedesktop.DBus.Properties', CMP = 'org.a11y.atspi.Component';
  let apps; try { [apps] = await C('org.a11y.atspi.Registry', '/org/a11y/atspi/accessible/root', ACC, 'GetChildren'); } catch (e) { return null; }
  const fr = []; let mine = false;
  for (const [b, p] of apps) { try { const [pid] = await C('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'GetConnectionUnixProcessID', 's', [b]); if (!pids.has(pid)) continue; mine = true;
    const [ch] = await C(b, p, ACC, 'GetChildren');
    for (const [cb, cp] of ch) { try { const [[st], [name]] = await Promise.all([C(cb, cp, ACC, 'GetState'), C(cb, cp, P, 'Get', 'ss', [ACC, 'Name'])]); if ((st[0] >>> 0) & (1 << 25)) fr.push({b: cb, p: cp, name}); } catch (e) {} } } catch (e) {} }
  if (!mine) return null; if (!fr.length) return [];
  const f = fr.find(x => x.name && x.name === v.title) || fr[0], out = []; let n = 0;
  const walk = async (b, p, d) => {
    if (++n > 2500 || d > 60) return;
    const [[st], [role], [name], ifs, [ch]] = await Promise.all([C(b, p, ACC, 'GetState'), C(b, p, ACC, 'GetRoleName'), C(b, p, P, 'Get', 'ss', [ACC, 'Name']), C(b, p, ACC, 'GetInterfaces').then(r => r[0], () => []), C(b, p, ACC, 'GetChildren')]);
    const s0 = st[0] >>> 0; if (!(s0 & (1 << 25)) || !(s0 & (1 << 30))) return; // не показан
    let e0 = null, e1 = null, text, value;
    if (ifs.includes(CMP)) try { [[e0], [e1]] = await Promise.all([C(b, p, CMP, 'GetExtents', 'u', [0]), C(b, p, CMP, 'GetExtents', 'u', [1])]); } catch (e) {}
    if (ifs.includes('org.a11y.atspi.Text')) try { const [cn] = await C(b, p, P, 'Get', 'ss', ['org.a11y.atspi.Text', 'CharacterCount']); if (cn > 0) [text] = await C(b, p, 'org.a11y.atspi.Text', 'GetText', 'ii', [0, Math.min(cn, 3000)]); } catch (e) {}
    if (ifs.includes('org.a11y.atspi.Value')) try { [value] = await C(b, p, P, 'Get', 'ss', ['org.a11y.atspi.Value', 'CurrentValue']); } catch (e) {}
    out.push({role, name, text, value, e0, e1, nch: ch.length, focused: !!(s0 & (1 << 12)), checked: !!(s0 & (1 << 4)), selected: !!(s0 & (1 << 23)), editable: !!(s0 & (1 << 7)), disabled: !(s0 & (1 << 8)) && !(s0 & (1 << 24))});
    for (const [cb, cp] of ch) await walk(cb, cp, d + 1);
  };
  await walk(f.b, f.p, 0);
  const z = e => !e || (!e[0] && !e[1]), rel = out.every(x => z(x.e0)) && out.some(x => !z(x.e1));
  return out.filter(x => x.e0 || x.e1).map(x => { const r = rel ? [v.x + x.e1[0], v.y + x.e1[1], x.e1[2], x.e1[3]] : x.e0;
    return {role: x.role, name: x.name || undefined, text: x.text ? x.text.slice(0, 3000) : undefined, value: x.value, x: r[0], y: r[1], w: r[2], h: r[3], nch: x.nch,
      focused: x.focused, checked: x.checked, selected: x.selected, editable: x.editable, disabled: x.disabled}; });
}
// приложения Linux — из файлов .desktop (название на языке системы); запуск — по Exec без кодов полей
async function lnxApps() {
  const dirs = [...new Set([path.join(os.homedir(), '.local', 'share', 'applications')].concat(String(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean).map(d => path.join(d, 'applications')),
    ['/var/lib/flatpak/exports/share/applications', path.join(os.homedir(), '.local', 'share', 'flatpak', 'exports', 'share', 'applications'), '/var/lib/snapd/desktop/applications']))];
  const lang = String(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '').split(/[._@]/)[0], out = new Map();
  for (const d of dirs) { let L = []; try { L = await fs.readdir(d); } catch (e) { continue; }
    for (const f of L.filter(x => x.endsWith('.desktop'))) { if (out.has(f)) continue; try {
      const sec = ((await fs.readFile(path.join(d, f), 'utf8')).split('[Desktop Entry]')[1] || '').split(/\n\[/)[0];
      const get = k => ((sec.match(new RegExp('^' + k + '\\s*=(.*)$', 'm')) || [])[1] || '').trim().replace(/\\([sntr\\])/g, (m, c) => ({s: ' ', n: '\n', t: '\t', r: '\r', '\\': '\\'}[c]));
      if (get('Type') !== 'Application' || /^true$/i.test(get('NoDisplay')) || /^true$/i.test(get('Hidden')) || /^true$/i.test(get('Terminal'))) continue;
      const name = (lang && get('Name\\[' + lang + '\\]')) || get('Name'), exec = get('Exec'); if (name && exec) out.set(f, {name, exec, dir: get('Path')}); } catch (e) {} } }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}
// Exec: слова, кавычки, без кодов полей (%f, %u…)
const execArgs = s => { const a = []; let cur = '', q = false, has = false;
  for (let i = 0; i < s.length; i++) { const c = s[i];
    if (q) { if (c === '\\' && i + 1 < s.length) cur += s[++i]; else if (c === '"') q = false; else cur += c; }
    else if (c === '"') { q = true; has = true; } else if (c === ' ' || c === '\t') { if (cur || has) a.push(cur); cur = ''; has = false; } else cur += c; }
  if (cur || has) a.push(cur);
  return a.filter(x => !/^%[fFuUdDnNickvm]$/.test(x)).map(x => x.replace(/%%/g, '\0').replace(/%[fFuUdDnNickvm]/g, '').replace(/\0/g, '%')); };
// процесс и его потомки
const kidsOf = (pid, pp) => { const o = new Set([pid]); for (let ch = true; ch;) { ch = false; for (const [p, q] of pp) if (o.has(q) && !o.has(p)) { o.add(p); ch = true; } } return o; };
const lnxKids = async pid => { const pp = []; for (const d of await fs.readdir('/proc').catch(() => [])) { if (!/^\d+$/.test(d)) continue;
    try { const t = await fs.readFile('/proc/' + d + '/stat', 'utf8'); pp.push([+d, +t.slice(t.lastIndexOf(')') + 2).split(' ')[1]]); } catch (e) {} } return kidsOf(pid, pp); };
// Linux: окна и ввод — X11 (на Wayland приложение запускается для X11, через XWayland), элементы — AT-SPI
let LAP = null;
function lnxAp() {
  if (!process.env.DISPLAY) throw new Error('приложения: нужен экран X11' + (process.env.WAYLAND_DISPLAY ? ' (на Wayland — XWayland, переменная DISPLAY)' : ''));
  if (LAP) return LAP;
  const W = async () => (await osIn()).wm;
  return LAP = {
    apps: lnxApps, kids: lnxKids,
    async run(a) { await atspi().catch(() => {}); const [c, ...args] = execArgs(a.exec); if (!c) throw new Error('у приложения «' + a.name + '» нет команды запуска');
      const env = Object.assign({}, process.env, {QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1', ACCESSIBILITY_ENABLED: '1'},
        process.env.WAYLAND_DISPLAY ? {GDK_BACKEND: 'x11', QT_QPA_PLATFORM: 'xcb', SDL_VIDEODRIVER: 'x11', MOZ_ENABLE_WAYLAND: '0', ELECTRON_OZONE_PLATFORM_HINT: 'x11'} : {});
      const r = {err: ''}, p = spawn(c, args, {cwd: a.dir || os.homedir(), detached: true, stdio: 'ignore', env}); p.on('error', e => { r.err = e.message; }); p.unref(); r.pid = p.pid; return r; },
    wins: async () => (await (await W()).list()).reverse(),
    front: async v => (await W()).front(v), close: async v => (await W()).close(v), at: async (x, y) => (await W()).at(x, y), focus: async () => (await W()).focus(),
    clip: async r => { const S = await W(), x0 = Math.max(0, r.x), y0 = Math.max(0, r.y), x1 = Math.min(S.sw, r.x + r.w), y1 = Math.min(S.sh, r.y + r.h); return {x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0)}; },
    grab: async r => (await W()).grab(r.x, r.y, r.w, r.h),
    tree: (pids, w) => atTree(pids, w.v)
  };
}
// Windows: окна, процессы, снимок, элементы (UI Automation) — из PowerShell (C#); приложения — меню «Пуск» (Get-StartApps), запуск — shell:AppsFolder
const WINAP_CS = `using System; using System.Collections.Generic; using System.Text; using System.Threading; using System.IO;
using System.Runtime.InteropServices; using System.Drawing; using System.Drawing.Imaging; using System.Windows.Automation;
public static class DmmWin {
  public delegate bool EWP(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RC { public int l; public int t; public int r; public int b; }
  [StructLayout(LayoutKind.Sequential)] public struct PT { public int x; public int y; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct PE { public uint size; public uint usage; public uint pid; public IntPtr heap; public uint mod; public uint threads; public uint ppid; public int pri; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string exe; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EWP f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EWP f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RC r);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmRect(IntPtr h, int a, out RC r, int n);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmInt(IntPtr h, int a, out int v, int n);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(PT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr v);
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint f, uint p);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr s, ref PE e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr s, ref PE e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public static void Init() { try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { } }
  static string J(string s) { if (s == null) return "null"; StringBuilder b = new StringBuilder("\\""); foreach (char c in s) { if (c == '"' || c == '\\\\') { b.Append('\\\\'); b.Append(c); } else if (c < ' ') b.Append("\\\\u" + ((int)c).ToString("x4")); else b.Append(c); } b.Append('"'); return b.ToString(); }
  static string B(object v) { return v is bool && (bool)v ? "true" : "false"; }
  static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  static string Cls(IntPtr h) { StringBuilder s = new StringBuilder(256); GetClassNameW(h, s, 256); return s.ToString(); }
  // окно приложения Магазина: рамка — у ApplicationFrameHost, процесс приложения — у вложенного окна CoreWindow
  static uint AppPid(IntPtr h) { uint p = Pid(h); if (Cls(h) != "ApplicationFrameWindow") return p; uint q = 0;
    EnumChildWindows(h, delegate (IntPtr c, IntPtr x) { if (Cls(c) == "Windows.UI.Core.CoreWindow") { uint cp = Pid(c); if (cp != p) { q = cp; return false; } } return true; }, IntPtr.Zero); return q != 0 ? q : p; }
  static string Win(IntPtr h) { RC r; if (DwmRect(h, 9, out r, Marshal.SizeOf(typeof(RC))) != 0) GetWindowRect(h, out r); int ex = GetWindowLongW(h, -20), ck; if (DwmInt(h, 14, out ck, 4) != 0) ck = 0;
    StringBuilder t = new StringBuilder(512); GetWindowTextW(h, t, 512); bool pop = Cls(h) == "#32768" || ((ex & 0x80) != 0 && (ex & 0x40000) == 0);
    return "{\\"id\\":" + h.ToInt64() + ",\\"pid\\":" + AppPid(h) + ",\\"x\\":" + r.l + ",\\"y\\":" + r.t + ",\\"w\\":" + (r.r - r.l) + ",\\"h\\":" + (r.b - r.t) + ",\\"vis\\":" + (!IsIconic(h) && ck == 0 ? "true" : "false") + ",\\"pop\\":" + (pop ? "true" : "false") + ",\\"title\\":" + J(t.ToString()) + "}"; }
  static string Kids(uint pid) { Dictionary<uint, List<uint>> ch = new Dictionary<uint, List<uint>>(); IntPtr s = CreateToolhelp32Snapshot(2, 0); PE e = new PE(); e.size = (uint)Marshal.SizeOf(typeof(PE));
    if (Process32FirstW(s, ref e)) do { List<uint> l; if (!ch.TryGetValue(e.ppid, out l)) { l = new List<uint>(); ch[e.ppid] = l; } if (e.pid != e.ppid) l.Add(e.pid); } while (Process32NextW(s, ref e));
    CloseHandle(s); List<uint> o = new List<uint>(); o.Add(pid); for (int i = 0; i < o.Count && o.Count < 5000; i++) { List<uint> l; if (ch.TryGetValue(o[i], out l)) foreach (uint k in l) if (!o.Contains(k)) o.Add(k); }
    return "[" + string.Join(",", o) + "]"; }
  static string Front(IntPtr w) { if (IsIconic(w)) ShowWindow(w, 9); IntPtr f = GetForegroundWindow();
    if (f != w) { uint p; uint t = GetWindowThreadProcessId(f, out p), me = GetCurrentThreadId(); AttachThreadInput(me, t, true); BringWindowToTop(w); SetForegroundWindow(w); AttachThreadInput(me, t, false); }
    Thread.Sleep(150); return "ok"; }
  static string Grab(int x, int y, int w, int h) { using (Bitmap b = new Bitmap(w, h, PixelFormat.Format24bppRgb)) { using (Graphics g = Graphics.FromImage(b)) g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy | CopyPixelOperation.CaptureBlt);
    using (MemoryStream m = new MemoryStream()) { b.Save(m, ImageFormat.Png); return Convert.ToBase64String(m.ToArray()); } } }
  // элементы окон (UI Automation, вид элементов управления): роль, название, значение, рамка, состояние — одним запросом с кэшем
  static string Ui(string[] a) {
    CacheRequest cr = new CacheRequest(); cr.TreeFilter = Automation.ControlViewCondition;
    foreach (AutomationProperty p in new AutomationProperty[] { AutomationElement.ControlTypeProperty, AutomationElement.NameProperty, AutomationElement.BoundingRectangleProperty, AutomationElement.IsOffscreenProperty,
      AutomationElement.HasKeyboardFocusProperty, AutomationElement.IsEnabledProperty, ValuePattern.ValueProperty, ValuePattern.IsReadOnlyProperty, TogglePattern.ToggleStateProperty, SelectionItemPattern.IsSelectedProperty }) cr.Add(p);
    StringBuilder o = new StringBuilder("["); int n = 0;
    using (cr.Activate()) {
      for (int i = 1; i < a.Length; i++) {
        AutomationElementCollection all; try { all = AutomationElement.FromHandle(new IntPtr(long.Parse(a[i]))).FindAll(TreeScope.Subtree, Automation.ControlViewCondition); } catch (Exception) { continue; }
        foreach (AutomationElement e in all) { if (n >= 3000) break; try {
          if (B(e.GetCachedPropertyValue(AutomationElement.IsOffscreenProperty)) == "true") continue;
          System.Windows.Rect r = (System.Windows.Rect)e.GetCachedPropertyValue(AutomationElement.BoundingRectangleProperty); if (r.IsEmpty || r.Width < 1 || r.Height < 1) continue;
          ControlType ct = (ControlType)e.GetCachedPropertyValue(AutomationElement.ControlTypeProperty);
          object v = e.GetCachedPropertyValue(ValuePattern.ValueProperty), ro = e.GetCachedPropertyValue(ValuePattern.IsReadOnlyProperty), tg = e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty);
          string val = v as string, txt = null;
          if (val == null && ct == ControlType.Document) { try { object tp; if (e.TryGetCurrentPattern(TextPattern.Pattern, out tp)) txt = ((TextPattern)tp).DocumentRange.GetText(3000); } catch (Exception) { } }
          if (n > 0) o.Append(','); n++;
          o.Append("{\\"role\\":" + J(ct.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant()) + ",\\"name\\":" + J(e.GetCachedPropertyValue(AutomationElement.NameProperty) as string)
            + (val != null ? ",\\"value\\":" + J(val.Length > 3000 ? val.Substring(0, 3000) : val) : "") + (txt != null ? ",\\"text\\":" + J(txt) : "")
            + ",\\"x\\":" + (int)r.X + ",\\"y\\":" + (int)r.Y + ",\\"w\\":" + (int)r.Width + ",\\"h\\":" + (int)r.Height
            + ",\\"focused\\":" + B(e.GetCachedPropertyValue(AutomationElement.HasKeyboardFocusProperty)) + ",\\"disabled\\":" + (Equals(e.GetCachedPropertyValue(AutomationElement.IsEnabledProperty), false) ? "true" : "false")
            + ",\\"editable\\":" + (Equals(ro, false) ? "true" : "false") + ",\\"checked\\":" + (tg is ToggleState && (ToggleState)tg == ToggleState.On ? "true" : "false")
            + ",\\"selected\\":" + B(e.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty)) + "}");
        } catch (Exception) { } }
      }
    }
    o.Append(']'); return o.ToString();
  }
  public static string Do(string l) {
    string[] a = l.Split(' ');
    switch (a[0]) {
      case "wins": { List<string> L = new List<string>(); EnumWindows(delegate (IntPtr h, IntPtr x) { if (IsWindowVisible(h)) L.Add(Win(h)); return true; }, IntPtr.Zero); return "[" + string.Join(",", L) + "]"; }
      case "kids": return Kids(uint.Parse(a[1]));
      case "at": { PT p; p.x = int.Parse(a[1]); p.y = int.Parse(a[2]); IntPtr h = WindowFromPoint(p); if (h == IntPtr.Zero) return "null"; IntPtr r = GetAncestor(h, 2); if (r != IntPtr.Zero) h = r;
        return "{\\"id\\":" + h.ToInt64() + ",\\"pid\\":" + AppPid(h) + "}"; }
      case "front": return Front(new IntPtr(long.Parse(a[1])));
      case "focus": { IntPtr f = GetForegroundWindow(); return f == IntPtr.Zero ? "0" : AppPid(f).ToString(); }
      case "close": PostMessageW(new IntPtr(long.Parse(a[1])), 0x10, IntPtr.Zero, IntPtr.Zero); return "ok";
      case "grab": return Grab(int.Parse(a[1]), int.Parse(a[2]), int.Parse(a[3]), int.Parse(a[4]));
      case "ui": return Ui(a);
    }
    return "!неизвестная команда";
  }
}`;
let WAP = null;
async function winAp() {
  if (WAP && !WAP.L.dead) return WAP;
  const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8\nAdd-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing,WindowsBase\n" +
    "$refs=[AppDomain]::CurrentDomain.GetAssemblies()|Where-Object{@('UIAutomationClient','UIAutomationTypes','System.Drawing','WindowsBase') -contains $_.GetName().Name}|ForEach-Object{$_.Location}\n" +
    "Add-Type -TypeDefinition @'\n" + WINAP_CS + "\n'@ -ReferencedAssemblies $refs\n[DmmWin]::Init()\n[Console]::Out.WriteLine('ready')\n" +
    "while(($l=[Console]::In.ReadLine()) -ne $null){ try{ if($l -eq 'apps'){ $r=ConvertTo-Json -InputObject @(Get-StartApps|Select-Object Name,AppID) -Compress }else{ $r=[DmmWin]::Do($l) } }catch{ $r='!'+($_.Exception.Message -replace '\\s+',' ') }; [Console]::Out.WriteLine($r); [Console]::Out.Flush() }";
  const L = lineProc('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], 'окна Windows');
  await L.ready; const j = async c => JSON.parse(await L.cmd(c));
  return WAP = {L,
    apps: async () => (await j('apps')).filter(x => x && x.Name && x.AppID).map(x => ({name: String(x.Name), id: String(x.AppID)})),
    async run(a) { const r = {err: ''}, p = spawn('explorer.exe', ['shell:AppsFolder\\' + a.id], {detached: true, stdio: 'ignore'}); p.on('error', e => { r.err = e.message; }); p.unref(); r.pid = 0; return r; },
    wins: () => j('wins'), kids: async pid => new Set(await j('kids ' + pid)),
    front: v => L.cmd('front ' + v.id), close: v => L.cmd('close ' + v.id), at: (x, y) => j('at ' + Math.round(x) + ' ' + Math.round(y)), focus: async () => +(await L.cmd('focus')), clip: async r => r,
    grab: async r => pngDec(Buffer.from(await L.cmd('grab ' + [r.x, r.y, r.w, r.h].map(Math.round).join(' ')), 'base64')),
    tree: (pids, w) => j('ui ' + [w.v.id].concat(w.pops.map(p => p.id)).join(' ')).catch(() => null)
  };
}
// macOS: окна — CGWindowList, приложения — NSWorkspace, элементы — System Events (нужны «Универсальный доступ» и разрешение управлять System Events), снимок — screencapture («Запись экрана»)
const MACAP_JS = `ObjC.import('Cocoa'); ObjC.import('CoreGraphics');
const out = t => $.NSFileHandle.fileHandleWithStandardOutput.writeData($(t + '\\n').dataUsingEncoding(4));
const str = v => v == null ? undefined : typeof v === 'string' ? v : Array.isArray(v) ? v.join(', ') : String(v);
const app = pid => { const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid); return a && !a.isNil() ? a : null; };
const front = () => { const f = $.NSWorkspace.sharedWorkspace.frontmostApplication; return f && !f.isNil() ? f.processIdentifier : 0; };
const wins = () => { const r = $.CGWindowListCopyWindowInfo(1 | 16, 0), L = r ? ObjC.deepUnwrap(ObjC.castRefToObject(r)) || [] : [];
  return L.filter(w => w.kCGWindowLayer >= 0).map(w => { const b = w.kCGWindowBounds || {}; return {id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, x: b.X, y: b.Y, w: b.Width, h: b.Height, vis: true, pop: w.kCGWindowLayer !== 0, alpha: w.kCGWindowAlpha, title: w.kCGWindowName || ''}; }); };
const act = (a, l) => { switch (a[0]) {
  case 'wins': return JSON.stringify(wins());
  case 'apps': { const fm = $.NSFileManager.defaultManager, o = [], seen = {}, H = ObjC.unwrap($.NSHomeDirectory());
    for (const d of ['/Applications', '/Applications/Utilities', '/System/Applications', '/System/Applications/Utilities', H + '/Applications']) {
      const L = ObjC.deepUnwrap(fm.contentsOfDirectoryAtPathError(d, $())) || [];
      for (const f of L) { if (!/\\.app$/.test(f) || seen[f]) continue; seen[f] = 1; const p = d + '/' + f; o.push({name: String(ObjC.unwrap(fm.displayNameAtPath(p))).replace(/\\.app$/, ''), path: p}); } }
    return JSON.stringify(o); }
  case 'pidof': { const q = JSON.parse(l.slice(6)), L = ObjC.unwrap($.NSWorkspace.sharedWorkspace.runningApplications) || [];
    for (const x of L) { const u = x.bundleURL; if (u && !u.isNil() && ObjC.unwrap(u.path) === q.path) return String(x.processIdentifier); }
    for (const x of L) if (ObjC.unwrap(x.localizedName) === q.name) return String(x.processIdentifier); return '0'; }
  case 'front': { const p = +a[1], x = app(p); if (!x) return '!приложение не найдено'; x.activateWithOptions(3); $.NSThread.sleepForTimeInterval(0.25);
    if (front() !== p) { try { const ps = Application('System Events').processes.whose({unixId: p}); if (ps.length) ps[0].frontmost = true; } catch (e) {} $.NSThread.sleepForTimeInterval(0.25); } return 'ok'; }
  case 'focus': return String(front());
  case 'close': { const x = app(+a[1]); if (x) x.terminate; return 'ok'; }
  case 'perm': { let ok = true; try { ok = !!$.CGPreflightScreenCaptureAccess(); if (!ok) $.CGRequestScreenCaptureAccess(); } catch (e) {} return ok ? 'yes' : 'no'; }
  case 'ui': { const ps = Application('System Events').processes.whose({unixId: +a[1]}); if (!ps.length) return 'null'; const ws = ps[0].windows; if (!ws.length) return '[]';
    const L = ws[0].entireContents(), o = [];
    for (let i = 0; i < L.length && o.length < 600; i++) { try { const q = L[i].properties(), p = q.position || [0, 0], z = q.size || [0, 0];
      o.push({role: String(q.role || '').replace(/^AX/, ''), name: str(q.title) || str(q.description) || str(q.name), value: str(q.value), x: p[0], y: p[1], w: z[0], h: z[1], focused: !!q.focused, selected: !!q.selected, disabled: q.enabled === false}); } catch (e) {} }
    return JSON.stringify(o); }
} return '!неизвестная команда'; };
out('ready');
const inp = $.NSFileHandle.fileHandleWithStandardInput; let buf = '';
for (;;) { const d = inp.availableData; if (!d.length) break; buf += $.NSString.alloc.initWithDataEncoding(d, 4).js; let i;
  while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let r; try { r = act(l.split(' '), l); } catch (e) { r = '!' + String(e.message || e).replace(/\\s+/g, ' '); } out(r); } }`;
let MAP = null;
async function macAp() {
  if (MAP && !MAP.L.dead) return MAP;
  const L = lineProc('osascript', ['-l', 'JavaScript', '-e', MACAP_JS], 'окна macOS'); await L.ready; const j = async c => JSON.parse(await L.cmd(c));
  const xf = (c, a, m) => new Promise((ok, bad) => execFile(c, a, {timeout: 60000}, e => e ? bad(new Error(m + ': ' + String(e.message).split('\n')[0])) : ok()));
  return MAP = {L,
    apps: () => j('apps'),
    async run(a) { await xf('open', ['-a', a.path], 'приложение «' + a.name + '» не запустилось');
      for (let i = 0; i < 40; i++) { const pid = +(await L.cmd('pidof ' + JSON.stringify({path: a.path, name: a.name}))); if (pid) return {pid, err: ''}; await wait(250); } return {pid: 0, err: ''}; },
    wins: () => j('wins'),
    kids: async pid => kidsOf(pid, lines(await sh('ps', ['-A', '-o', 'pid=,ppid='])).map(l => l.split(/\s+/).map(Number))),
    front: v => L.cmd('front ' + v.pid), close: v => L.cmd('close ' + v.pid),
    async at(x, y) { return (await j('wins')).find(w => w.alpha > 0 && x >= w.x && x < w.x + w.w && y >= w.y && y < w.y + w.h) || null; },
    focus: async () => +(await L.cmd('focus')), clip: async r => r,
    async grab(r) { if ((await L.cmd('perm')) !== 'yes') throw new Error('нет разрешения «Запись экрана»: Системные настройки → Конфиденциальность и безопасность → Запись экрана — включите помощника');
      const f = path.join(os.tmpdir(), 'dmm-' + crypto.randomBytes(6).toString('hex') + '.png');
      try { await xf('screencapture', ['-x', '-R' + [r.x, r.y, r.w, r.h].map(Math.round).join(','), '-t', 'png', f], 'снимок окна'); return pngDec(await fs.readFile(f)); } finally { fs.rm(f, {force: true}).catch(() => {}); } },
    tree: (pids, w) => j('ui ' + w.v.pid).catch(() => null)
  };
}

// Android: приложение DMM Helper — служба специальных возможностей (Ax.java): касания — жестами, текст — в поле с курсором, элементы окон, снимок экрана;
// ---------- «Разрешения» (запрос 49, решения 2–6): что помощнику можно — переключатель пользователя в окне помощника (cfg.perm); на телефоне (DMM Helper сборки 6) — и возможности телефона
// android — разрешения Android, которые нужны возможности (короткие имена android.permission.*); sp — особое разрешение (окно настроек Android); has — что должно быть у телефона; rs — «Ограниченные настройки» (Android 13+; rs15 — с Android 15)
const PERM_BASE = [
  {id: 'apps', title: 'Нажатия и приложения', what: 'Запускать приложения этого устройства, нажимать и вводить текст в их окнах.', def: true, sp: 'ax', rs: 1},
  {id: 'shot', title: 'Снимок экрана', what: 'Снимок окна приложения или экрана (файл PNG в рабочей папке).', def: true, sp: 'ax', rs: 1},
  {id: 'cmd', title: 'Команды', what: 'Запускать команды, свои инструменты и MCP-серверы на этом устройстве (каждую — с вопросом здесь, если не выбрано «Разрешить всегда»). Команда работает от имени помощника и со всеми его разрешениями.', def: true},
  {id: 'files', title: 'Файлы рабочей папки', what: 'Читать и записывать файлы в рабочей папке помощника.', def: true},
  {id: 'browser', title: 'Браузер для агентов', what: 'Открывать сайты в браузере для агентов, нажимать и вводить на них.', def: true}];
const PERM_HW = [
  {id: 'camera', title: 'Камера: фото', what: 'Снимок задней или передней камерой в рабочую папку.', android: ['CAMERA'], has: 'camera'},
  {id: 'video', title: 'Камера: видео', what: 'Видео заданной длины в рабочую папку.', android: ['CAMERA', 'RECORD_AUDIO'], has: 'camera'},
  {id: 'mic', title: 'Микрофон', what: 'Запись звука заданной длины в файл.', android: ['RECORD_AUDIO']},
  {id: 'speech', title: 'Распознавание речи', what: 'Распознать сказанное в микрофон (служба распознавания речи телефона).', android: ['RECORD_AUDIO']},
  {id: 'sound', title: 'Звук и голос', what: 'Проиграть файл, сказать текст голосом телефона.'},
  {id: 'location', title: 'Местоположение', what: 'Где телефон сейчас (широта, долгота, высота, точность, скорость) и запись маршрута в файл.', android: ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION'], bg: 1},
  {id: 'sensors', title: 'Датчики движения и окружения', what: 'Акселерометр, гироскоп, магнитометр, барометр (давление и высота), свет, приближение и другие, что есть: значения и запись в файл.'},
  {id: 'steps', title: 'Шаги', what: 'Счётчик шагов с включения телефона и шаги за время записи.', android: ['ACTIVITY_RECOGNITION'], has: 'steps'},
  {id: 'body', title: 'Датчики тела', what: 'Пульс и другие датчики тела, если они есть.', android: ['BODY_SENSORS'], has: 'body'},
  {id: 'bluetooth', title: 'Bluetooth', what: 'Включён ли, включить и выключить, сопряжённые устройства, поиск рядом, службы и значения устройств BLE.', android: ['ACCESS_FINE_LOCATION'], has: 'bt', note: 'поиск устройств — с разрешением на местоположение'},
  {id: 'wifi', title: 'Wi‑Fi', what: 'Включён ли, текущая сеть, сети рядом, включить и выключить.', android: ['ACCESS_FINE_LOCATION'], has: 'wifi', note: 'текущая сеть и поиск — с разрешением на местоположение'},
  {id: 'cell', title: 'Мобильная сеть', what: 'Оператор, тип сети, сила сигнала.', android: ['READ_PHONE_STATE', 'ACCESS_FINE_LOCATION'], has: 'tel'},
  {id: 'device', title: 'Вибрация, фонарик, громкость', what: 'Вибрация, фонарик, громкость звука.'},
  {id: 'battery', title: 'Батарея', what: 'Заряд, заряжается ли, температура.'},
  {id: 'clip', title: 'Буфер обмена', what: 'Положить текст в буфер обмена (прочитать его в фоне Android не даёт).'},
  {id: 'alarm', title: 'Будильник и таймер', what: 'Поставить будильник или таймер в приложении часов.'},
  {id: 'settings', title: 'Яркость экрана', what: 'Менять яркость экрана.', sp: 'settings'},
  {id: 'dnd', title: 'Не беспокоить', what: 'Включать и выключать режим «Не беспокоить».', sp: 'dnd'},
  {id: 'contacts', title: 'Контакты', what: 'Читать и добавлять контакты.', android: ['READ_CONTACTS', 'WRITE_CONTACTS']},
  {id: 'calendar', title: 'Календарь', what: 'Читать и добавлять события.', android: ['READ_CALENDAR', 'WRITE_CALENDAR']},
  {id: 'sms', title: 'СМС', what: 'Читать СМС; отправить — каждый раз с вопросом здесь, кому и какой текст.', android: ['READ_SMS', 'SEND_SMS'], has: 'tel', rs15: 1},
  {id: 'calls', title: 'Звонки', what: 'Журнал звонков, ответить на входящий; позвонить — каждый раз с вопросом здесь, кому.', android: ['READ_CALL_LOG', 'CALL_PHONE', 'ANSWER_PHONE_CALLS', 'READ_PHONE_STATE'], has: 'tel'},
  {id: 'pfiles', title: 'Файлы телефона', what: 'Общие папки (фото, загрузки, документы): список, копия в рабочую папку и обратно.', android: ['READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE']},
  {id: 'notifs', title: 'Уведомления других приложений', what: 'Читать текущие и новые уведомления.', sp: 'notifs', rs: 1},
  {id: 'usage', title: 'Использование приложений', what: 'Сколько времени в каком приложении.', sp: 'usage', rs15: 1},
  {id: 'screenrec', title: 'Видео экрана', what: 'Запись экрана заданной длины в файл; Android каждый раз спрашивает «Начать запись».', note: 'Android спросит при каждой записи'},
  {id: 'nfc', title: 'NFC', what: 'Прочитать метку или карту, поднесённую к телефону (окно DMM Helper откроется и попросит поднести; экран включён и разблокирован).', has: 'nfc'},
  {id: 'usb', title: 'USB-устройства', what: 'Устройства через переходник: список, чтение и запись (Android спрашивает про каждое устройство).', has: 'usb'},
  {id: 'overlay', title: 'Поверх других окон', what: 'Не для агентов: с ним DMM Helper сам открывает своё окно из фона для NFC и видео экрана; без него — через уведомление.', sp: 'overlay', rs15: 1}];
const HWV = 6, hwOn = () => DMMAPP && APKV >= HWV; // возможности телефона — со сборки 6
let HWST = null, HWT = 0; // состояние разрешений Android от DMM Helper (команда hw perms), не чаще раза в 1,5 с
async function hwCall(q) { const L = await axOpen(); try { const r = await L.cmd('hw ' + Buffer.from(JSON.stringify(q)).toString('base64')); return JSON.parse(r); } finally { L.end(); } }
async function hwState() { if (!hwOn()) return null; if (HWST && Date.now() - HWT < 1500) return HWST; try { HWST = await hwCall({op: 'perms'}); } catch (e) { HWST = HWST || null; } HWT = Date.now(); return HWST; }
async function permItems() { if (!hwOn()) return PERM_BASE; const st = await hwState(), has = (st && st.has) || {};
  return PERM_BASE.concat(PERM_HW.filter(x => !x.has || has[x.has])); }
const permOn = id => { const p = cfg.perm || {}; if (id in p) return !!p[id]; const x = PERM_BASE.find(y => y.id === id); return !!(x && x.def); };
const PERM_T = id => ((PERM_BASE.concat(PERM_HW)).find(x => x.id === id) || {title: id}).title;
function permNeed(id) { if (!permOn(id)) throw new Error('запрещено в разделе «Разрешения» помощника: ' + PERM_T(id)); }
const SPGO = {ax: 'dmm-set:ax', notifs: 'dmm-set:notifs', usage: 'dmm-set:usage', settings: 'dmm-set:settings', dnd: 'dmm-set:dnd', overlay: 'dmm-set:overlay'};
const RSN = 'Если Android пишет «Ограниченная настройка»: Настройки → Приложения → DMM Helper → ⋮ → «Разрешить ограниченные настройки».';
async function permList() { const st = await hwState(), A = (st && st.perm) || {}, S = (st && st.sp) || {}, sdk = (st && st.sdk) || 0;
  return (await permItems()).map(x => { const r = {id: x.id, title: x.title, what: x.what, on: permOn(x.id)};
    if (!DMMAPP) return r;
    if (x.sp && (x.sp !== 'ax' || st)) { const ok = !!S[x.sp]; r.android = {st: ok ? 'ok' : 'no', set: true, go: SPGO[x.sp]}; if (!ok && ((x.rs && sdk >= 33) || (x.rs15 && sdk >= 35))) { r.android.note = RSN; r.android.more = {t: 'Открыть DMM Helper в настройках', go: 'dmm-set:app'}; } }
    else if (x.android && st) { const ok = x.android.every(n => A[n]); r.android = {st: ok ? 'ok' : 'no', go: 'dmm-perm:' + x.android.join(','), note: x.note || ''};
      if (!ok && x.rs15 && sdk >= 35) { r.android.note = RSN; r.android.more = {t: 'Открыть DMM Helper в настройках', go: 'dmm-set:app'}; }
      if (ok && x.bg && !S.bgloc) { r.android.note = 'маршрут после перезапуска помощника пишется только при «Разрешать всегда»'; r.android.more = {t: 'Открыть настройки («Разрешать всегда»)', go: 'dmm-set:app'}; } }
    else if (x.note) r.android = {st: 'info', note: x.note};
    return r; }); }
// переключатели — и в DMM Helper: служба не выполняет команду выключенной возможности, даже пришедшую мимо этой проверки (решение 6)
async function hwSync() { if (!DMMAPP) return; const p = {}; for (const x of PERM_BASE.concat(PERM_HW)) p[x.id] = permOn(x.id); if (APKV >= HWV) await hwCall({op: 'set', perm: p}); }
// действие агента с возможностью телефона: проверка переключателя, вопрос перед СМС и звонком, файлы — в рабочей папке; своя связь со службой (долгие команды не держат касания)
const HWEXT = {camera: '.jpg', video: '.mp4', mic: '.m4a', screenrec: '.mp4', location: '.csv', sensors: '.csv', steps: '.csv', body: '.csv'};
H['/hw'] = async (b, o) => {
  if (!hwOn()) throw new Error(DMMAPP ? 'возможности телефона — с DMM Helper сборки ' + HWV + ': она придёт сама' : 'возможности телефона — только у помощника в DMM Helper на Android');
  const cap = String(b.cap || ''), op = String(b.op || ''); if (!PERM_HW.some(x => x.id === cap)) throw new Error('нет такой возможности: ' + cap); permNeed(cap);
  const a = Object.assign({}, b.args || {});
  if (cap === 'sms' && op === 'send') { if ((await ask(o, 'hw', 'Отправить СМС', 'Кому: ' + String(a.to || '') + '\nТекст: ' + String(a.text || ''))) === 'deny') throw new Error('отправка СМС запрещена пользователем'); }
  if (cap === 'calls' && op === 'dial') { if ((await ask(o, 'hw', 'Позвонить', 'Кому: ' + String(a.number || ''))) === 'deny') throw new Error('звонок запрещён пользователем'); }
  for (const k of ['file', 'src', 'dst']) if (a[k] != null && !(cap === 'pfiles' && ((op === 'copy_in' && k === 'src') || (op === 'copy_out' && k === 'dst')))) a[k] = within(a[k]); // путь в рабочей папке; путь общей папки телефона проверяет служба
  if (HWEXT[cap] && ['photo', 'video', 'record', 'track_start', 'rec'].includes(op) && !a.file) { await fs.mkdir(path.join(DIR, 'phone'), {recursive: true}); a.file = path.join(DIR, 'phone', cap + '-' + new Date().toISOString().replace(/[:.]/g, '-') + HWEXT[cap]); }
  if (a.file) await fs.mkdir(path.dirname(a.file), {recursive: true});
  const r = await hwCall({op: 'run', cap, act: op, args: a});
  if (r && r.file) r.file = path.relative(DIR, r.file) || r.file; return r;
};
// связь — строками по 127.0.0.1 (порт и ключ — DMM_AX от приложения); «процесс» окна — пакет приложения
let AXL = null;
async function axLink() {
  if (AXL && !AXL.dead) return AXL;
  return AXL = await axOpen();
}
// новая связь со службой DMM Helper: свои команды, свой порядок ответов (команде Termux — своя, чтобы долгая команда не держала касания)
async function axOpen() {
  const [port, key] = AXK.split(' ');
  if (!port || !key) throw new Error('приложения на этом устройстве: нужен DMM Helper для Android — страница DMM: «Компьютер» → «Установить помощника» → Android');
  const so = await new Promise((ok, bad) => { const c = net.connect(+port, '127.0.0.1'); c.once('connect', () => ok(c)); c.once('error', e => bad(new Error('приложения телефона: нет связи со службой DMM Helper: ' + e.message))); });
  const q = [], X = {dead: false}; let buf = '';
  const end = () => { X.dead = true; q.splice(0).forEach(w => w.bad(new Error('приложения телефона: связь со службой DMM Helper прервалась'))); };
  so.setEncoding('utf8'); so.on('close', end); so.on('error', end);
  so.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); const w = q.shift(); if (w) l[0] === '!' ? w.bad(new Error(l.slice(1))) : w.ok(l); } });
  X.cmd = l => new Promise((ok, bad) => { if (X.dead) return bad(new Error('приложения телефона: служба DMM Helper не отвечает')); q.push({ok, bad}); so.write(l + '\n'); });
  X.end = () => so.destroy();
  await X.cmd(key); return X;
}
// палец вместо курсора: path — куда палец передвинут (прижат — путь жеста), btn — прижать и отпустить (касание или жест по пути),
// колесо — проводка пальцем; клавиши — действия поля ввода (Escape — «Назад»); Ctrl+A — выделить всё поле
const AKEY = {Enter: 'enter', Tab: 'tab', Escape: 'back', Backspace: 'del -1', Delete: 'del 1', Space: 'text ' + Buffer.from(' ').toString('base64'),
  ArrowLeft: 'move left', ArrowRight: 'move right', ArrowUp: 'move up', ArrowDown: 'move down'};
async function andIn() {
  const L = await axLink(), [sw, sh] = (await L.cmd('size')).split(' ').map(Number);
  let fx = sw / 2, fy = sh / 2, dn = null, mods = 0;
  const pt = p => p.map(([x, y]) => Math.round(x) + ' ' + Math.round(y)).join(' ');
  return {
    get dead() { return L.dead; },
    pos: async () => [fx, fy],
    path: async pts => { for (const [x, y, t] of pts) { await wait(t); fx = x; fy = y; if (dn) dn.p.push([x, y]); } },
    btn: async d => { if (d) { dn = {t: Date.now(), p: [[fx, fy]]}; return; } if (!dn) return; const g = dn; dn = null; await L.cmd('gest ' + Math.round(Math.max(40, Date.now() - g.t)) + ' ' + pt(g.p)); },
    wheel: async n => { const y1 = Math.max(2, Math.min(sh - 2, fy + (n > 0 ? -1 : 1) * Math.min(250, sh / 4)));
      await L.cmd('gest ' + Math.round(rnd(280, 420)) + ' ' + pt([[fx, fy], [fx + rnd(-4, 4), (fy + y1) / 2], [fx + rnd(-8, 8), y1]])); },
    key: async (k, d) => { if (k.m) { mods = d ? mods | k.m : mods & ~k.m; return; } if (!d) return;
      const c = AKEY[k.code]; if (!c) throw new Error('на телефоне нет клавиши ' + k.code); await L.cmd(c); },
    char: async ch => { if (mods & 6) { if (ch.toLowerCase() !== 'a') throw new Error('на телефоне нет сочетания Ctrl+' + ch); await L.cmd('selall'); return; }
      await L.cmd('text ' + Buffer.from(ch).toString('base64')); },
    done: async () => {}
  };
}
// приложения телефона: с иконкой на экране; запуск и вывод вперёд — по пакету; закрыть — «Домой»
let AAP = null;
async function andAp() {
  const L = await axLink(); if (AAP && AAP.L === L) return AAP;
  const j = async c => JSON.parse(await L.cmd(c));
  return AAP = {L,
    apps: async () => (await j('apps')).sort((a, b) => a.name.localeCompare(b.name)),
    kids: async p => new Set([p]),
    run: async a => { await L.cmd('run ' + a.pkg); return {pid: a.pkg, err: ''}; },
    wins: () => j('wins'),
    front: v => L.cmd('run ' + v.pid), lift: p => L.cmd('run ' + p), close: () => L.cmd('home'),
    at: (x, y) => j('at ' + Math.round(x) + ' ' + Math.round(y)), focus: () => L.cmd('focus'),
    clip: async r => { const [sw, sh] = (await L.cmd('size')).split(' ').map(Number), x0 = Math.max(0, r.x), y0 = Math.max(0, r.y), x1 = Math.min(sw, r.x + r.w), y1 = Math.min(sh, r.y + r.h);
      return {x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0)}; },
    grab: async r => pngDec(Buffer.from(await L.cmd('shot ' + [r.x, r.y, r.w, r.h].map(Math.round).join(' ')), 'base64')),
    tree: (pids, w) => j('tree ' + w.v.id).catch(() => null)
  };
}

const AP = new Map(), AACT = {click: 'нажать', type: 'ввести текст', key: 'нажать клавишу', scroll: 'прокрутить колесом'};
const apBack = () => TERMUX ? andAp() : WIN ? winAp() : MAC ? macAp() : lnxAp();
// окно сессии v — верхнее окно её процессов; вид — оно и всплывающие окна над ним (меню, подсказки): снимок и координаты для нейросети — от угла вида
// на телефоне окно ушедшего с экрана приложения не видно — приложение выводится вперёд (lift)
async function apWin(s, A, up) {
  if (!s.dead && !alive(s.pid)) s.dead = 'приложение сессии «' + s.nm + '» закрыто (процесс ' + s.pid + ' завершён)';
  if (s.dead) throw new Error(s.dead);
  s.pids = await A.kids(s.pid); const L = (await A.wins()).filter(w => w.vis && w.w > 1 && w.h > 1);
  const i = L.findIndex(w => !w.pop && s.pids.has(w.pid));
  if (i < 0 && A.lift && !up) { await A.lift(s.pid); await wait(rnd(600, 900)); return apWin(s, A, true); }
  if (i < 0) throw new Error('у приложения сессии «' + s.nm + '» нет открытого окна');
  const v = L[i], cross = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const pops = L.slice(0, i).filter(w => w.pop && (s.pids.has(w.pid) || !w.pid) && cross(w, v)), R = [v].concat(pops);
  const x0 = Math.min(...R.map(w => w.x)), y0 = Math.min(...R.map(w => w.y)), x1 = Math.max(...R.map(w => w.x + w.w)), y1 = Math.max(...R.map(w => w.y + w.h));
  return {v, pops, view: await A.clip({x: x0, y: y0, w: x1 - x0, h: y1 - y0})};
}
// запуск: окно нового процесса или его потомка; приложение отдало запуск уже работающему — новое окно другого процесса, иначе — вышедшее вперёд
async function apLaunch(A, a) {
  const L0 = await A.wins(), before = new Set(L0.map(w => w.id)), top0 = (L0.find(w => w.vis && !w.pop) || {}).id, r = await A.run(a), t0 = Date.now();
  for (;;) {
    await wait(250); if (r.err) throw new Error('приложение «' + a.name + '» не запустилось: ' + r.err);
    const L = (await A.wins()).filter(w => w.vis && !w.pop && w.w > 1 && w.h > 1 && w.pid && w.pid !== process.pid), dt = Date.now() - t0;
    if (alive(r.pid)) { const K = await A.kids(r.pid); if (L.some(v => K.has(v.pid))) return r.pid; }
    if (dt > 1500) { const w = L.find(v => !before.has(v.id)); if (w) return w.pid; }
    if (dt > 8000 && L[0] && L[0].id !== top0) return L[0].pid;
    if (dt > 30000) { if (alive(r.pid)) try { process.kill(r.pid); } catch (e) {} throw new Error('окно приложения «' + a.name + '» не появилось за 30 с'); }
  }
}
// закрыть: окна — как кнопкой «закрыть»; не закрылось за 3 с — завершить процесс
async function apEnd(s, A) {
  s.end = true; if (typeof s.pid === 'string') { await A.close({pid: s.pid}).catch(() => {}); return; } // Android: приложение — с экрана («Домой»), закрывает его система
  if (!alive(s.pid)) return;
  try { const K = await A.kids(s.pid); for (const w of (await A.wins()).filter(w => !w.pop && K.has(w.pid))) await A.close(w).catch(() => {}); } catch (e) {}
  for (let i = 0; i < 30 && alive(s.pid); i++) await wait(100);
  for (const sg of ['SIGTERM', 'SIGKILL']) { if (!alive(s.pid)) break; try { process.kill(s.pid, sg); } catch (e) {} for (let i = 0; i < 20 && alive(s.pid); i++) await wait(100); }
}
// окно сессии — вперёд, если фокус не у неё; действия — по очереди с действиями других сессий
const apFront = async (s, A) => { let w = await apWin(s, A);
  if (!s.pids.has(await A.focus().catch(() => 0))) { await A.front(w.v); await wait(rnd(200, 350)); w = await apWin(s, A);
    if (!s.pids.has(await A.focus().catch(() => 0))) throw new Error('окно приложения не выходит на передний план'); }
  return w; };
const apDo = (s, A, fn) => osLock(async () => { const X = await osIn(), w = await apFront(s, A); try { return await fn(X, w); } finally { await X.done(); } });
// цель: элемент из последнего списка элементов (ui) или точка (x, y — от угла вида); точка на элементе — не точно в центре, как рукой
function apPt(s, w, b) {
  const V = w.view;
  if (b.ui != null) { const e = s.ui && s.ui.win === w.v.id ? s.ui.items[+b.ui] : null; if (!e) throw new Error('элемент окна не найден: окно изменилось');
    const dx = w.v.x - s.ui.x, dy = w.v.y - s.ui.y, q = t => Math.max(-0.3, Math.min(0.3, t)); // окно сдвинули — элементы вместе с ним
    const x0 = Math.max(e.x + dx, V.x), y0 = Math.max(e.y + dy, V.y), x1 = Math.min(e.x + dx + e.w, V.x + V.w), y1 = Math.min(e.y + dy + e.h, V.y + V.h);
    if (x1 <= x0 || y1 <= y0) throw new Error('элемент за краем окна'); const ww = x1 - x0, hh = y1 - y0;
    return {x: x0 - V.x + ww / 2 + q(gss() / 6) * ww, y: y0 - V.y + hh / 2 + q(gss() / 6) * hh, w: Math.min(ww, hh)}; }
  const x = +b.x, y = +b.y; if (!isFinite(x) || !isFinite(y) || x < 0 || y < 0 || x > V.w || y > V.h) throw new Error('точка вне окна');
  return {x, y, w: 16};
}
// курсор — к точке, как рукой; под точкой должно быть окно сессии
async function apGo(s, A, X, w, t) {
  const sx = w.view.x + t.x, sy = w.view.y + t.y, o = await A.at(sx, sy);
  if (!o || !(s.pids.has(o.pid) || w.pops.some(p => p.id === o.id || p.top === o.id))) throw new Error('точку закрывает другое окно');
  const p = await X.pos(); let pts = reach(p[0], p[1], sx, sy, t.w); if (!pts.length) pts = trail(p[0], p[1], p[0] + 2, p[1] + 1, 4).concat(trail(p[0] + 2, p[1] + 1, sx, sy, 4));
  await X.path(pts); const q = await X.pos(); if (Math.hypot(q[0] - sx, q[1] - sy) > 3) throw new Error('курсор не встаёт на точку');
}
const apClick = async (s, A, X, w, t) => { await apGo(s, A, X, w, t); await wait(rnd(60, 160)); await X.btn(1); await wait(rnd(50, 130)); await X.btn(0); };
const apTap = async (X, k) => { await X.key(KEYS[k], 1); await wait(rnd(50, 120)); await X.key(KEYS[k], 0); };
// элементы вида — на экране; запоминаются для действий по номеру
async function apUi(s, A, w) {
  // только что запущенное приложение появляется на шине доступности не сразу — ждём до 3 с от запуска
  let T; for (;;) { T = await A.tree(s.pids, w); if ((T && T.length) || !(Date.now() - s.t0 < 3000)) break; await wait(200); }
  if (!T) throw new Error('у приложения нет доступа к элементам окна');
  const V = w.view, items = T.filter(e => e.w > 0 && e.h > 0 && e.x < V.x + V.w && V.x < e.x + e.w && e.y < V.y + V.h && V.y < e.y + e.h);
  s.ui = {win: w.v.id, x: w.v.x, y: w.v.y, items}; return items;
}
const apOne = e => String(e.text || (e.value != null && e.value !== '' ? e.value : '') || e.name || '').trim();
const apText = L => { const o = []; for (const e of L) for (const t of [e.text, e.value, !e.text && !(e.nch > 0) ? e.name : '']) { const x = String(t == null ? '' : t).trim(); if (x && o[o.length - 1] !== x) o.push(x); } return o.join('\n'); };
H['/app'] = async (b, o) => {
  permNeed('apps'); if (b && (b.op === 'shot' || b.op === 'see')) permNeed('shot');
  const op = String(b.op || ''), A = await apBack();
  if (op === 'apps') return {apps: [...new Set((await A.apps()).map(x => x.name))]};
  if (op === 'list') return {sessions: [...AP.values()].filter(x => x.o === o && !x.dead && alive(x.pid)).map(x => x.id)};
  const id = String(b.session || '').trim().slice(0, 300); if (!id) throw new Error('не указана сессия');
  const key = o + '|' + id, nm = id.split('|').pop(); let s = AP.get(key);
  if (op === 'close') { if (s) { await apEnd(s, A); AP.delete(key); } return {closed: !!s}; }
  // начать сессию: идёт и окно открыто — та же; иначе — запуск (приложение закрыли — новая сессия)
  if (op === 'start') {
    if (s && !s.dead && alive(s.pid)) { try { await apWin(s, A); return {session: nm, app: s.app, pid: s.pid, started: false}; } catch (e) {} }
    const q = String(b.app || '').trim(), lq = q.toLowerCase(); if (!q) throw new Error('не указано приложение');
    const L = await A.apps(), a = L.find(x => x.name.toLowerCase() === lq) || L.find(x => x.name.toLowerCase().includes(lq));
    if (!a) throw new Error('приложения «' + q + '» на устройстве нет');
    await sesAsk(o, 'Начать сессию приложения', 'Сессия: ' + nm + '\nПриложение: ' + a.name, true);
    const pid = await apLaunch(A, a); s = {id, o, nm, app: a.name, pid, pids: new Set([pid]), t0: Date.now()}; AP.set(key, s);
    return {session: nm, app: a.name, pid, started: true};
  }
  if (!s) throw new Error('сессия «' + nm + '» не начата: сначала «Приложение: начать сессию»');
  if (s.dead) throw new Error(s.dead);
  if (AACT[op] && !(op === 'type' && b.aid && s.aid === b.aid)) await sesAsk(o, 'Приложение: ' + AACT[op], 'Сессия: ' + nm + '\nПриложение: ' + s.app + (b.desc ? '\n' + b.desc : ''), false);
  if (op === 'type') s.aid = b.aid; // части одного ввода — одно подтверждение
  // снимок вида для нейросети: k — пикселей снимка на пиксель вида; окно — вперёд, чтобы было видно
  if (op === 'see') {
    const go = async w => { const V = w.view, k = Math.min(1, (+b.max || 1280) / V.w, Math.sqrt((+b.mp || 1.1e6) / (V.w * V.h))), r = {w: V.w, h: V.h, k, title: w.v.title, app: s.app};
      if (b.img === false) return r; const im = await A.grab(V), sm = shrink(im, Math.max(1, Math.round(V.w * k)) / im.w); r.k = sm.w / V.w; r.png = pngEnc(sm).toString('base64'); return r; };
    return b.img === false ? go(await apWin(s, A)) : osLock(async () => go(await apFront(s, A))); }
  // элементы вида со словами из q (пусто — все с текстом): номер, роль, название, текст, значение, рамка от угла вида, состояние
  if (op === 'ui') { const w = await apWin(s, A), L = await apUi(s, A, w), V = w.view, words = String(b.q || '').toLowerCase().split(/\s+/).filter(Boolean), cut = (v, n) => v == null || v === '' ? undefined : String(v).replace(/\s+/g, ' ').trim().slice(0, n) || undefined;
    const M = L.map((e, i) => ({e, i, m: words.filter(x => [e.role, e.name, e.text, e.value].join(' ').toLowerCase().includes(x)).length})).filter(x => words.length ? x.m : apOne(x.e)).sort((a, c) => c.m - a.m);
    return {n: M.length, items: M.slice(0, 40).map(({e, i}) => ({i, role: e.role, name: cut(e.name, 80), text: cut(e.text, 80), value: cut(e.value, 80), x: Math.round(e.x - V.x), y: Math.round(e.y - V.y), w: Math.round(e.w), h: Math.round(e.h),
      focused: e.focused || undefined, checked: e.checked || undefined, selected: e.selected || undefined, editable: e.editable || undefined, disabled: e.disabled || undefined}))}; }
  // текст: элемента (ui), элемента в точке (x, y) или окна; нет доступа к элементам — noui (текст читает нейросеть по снимку)
  if (op === 'read') { const w = await apWin(s, A), mx = Math.max(500, Math.min(200000, +b.max || 30000)), r = {title: w.v.title};
    if (b.ui != null) { const e = s.ui && s.ui.win === w.v.id ? s.ui.items[+b.ui] : null; if (!e) throw new Error('элемент окна не найден: окно изменилось'); return Object.assign(r, {text: apOne(e).slice(0, mx)}); }
    let L; try { L = await apUi(s, A, w); } catch (e) { return Object.assign(r, {noui: true}); }
    if (b.x != null) { const px = w.view.x + +b.x, py = w.view.y + +b.y, e = L.filter(e => px >= e.x && px < e.x + e.w && py >= e.y && py < e.y + e.h && apOne(e)).sort((a, c) => a.w * a.h - c.w * c.h)[0];
      return e ? Object.assign(r, {text: apOne(e).slice(0, mx)}) : Object.assign(r, {noui: true}); }
    const t = apText(L); return t ? Object.assign(r, {text: t.slice(0, mx)}) : Object.assign(r, {noui: true}); }
  if (op === 'scroll') return apDo(s, A, async (X, w) => { await apGo(s, A, X, w, {x: w.view.w * rnd(0.35, 0.65), y: w.view.h * rnd(0.35, 0.65), w: 300}); await wait(rnd(80, 200));
    const n = Math.max(1, Math.round(Math.abs(+b.dy || 0) / 100)); for (let j = 0; j < n; j++) { await X.wheel(+b.dy < 0 ? -1 : 1); await wait(rnd(30, 80)); if (j % 5 === 4) await wait(rnd(120, 300)); }
    await wait(300); return {scrolled: n}; });
  if (op === 'click') return apDo(s, A, async (X, w) => { await apClick(s, A, X, w, apPt(s, w, b)); await wait(rnd(250, 500)); return {clicked: true}; });
  // ввод: нажать на поле, стереть прежнее (выделить всё, Backspace), печатать по клавише; фокус ушёл к другому окну — стоп
  if (op === 'type') return apDo(s, A, async (X, w) => {
    if (b.ui != null || b.x != null) { await apClick(s, A, X, w, apPt(s, w, b)); await wait(rnd(150, 350));
      if (b.clear !== false) { await X.key(KEYS[MODK], 1); await wait(rnd(40, 90)); await X.char('a'); await wait(rnd(20, 60)); await X.key(KEYS[MODK], 0); await wait(rnd(80, 200)); await apTap(X, 'Backspace'); await wait(rnd(100, 250)); } }
    const v = [...String(b.value ?? '')];
    for (let i = 0; i < v.length; i++) {
      if (i % 8 === 0 && !s.pids.has(await A.focus().catch(() => 0))) throw new Error('окно приложения потеряло фокус — ввод остановлен');
      if (v[i] === '\n') await apTap(X, 'Enter'); else if (v[i] === '\t') await apTap(X, 'Tab'); else await X.char(v[i]);
      await wait(gap(v[i]));
    }
    if (b.enter) { await wait(rnd(150, 400)); await apTap(X, 'Enter'); }
    return {typed: v.length}; });
  if (op === 'key') { const k = String(b.key || 'Enter'); if (!KEYS[k] || KEYS[k].m) throw new Error('клавиша: Enter, Tab, Escape, Backspace, Delete, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight');
    return apDo(s, A, async X => { await apTap(X, k); await wait(rnd(150, 300)); return {key: k}; }); }
  if (op === 'shot') { const im = await osLock(async () => A.grab((await apFront(s, A)).view)), f = within(b.path || 'screenshots/' + nm.replace(/[^\wЀ-ӿ.-]+/g, '_') + '-' + Date.now() + '.png');
    await fs.mkdir(path.dirname(f), {recursive: true}); await fs.writeFile(f, pngEnc(im)); return {path: path.relative(DIR, f)}; }
  throw new Error('действие: start, see, ui, scroll, click, type, key, read, shot, close');
};
// запрос 30, решение 5: сессия блокируется на время одного действия — действия одной сессии идут по одному в порядке прихода (очередь — здесь, на устройстве сессии), разных сессий — параллельно; «закрыть» не ждёт, чтобы зависшую сессию можно было закрыть
const LOCKS = new Map();
const sesLock = (key, fn) => { const prev = LOCKS.get(key) || Promise.resolve(), run = prev.then(fn), tail = run.then(() => {}, () => {}); LOCKS.set(key, tail); tail.then(() => { if (LOCKS.get(key) === tail) LOCKS.delete(key); }); return run; };
const sesWrap = p => { const f = H[p]; H[p] = (b, o) => { const id = String((b && b.session) || '').trim().slice(0, 300); return id && !['list', 'browsers', 'apps', 'close'].includes(String((b && b.op) || '')) ? sesLock(p + '|' + o + '|' + id, () => f(b, o)) : f(b, o); }; };
sesWrap('/browser'); sesWrap('/app');

// ---------- таймеры DMM: сроки страницы (по сайту); запрос раз в 30 с — знак, что страница открыта
H['/timers'] = async (b, o) => {
  let u; try { u = new URL(String(b.url || '')); } catch (e) { throw new Error('неверный адрес страницы'); }
  if (u.origin !== o) throw new Error('адрес страницы не с этого сайта');
  const old = (cfg.timers || {})[o], was = new Map(((old && old.items) || []).map(x => [x.id + '|' + x.next, x.opened]));
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 500).map(x => ({id: String(x.id).slice(0, 300), next: +x.next || 0, label: String(x.label || '').slice(0, 300)}))
    .filter(x => x.next > 0).map(x => Object.assign(x, was.get(x.id + '|' + x.next) ? {opened: true} : {}));
  cfg.timers = Object.assign(cfg.timers || {}, {[o]: {url: u.origin + u.pathname, seen: Date.now(), items}}); await saveCfg(); return {ok: true};
};
// срок наступил, а страница закрыта — открыть её (она сама запустит блок); каждый срок — один раз
setInterval(() => {
  const now = Date.now();
  Object.values(cfg.timers || {}).forEach(T => {
    if (now - T.seen < 90000) return;
    const due = T.items.filter(x => x.next <= now && !x.opened); if (!due.length) return;
    due.forEach(x => { x.opened = true; }); T.seen = now; saveCfg();
    console.log('Таймер: ' + due.map(x => x.label).join('; ') + ' — открываю ' + T.url); openUrl(T.url);
  });
}, 15000).unref();

// ---------- сеть устройств пользователя (запрос 30, решения 7, 11, 12; запрос 33, уточнение 18.12.2026): помощники с общим паролем сети знают адреса друг друга;
// страница входит по адресу любого устройства сети и паролю — и получает все устройства сети. Пароль не хранится: из него и общей соли сети —
// хеш входа и ключ сети; ключом подписаны сообщения устройств друг другу и токен страницы (действует на всех устройствах сети, до смены пароля).
// Устройства обмениваются адресами каждые 15 с (адрес Cloudflare меняется при перезапуске — новый узнают остальные)
if (!cfg.seenV) { cfg.seenV = Object.keys(cfg.tokens || {}).length || (cfg.net && cfg.net.salt) || cfg.own || (cfg.rules || []).length ? VERSION - 1 : VERSION; await saveCfg(); } // первый запуск — изменений не показываем, только запоминаем версию; помощник, обновившийся с версии без журнала (есть подключения, сеть, правила), — показываем изменения этой версии (запрос 45, решение 4)
if (!cfg.net) cfg.net = {};
if (!cfg.net.id) { cfg.net.id = crypto.randomBytes(8).toString('hex'); await saveCfg(); }
const scr = (p, s) => new Promise((ok, bad) => crypto.scrypt(String(p), String(s), 32, (e, k) => e ? bad(e) : ok(k.toString('hex'))));
const netSec = async (p, salt) => ({salt, hash: await scr(p, salt + '|login'), key: await scr(p, salt + '|net')});
const hm = (k, s) => crypto.createHmac('sha256', Buffer.from(k, 'hex')).update(s).digest('hex');
const same = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const netOn = () => !!(cfg.net.salt && cfg.net.hash && cfg.net.key);
// свой временный адрес и свой постоянный — один сайт (решение 10 запроса 33): страница на пересылке шлёт POST с Origin пересылки, а GET без Origin приходит на временный адрес;
// токен выдаётся для сайта как есть (его проверяют и другие устройства сети), здесь он подходит и для второго своего адреса
const selfO = o => !!o && (o === NET.url || (!!cfg.own && o === cfg.own)), selfAlt = o => selfO(o) ? [o, o === NET.url ? cfg.own : NET.url].filter(Boolean) : [o];
const netTok = o => { const r = crypto.randomBytes(16).toString('hex'); return 'n' + r + '.' + hm(cfg.net.key, 'tok|' + r + '|' + o); };
const netTokOk = (t, o) => { const m = /^n([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(t || ''); return !!(m && netOn() && selfAlt(o).some(x => same(m[2], hm(cfg.net.key, 'tok|' + m[1] + '|' + x)))); };
const okNet = u => /^https:\/\/(?![\d.]+(:\d+)?$)[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/i.test(u) && !/\.(local|localhost|lan|home|internal)(:\d+)?$/i.test(u);
let netFails = 0, netLock = 0; const SEEN = {}, VIA = {};
const netBad = () => { if (++netFails >= 5) { netFails = 0; netLock = Date.now() + 60000; } }; // подбор пароля: 5 неверных — минута ожидания
const myName = async () => { const d = await DEVP; return d && d.name ? d.name + (d.user ? ' (' + d.user + ')' : '') : os.hostname(); };
const netAt = () => { if (NET.url && cfg.net.url !== NET.url) { cfg.net.url = NET.url; cfg.net.urlAt = Date.now(); saveCfg(); } return cfg.net.urlAt || 0; };
async function netDevs() {
  const me = {id: cfg.net.id, name: await myName(), url: ownUse() ? cfg.own : NET.url, cf: NET.url, me: true, online: !!(NET.url || cfg.own)};
  return [me].concat(Object.entries(cfg.net.peers || {}).map(([id, p]) => ({id, name: p.name, url: p.own || p.url, cf: p.url, via: VIA[id] || '', online: Date.now() - (SEEN[id] || 0) < 45000})));
}
async function netMsg() { return JSON.stringify({id: cfg.net.id, name: await myName(), url: NET.url, at: netAt(), ts: Date.now(), own: isRelay() ? '' : cfg.own || '', lan: lanUrls(),
  peers: Object.entries(cfg.net.peers || {}).map(([id, p]) => ({id, name: p.name, url: p.url, at: p.at, own: p.own || '', lan: p.lan || []})), gone: cfg.net.gone || {}, dv: dataDv(), fv: Object.keys(FILES)}); }
// сообщение устройства сети {m, s}: подпись ключом сети и время (±2 мин); верное — адреса в свой список; direct — от самого устройства (оно в сети)
function netGot(j, direct) {
  if (!netOn() || !j || typeof j.m !== 'string' || !same(j.s, hm(cfg.net.key, 'peer|' + j.m))) return null;
  let m; try { m = JSON.parse(j.m); } catch (e) { return null; }
  if (Math.abs(Date.now() - +m.ts) > 120000 || !m.id || m.id === cfg.net.id) return null;
  const P = cfg.net.peers || (cfg.net.peers = {}), G = cfg.net.gone || (cfg.net.gone = {}); let ch = false;
  for (const [id, t] of Object.entries(m.gone || {})) if (id !== cfg.net.id && !G[id]) { G[id] = +t || Date.now(); if (P[id]) delete P[id]; ch = true; }
  // own — свой постоянный адрес, lan — адреса в домашней сети (решение 11): от самого устройства — всегда, из чужого списка — с новым адресом Cloudflare
  const ad = (p, x) => { const o = okNet(String(x.own || '')) ? String(x.own) : '', l = (Array.isArray(x.lan) ? x.lan : []).map(String).filter(okLan).slice(0, 4);
    if (p.own !== o || JSON.stringify(p.lan || []) !== JSON.stringify(l)) { p.own = o; p.lan = l; ch = true; } };
  const put = (id, x, self) => { if (!id || id === cfg.net.id || G[id] || !okNet(String(x.url || ''))) return; let p = P[id];
    if (!p || +x.at > p.at) { P[id] = p = {name: String(x.name || '').slice(0, 200), url: String(x.url), at: +x.at || 0, own: (p && p.own) || '', lan: (p && p.lan) || []}; ch = true; ad(p, x); }
    else if (self) ad(p, x); };
  put(m.id, m, direct); if (direct && !G[m.id]) SEEN[m.id] = Date.now();
  for (const x of m.peers || []) put(x.id, x, false);
  if (ch) saveCfg();
  return m;
}
async function netPost(url, pth, b, ms) {
  if (!okNet(url)) throw new Error('нужен интернет-адрес устройства https://…');
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms || 15000);
  try { const r = await fetch(url + pth, {method: 'POST', headers: {'content-type': 'application/json', 'x-dmm-relay': '1'}, body: JSON.stringify(b), signal: ac.signal, redirect: 'manual'});
    return await r.json().catch(() => ({error: 'устройство ' + url + ' ответило ' + r.status})); }
  catch (e) { throw new Error('нет связи с ' + url); } finally { clearTimeout(t); }
}
// ---------- домашняя сеть и свой постоянный адрес (запрос 30, решение 11): устройство сети пробует адреса другого по порядку —
// домашняя сеть, свой постоянный, Cloudflare. В домашней сети — только сообщения устройств сети (адреса и снимки страниц), по http на порт --port + 2;
// всё сообщение зашифровано ключом сети (AES-256-GCM): в домашней сети нет https, а в снимках — ключи нейросетей
const LANP = PORT + 2, NOLAN = argv.includes('--no-lan');
const okLan = u => { const m = /^http:\/\/(\d+\.\d+\.\d+\.\d+):(\d+)$/.exec(String(u || '')); if (!m) return false;
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(m[1]) || (process.env.DMM_LAN_TEST === '1' && m[1] === '127.0.0.1'); }; // 127.0.0.1 — только в тестах
let lanSrv = null, lanUp = false;
const lanUrls = () => !lanUp ? [] : process.env.DMM_LAN_TEST === '1' ? ['http://127.0.0.1:' + LANP]
  : Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => 'http://' + a.address + ':' + LANP).filter(okLan).slice(0, 4);
const lanKey = () => Buffer.from(hm(cfg.net.key, 'lan'), 'hex');
const lanEnc = o => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', lanKey(), iv), d = Buffer.concat([c.update(JSON.stringify(o)), c.final()]);
  return {e: Buffer.concat([iv, c.getAuthTag(), d]).toString('base64')}; };
const lanDec = j => { try { const b = Buffer.from(String(j && j.e || ''), 'base64'); if (b.length < 29) return null;
  const c = crypto.createDecipheriv('aes-256-gcm', lanKey(), b.subarray(0, 12)); c.setAuthTag(b.subarray(12, 28)); return JSON.parse(Buffer.concat([c.update(b.subarray(28)), c.final()]).toString()); } catch (e) { return null; } };
async function lanPost(url, pth, b, ms) {
  if (!okLan(url)) throw new Error('не адрес домашней сети');
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms || 4000);
  try { const r = await fetch(url + '/lan', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(lanEnc({p: pth, b})), signal: ac.signal, redirect: 'manual'});
    const j = lanDec(await r.json()); if (!j) throw new Error('неверный ответ'); return j; }
  catch (e) { throw new Error('нет связи с ' + url); } finally { clearTimeout(t); }
}
// приём в домашней сети: только сообщения устройств сети, ответ — зашифрованный; не расшифровалось — как неверный пароль
const LAN_P = ['/net/peer', '/net/data', '/net/data/get', '/net/srv', '/net/file/get'];
function lanStart() {
  if (NOLAN || lanSrv || !netOn()) return;
  const srv = lanSrv = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/lan' || !netOn()) return send(res, 404, {error: 'нет такого действия'});
      if (Date.now() < netLock) return send(res, 429, {error: 'подождите минуту'});
      const q = lanDec(await body(req)); if (!q || !LAN_P.includes(q.p)) { netBad(); return send(res, 403, {error: 'неверный пароль сети'}); }
      const [c, j] = await netApi(q.p, q.b || {}, 'lan'); send(res, c, lanEnc(j));
    } catch (e) { send(res, 500, {error: 'ошибка'}); }
  });
  srv.on('error', e => { console.log('Домашняя сеть: порт ' + LANP + ' занят или недоступен (' + e.code + ') — устройства сети связываются через интернет'); lanUp = false; if (lanSrv === srv) lanSrv = null; });
  srv.listen(LANP, '0.0.0.0', () => { lanUp = true; console.log('Домашняя сеть: устройства сети связываются и по ' + (lanUrls().join(', ') || 'порту ' + LANP)); });
}
const lanStop = () => { if (lanSrv) { lanSrv.close(); lanSrv = null; lanUp = false; } };
// сообщение устройству сети: адреса по порядку — домашняя сеть, свой постоянный, Cloudflare; через какой ответило — в VIA (видно странице)
async function netPeer(id, p, pth, b, ms) { // ms — сколько ждать ответа (части файлов — дольше)
  const tries = (p.lan || []).map(u => ['lan', u]).concat(p.own ? [['own', p.own]] : [], [['cf', p.url]]); let err;
  for (const [k, u] of tries) { try { const j = k === 'lan' ? await lanPost(u, pth, b, ms) : await netPost(u, pth, b, ms); VIA[id] = k; return j; } catch (e) { err = e; } }
  throw err || new Error('нет адреса');
}
async function netTalk() {
  if (!netOn() || !(NET.url || cfg.own || lanUp)) return;
  const m = await netMsg(), b = {m, s: hm(cfg.net.key, 'peer|' + m)};
  await Promise.all(Object.entries(cfg.net.peers || {}).map(([id, p]) => netPeer(id, p, '/net/peer', b).then(j => { const m = netGot(j, true); if (m) { dataSync(id, p, m.dv); fileSync(id, p, m.fv); } }, () => {})));
}
setInterval(netTalk, 15000).unref();
// запросы без подключения страницы: вход по паролю, соль сети (для «Добавить в сеть»), сообщения устройств
async function netApi(pth, b, o) {
  if (pth === '/net/login') {
    if (!netOn()) return [403, {error: 'это устройство не в сети устройств: создайте сеть на странице «Компьютер» DMM'}];
    if (Date.now() < netLock) return [429, {error: 'много неверных паролей: подождите минуту'}];
    if (!same(await scr(String(b.password || ''), cfg.net.salt + '|login'), cfg.net.hash)) { netBad(); return [403, {error: 'неверный пароль сети'}]; }
    netFails = 0; console.log('Вход в сеть устройств: страница ' + o); return [200, {token: netTok(o), devices: await netDevs()}];
  }
  if (pth === '/net/salt') return netOn() ? [200, {salt: cfg.net.salt}] : [403, {error: 'устройство не в сети устройств'}];
  if (pth === '/net/peer') {
    if (Date.now() < netLock) return [429, {error: 'подождите минуту'}];
    if (!netGot(b, true)) { netBad(); return [403, {error: 'неверный пароль сети'}]; }
    const m = await netMsg(); return [200, {m, s: hm(cfg.net.key, 'peer|' + m)}];
  }
  if (pth === '/net/data') { const m = dataOpen(b); if (!m) { netBad(); return [403, {error: 'неверный пароль сети'}]; }
    for (const x of m.items || []) dataKeep(x.id, x.ts, x.data, x.keep); return [200, {ok: true}]; }
  if (pth === '/net/srv') { const m = srvOpen('srv', b); if (!m) { netBad(); return [403, {error: 'неверный пароль сети'}]; }
    if (m.k === 'beat') { const s = SRV.get(String(m.id)); if (s) s.beats[String(m.by)] = Date.now(); } else if (m.k === 'ask') { const s = SRV.get(String(m.id)); if (s && s.data) srvShare(s); } else if (m.k === 'copy' && m.b) await srvPut(m.b, m.o, m.b.by ? String(m.b.by) : 'dev:' + m.from);
    return [200, {ok: true}]; }
  if (pth === '/net/file/get') { const m = dataOpen(b); if (!m) { netBad(); return [403, {error: 'неверный пароль сети'}]; } const x = (m.items || [])[0] || {};
    try { return [200, dataPack([await fileRead(fId(x.id), +x.part || 0)])]; } catch (e) { return [404, {error: String(e.message)}]; } }
  if (pth === '/net/data/get') { const m = dataOpen(b); if (!m) { netBad(); return [403, {error: 'неверный пароль сети'}]; }
    return [200, dataPack((m.items || []).map(String).filter(k => DATA[k]).map(k => ({id: k, ts: DATA[k].ts, data: DATA[k].data, keep: DATA[k].keep || []})))]; }
  return null;
}
H['/net'] = async () => ({on: netOn(), id: cfg.net.id, devices: netOn() ? await netDevs() : []});
// ---------- данные страниц на каждом устройстве (запрос 30, решения 12, 13): каждая страница (браузер) кладёт помощнику свой снимок —
// сценарии, диалоги, журналы, настройки; помощник хранит снимки всех браузеров и рассылает их устройствам сети (подпись ключом сети).
// Страница, подключившаяся к любому устройству, забирает снимки и добавляет к своим данным. Пропустили рассылку — догоняют при обмене адресами (dv)
const DATA_F = path.join(os.homedir(), '.agents-helper-data.json'), DATA_MAX = 20e6;
let DATA = {}; try { DATA = JSON.parse(await fs.readFile(DATA_F, 'utf8')) || {}; } catch (e) { DATA = {}; }
let dataT = 0; const dataSave = () => { clearTimeout(dataT); dataT = setTimeout(() => fs.writeFile(DATA_F, JSON.stringify(DATA), {mode: 0o600}).catch(() => {}), 300); };
const dataId = v => { v = String(v || ''); if (!/^b[0-9a-z]{6,40}$/.test(v)) throw new Error('неверное имя браузера'); return v; };
const dataDv = () => Object.fromEntries(Object.entries(DATA).map(([k, x]) => [k, x.ts]));
// снимок новее своего — сохранить; true — сохранён
function dataKeep(id, ts, data, keep) { // keep — id файлов, которые браузер держит вне снимка (сохранения с работой в фоне, черновики; запрос 56, решение 1)
  try { id = dataId(id); } catch (e) { return false; }
  ts = +ts || 0; data = String(data || ''); if (!ts || data.length > DATA_MAX || ts > Date.now() + 120000) return false;
  if (DATA[id] && DATA[id].ts >= ts) return false;
  DATA[id] = {ts, data, keep: (Array.isArray(keep) ? keep : []).map(String).filter(k => /^f[0-9a-z]{6,24}$/.test(k)).slice(0, 20000)};
  const ks = Object.keys(DATA).sort((x, y) => DATA[y].ts - DATA[x].ts); ks.slice(100).forEach(k => { delete DATA[k]; }); // браузеров больше 100 — старые снимки убираются
  dataSave(); return true;
}
const dataPack = items => { const m = JSON.stringify({from: cfg.net.id, ts: Date.now(), items}); return {m, s: hm(cfg.net.key, 'data|' + m)}; };
function dataOpen(j) {
  if (!netOn() || !j || typeof j.m !== 'string' || !same(j.s, hm(cfg.net.key, 'data|' + j.m))) return null;
  let m; try { m = JSON.parse(j.m); } catch (e) { return null; }
  return Math.abs(Date.now() - +m.ts) > 120000 || m.from === cfg.net.id ? null : m;
}
const dataSend = (id, p, ids) => netPeer(id, p, '/net/data', dataPack(ids.filter(k => DATA[k]).map(k => ({id: k, ts: DATA[k].ts, data: DATA[k].data, keep: DATA[k].keep || []})))).catch(() => {});
// обмен адресами принёс dv устройства: у кого новее — тот и отдаёт
async function dataSync(pid, p, dv) {
  if (!netOn() || !dv || typeof dv !== 'object') return;
  const mine = Object.keys(DATA).filter(k => !(+dv[k] >= DATA[k].ts)), want = Object.keys(dv).filter(k => /^b[0-9a-z]{6,40}$/.test(k) && +dv[k] > ((DATA[k] || {}).ts || 0));
  if (mine.length) await dataSend(pid, p, mine);
  if (want.length) { const r = dataOpen(await netPeer(pid, p, '/net/data/get', dataPack(want)).catch(() => null)); if (r) for (const x of r.items || []) dataKeep(x.id, x.ts, x.data, x.keep); }
}
H['/data/put'] = async b => {
  const id = dataId(b.id), ok = dataKeep(id, b.ts, b.data, b.keep);
  if (ok && netOn()) Object.entries(cfg.net.peers || {}).forEach(([k, p]) => dataSend(k, p, [id]));
  return {ok, ts: (DATA[id] || {}).ts || 0};
};
H['/data/get'] = async b => { const have = b.have && typeof b.have === 'object' ? b.have : {};
  return {items: Object.entries(DATA).filter(([k, x]) => x.ts > (+have[k] || 0)).map(([k, x]) => ({id: k, ts: x.ts, data: x.data}))}; };
// ---------- файлы сохранений на всех устройствах сети (запрос 56, решение 1): страница кладёт помощнику файлы, которых у него нет (частями по 8 МБ),
// помощник собирает файл, сверяет sha256 и хранит в своей папке (только для владельца); устройства сети забирают друг у друга файлы, которых у них нет (fv в обмене адресами);
// страница и движок берут файл, которого у них нет, у помощника. Удаляется файл, который не упомянут ни в одном снимке браузеров и ни в одной копии работы, когда снимок
// браузера, положившего его, новее файла (моё решение: без этого снимка не видно, есть ли файл в его сохранениях); удалённые не забираются у других устройств 30 дней
const FILE_DIR = path.join(os.homedir(), '.agents-helper-files'), FPART = 8 * 1048576, FMAX = 2e9;
const fId = v => { v = String(v || ''); if (!/^f[0-9a-z]{6,24}$/.test(v)) throw new Error('неверный id файла'); return v; };
let FILES = {}, FGONE = {}; try { const j = JSON.parse(await fs.readFile(path.join(FILE_DIR, 'index.json'), 'utf8')) || {}; FILES = j.files || {}; FGONE = j.gone || {}; } catch (e) {}
let fileT = 0; const fileSave = () => { clearTimeout(fileT); fileT = setTimeout(() => fs.mkdir(FILE_DIR, {recursive: true, mode: 0o700}).then(() => fs.writeFile(path.join(FILE_DIR, 'index.json'), JSON.stringify({files: FILES, gone: FGONE}), {mode: 0o600})).catch(() => {}), 300); };
const fParts = n => Math.max(1, Math.ceil(n / FPART));
const fMeta = b => { const m = {id: fId(b.id), name: String(b.name || 'файл').slice(0, 300), type: String(b.type || 'application/octet-stream').slice(0, 200), size: +b.size, sha256: String(b.sha256 || ''), by: /^b[0-9a-z]{6,40}$/.test(String(b.by || '')) ? String(b.by) : '', time: +b.time || Date.now()};
  if (!(m.size >= 0 && m.size <= FMAX) || !/^[0-9a-f]{64}$/.test(m.sha256)) throw new Error('файл: неверный размер или sha256'); return m; };
// часть i файла m (байты d); все части есть — собрать, сверить sha256; true — файл готов
async function fileAdd(m, i, d) { const n = fParts(m.size); if (!(i >= 0 && i < n) || d.length !== (i < n - 1 ? FPART : m.size - FPART * (n - 1))) throw new Error('часть файла не того размера');
  await fs.mkdir(FILE_DIR, {recursive: true, mode: 0o700}); await fs.writeFile(path.join(FILE_DIR, m.id + '.p' + i), d, {mode: 0o600});
  for (let k = 0; k < n; k++) if (!(await exists(path.join(FILE_DIR, m.id + '.p' + k)))) return false;
  const h = crypto.createHash('sha256'), t = path.join(FILE_DIR, m.id + '.new'); await fs.writeFile(t, Buffer.alloc(0), {mode: 0o600});
  for (let k = 0; k < n; k++) { const b = await fs.readFile(path.join(FILE_DIR, m.id + '.p' + k)); h.update(b); await fs.appendFile(t, b); }
  for (let k = 0; k < n; k++) await fs.rm(path.join(FILE_DIR, m.id + '.p' + k), {force: true});
  if (h.digest('hex') !== m.sha256) { await fs.rm(t, {force: true}); throw new Error('файл «' + m.name + '» не сошёлся по sha256 — не взят'); }
  await fs.rename(t, path.join(FILE_DIR, m.id)); FILES[m.id] = Object.assign({}, m, {t: Date.now()}); delete FGONE[m.id]; fileSave(); return true; }
async function fileRead(id, i) { const m = FILES[id]; if (!m) throw new Error('нет файла ' + id); const n = fParts(m.size); if (!(i >= 0 && i < n)) throw new Error('нет такой части');
  const fh = await fs.open(path.join(FILE_DIR, id), 'r'); try { const b = Buffer.alloc(i < n - 1 ? FPART : m.size - FPART * (n - 1)); await fh.read(b, 0, b.length, i * FPART);
    return {id, name: m.name, type: m.type, size: m.size, sha256: m.sha256, by: m.by, time: m.time, parts: n, part: i, data: b.toString('base64')}; } finally { await fh.close(); } }
H['/files/has'] = async b => ({have: (Array.isArray(b.ids) ? b.ids : []).map(String).filter(k => FILES[k])});
H['/files/put'] = async b => { const m = fMeta(b); if (FILES[m.id]) return {ok: true, done: true};
  const done = await fileAdd(m, Math.floor(+b.part || 0), Buffer.from(String(b.data || ''), 'base64')); return {ok: true, done}; };
H['/files/get'] = async b => { const id = fId(b.id); if (!FILES[id]) return {none: true}; return fileRead(id, Math.floor(+b.part || 0)); };
// у устройства сети есть файлы, которых нет здесь, — забрать (по одному, частями)
let FSY = false;
async function fileSync(pid, p, fv) { if (FSY || !netOn() || !Array.isArray(fv)) return; const want = fv.map(String).filter(k => /^f[0-9a-z]{6,24}$/.test(k) && !FILES[k] && !FGONE[k]).slice(0, 20); if (!want.length) return;
  FSY = true; try { for (const id of want) { let n = 1;
      for (let i = 0; i < n; i++) { const r = dataOpen(await netPeer(pid, p, '/net/file/get', dataPack([{id, part: i}]), 120000).catch(() => null)), x = r && (r.items || [])[0]; if (!x || x.id !== id) break;
        n = +x.parts || 1; const m = fMeta(x); if (await fileAdd(m, i, Buffer.from(String(x.data || ''), 'base64')).catch(() => null) === null) break; } } }
  finally { FSY = false; } }
// файлы, которых нет ни в одном сохранении, — удалить
async function fileGc() { const txt = Object.values(DATA).map(x => x.data + '\n' + (x.keep || []).join(' ')).concat([...SRV.values()].map(x => JSON.stringify(x.data || {}))).join('\n'), now = Date.now();
  for (const [id, m] of Object.entries(FILES)) { const snap = m.by && DATA[m.by]; if (txt.includes(id) || !snap || snap.ts < (+m.time || now) + FKEEP) continue; // время снимка и файла — по часам одного браузера
    delete FILES[id]; FGONE[id] = now; await fs.rm(path.join(FILE_DIR, id), {force: true}); console.log('Файл «' + m.name + '» удалён: его нет ни в одном сохранении'); }
  for (const [id, t] of Object.entries(FGONE)) if (now - t > 30 * 864e5) delete FGONE[id]; fileSave();
  for (const f of await fs.readdir(FILE_DIR).catch(() => [])) if (/\.(p\d+|new)$/.test(f)) { const st = await fs.stat(path.join(FILE_DIR, f)).catch(() => null); if (st && now - st.mtimeMs > 864e5) await fs.rm(path.join(FILE_DIR, f), {force: true}); } } // недокачанные части — через сутки
const FKEEP = process.env.DMM_SRV_FAST ? 0 : 864e5; // файл моложе суток не удаляется: его могли прикрепить к ещё не отправленному сообщению (моё решение)
function fileGcStart() { setInterval(() => { fileGc().catch(() => {}); }, process.env.DMM_SRV_FAST ? 5000 : 600000).unref(); } // раз в 10 минут (в тестах — 5 с)
if (process.env.DMM_FILE_GC === '1') fileGcStart(); // удаления файлов в этом выпуске нет — вопрос пользователю (запрос 56, решение 1); включается только в тестах
lanStart(); // в сети устройств — принимать их и из домашней сети
H['/net/set'] = async (b, o) => {
  const p = String(b.password || ''); if (p.length < 8) throw new Error('пароль сети — не короче 8 знаков');
  if (netOn()) throw new Error('это устройство уже в сети устройств: сначала «Выйти из сети»');
  if ((await ask(o, 'net', 'Создать сеть устройств с паролем', 'Страница: ' + o + '\nПо адресу этого устройства и паролю сети страница откроет все устройства сети', '')) === 'deny') throw new Error('запрещено пользователем');
  Object.assign(cfg.net, await netSec(p, crypto.randomBytes(16).toString('hex')), {peers: {}, gone: {}}); await saveCfg(); lanStart();
  return {token: netTok(o), id: cfg.net.id, devices: await netDevs()};
};
H['/net/join'] = async (b, o) => {
  const u = String(b.url || '').trim().replace(/\/+$/, ''), p = String(b.password || '');
  if (!okNet(u)) throw new Error('нужен интернет-адрес устройства сети https://…'); if (u === NET.url || u === cfg.own) throw new Error('это адрес этого же устройства');
  if (netOn()) throw new Error('это устройство уже в сети устройств: сначала «Выйти из сети»');
  if ((await ask(o, 'net', 'Добавить это устройство в сеть устройств', 'Страница: ' + o + '\nУстройство сети: ' + u, '')) === 'deny') throw new Error('запрещено пользователем');
  const s = await netPost(u, '/net/salt', {}); if (!s.salt) throw new Error(s.error || 'у устройства ' + u + ' нет сети');
  const prev = cfg.net; cfg.net = Object.assign({id: prev.id}, await netSec(p, String(s.salt)), {peers: {}, gone: {}});
  const m = await netMsg(), r = await netPost(u, '/net/peer', {m, s: hm(cfg.net.key, 'peer|' + m)}).catch(e => ({error: String(e.message)}));
  if (!netGot(r, true)) { cfg.net = prev; throw new Error(r.error || 'неверный пароль сети'); }
  await saveCfg(); lanStart(); netTalk(); return {token: netTok(o), id: cfg.net.id, devices: await netDevs()};
};
H['/net/forget'] = async b => { const id = String(b.id || ''); if (!netOn() || id === cfg.net.id) throw new Error('нет такого устройства в сети');
  (cfg.net.gone || (cfg.net.gone = {}))[id] = Date.now(); delete (cfg.net.peers || {})[id]; await saveCfg(); return {ok: true}; };
// создать сеть или сменить пароль сети из окна (запрос 57, решение 4): смена — выход из прежней сети и новая сеть с новым паролем; при работе диалогов этого устройства — нельзя
async function winNet(op, p) { if (p.length < 8) throw new Error('пароль сети — от 8 знаков');
  if (op === 'set') { if (netOn()) throw new Error('это устройство уже в сети устройств'); }
  else if (op === 'renew') { if (!netOn()) throw new Error('сети ещё нет — создайте её');
    if ([...SRV.values()].some(s => srvMine(s).length)) throw new Error('на этом устройстве идёт работа диалогов: дождитесь конца или остановите её');
    lanStop(); cfg.net = {id: crypto.randomBytes(8).toString('hex')}; }
  else throw new Error('нет такого действия');
  Object.assign(cfg.net, await netSec(p, crypto.randomBytes(16).toString('hex')), {peers: {}, gone: {}}); await saveCfg(); lanStart(); console.log(op === 'set' ? 'Сеть устройств создана в окне помощника' : 'Пароль сети сменён в окне помощника: новая сеть'); return {ok: true}; }
H['/net/off'] = async (b, o) => {
  if ((await ask(o, 'net', 'Выйти из сети устройств', 'Страница: ' + o + '\nПароль сети на этом устройстве будет стёрт; страницы, вошедшие по паролю, к нему больше не подключатся', '')) === 'deny') throw new Error('запрещено пользователем');
  cfg.net = {id: crypto.randomBytes(8).toString('hex')}; await saveCfg(); lanStop(); return {ok: true};
};
// окно помощника (WPORT) — только на этом устройстве и только своё: сайт его не читает и не нажимает
async function win(req, res, u, origin) {
  if (!SELF.includes('http://' + req.headers.host)) return send(res, 403, {error: 'нет доступа'}); // чужое имя (подмена DNS) — нет
  if (u.pathname.startsWith('/aimcp/')) return aiMcp(req, res, u); // программа по подписке этого устройства — инструменты DMM работы (решение 9)
  if (u.pathname === '/'&& req.method === 'GET') return send(res, 200, PAGE(await DEVP, await limNow()), 'text/html; charset=utf-8');
  if (u.pathname === '/boot' && req.method === 'GET') return send(res, 200, {run: BOOT}); // номер запуска для окна (запрос 51): без ключа, после проверки Host, без CORS
  if (u.pathname === '/k' && req.method === 'GET') { const h = Buffer.from(String(req.headers['x-dmm-win'] || '')), w = Buffer.from(WINS); /* ключ окна — только окну DMM Helper с его секретом (запрос 49, решение 2) */
    if (!WINS || h.length !== w.length || !crypto.timingSafeEqual(h, w)) return send(res, 403, {error: 'нет доступа'}); return send(res, 200, {key: KEY}); }
  const own = k => k === KEY && (!origin || SELF.includes(origin));
  if (u.pathname === '/perm' && req.method === 'GET') { if (!own(u.searchParams.get('key'))) return send(res, 403, {error: 'нет доступа'}); return send(res, 200, {items: await permList()}); }
  if (u.pathname === '/perm' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    const it = (await permItems()).find(x => x.id === b.id); if (!it) return send(res, 400, {error: 'нет такой возможности'}); (cfg.perm || (cfg.perm = {}))[it.id] = !!b.on; await saveCfg(); await hwSync().catch(() => {}); return send(res, 200, {ok: true, on: !!b.on}); }
  if (u.pathname === '/code' && req.method === 'GET') { if (!own(u.searchParams.get('key'))) return send(res, 403, {error: 'нет доступа'});
    const on = codeOn(); return send(res, 200, {upd: cfg.seenV && cfg.seenV < VERSION ? {from: cfg.seenV, to: VERSION, items: CHANGES.filter(c => c.v > cfg.seenV)} : null, apkNew: APKN && APKN.vc > APKV ? {vc: APKN.vc, have: APKV, items: APKN.items} : null, code: on ? code : '', left: on ? Math.round((codeTill - Date.now()) / 1000) : 0, lock: Date.now() < lockTill, nfy: NFY, net: {url: NET.url, msg: NET.msg, chk: NET.chk, reg: NET.reg, mcp: NET.url ? (ownUse() ? cfg.own : NET.url) + '/connector/' + cfg.mcpKey : '', own: cfg.own || '', use: ownUse(), relay: isRelay(), rel: NET.rel, ochk: NET.ochk, port: PORT, lan: lanUrls()}}); }
  // свой постоянный адрес (запрос 30, решение 11): https-адрес, который пользователь сам направил на порт помощника; пусто — убрать
  if (u.pathname === '/own' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    const v = String(b.url || '').trim().replace(/\/+$/, ''); if (v && !okNet(v)) return send(res, 400, {error: 'нужен адрес https://имя…'});
    if (cfg.own !== v) { cfg.own = v; if (cfg.relay !== v) cfg.relay = ''; NET.rel = ''; NET.ochk = ''; await saveCfg(); } relayTell().catch(() => {}); return send(res, 200, {ok: true, own: v}); }
  if (u.pathname === '/sw.js' && req.method === 'GET') return send(res, 200, SW_JS, 'text/javascript; charset=utf-8');
  // браузер для агентов (запрос 44, решение 1): ход установки, сессии, картинка страницы и ввод самого пользователя (вход в аккаунт) — только окну
  if (u.pathname === '/brs' && req.method === 'GET') { if (!own(u.searchParams.get('key'))) return send(res, 403, {error: 'нет доступа'});
    const L = []; for (const [k, x] of BR) if (!x.dead) { let pg = {}; try { pg = await brPage(x); } catch (e) {} L.push({k, name: x.id.split('|').pop(), site: x.o, url: pg.url || '', title: pg.title || '', manual: x.manual > Date.now()}); }
    if (TXON && CHR.st === 'none') await chrReady(); // после перезапуска: уже стоит — «готов»
    return send(res, 200, {on: TXON, old: DMMAPP && APKV < 5, fails: brFails(), max: BRA_MAX, chr: {st: CHR.st, msg: CHR.msg, n: CHR.n, m: CHR.m, mb: Math.round(CHR.mb / 1048576), all: Math.round(CHR.all / 1048576), err: CHR.err, ver: CHR.ver || ''}, sessions: L}); }
  if (u.pathname === '/brshot' && req.method === 'GET') { if (!own(u.searchParams.get('key'))) return send(res, 403, {error: 'нет доступа'});
    const x = BR.get(String(u.searchParams.get('s') || '')); if (!x || x.dead) return send(res, 404, {error: 'нет такой сессии'});
    const m = await x.c.send('Page.getLayoutMetrics'), v = m.cssVisualViewport || m.visualViewport, r = await x.c.send('Page.captureScreenshot', {format: 'jpeg', quality: 60});
    return send(res, 200, {w: v.clientWidth, h: v.clientHeight, jpg: r.data}); }
  // «Поставить сейчас» в окне: установка браузера для агентов сразу, не дожидаясь следующей попытки через 30 минут (только DMM Helper — Chromium Termux)
  if (u.pathname === '/updnow' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'}); // «Проверить обновление» (запрос 53)
    if (NOUPD || process.env.DMM_WORKER !== '1') return send(res, 200, {st: 'Обновление этого помощника выключено (запущен без самообновления).'});
    const e0 = ENG && ENG.sha256; const [, , ai] = await Promise.all([updCheck(true), engDl().catch(() => {}), aiUpdNow().catch(() => '')]); const eng = !ENG ? 'Движка DMM пока нет: не скачался.' : ENG.sha256 !== e0 ? 'Скачан новый движок DMM.' : '';
    let apk = ''; if (DMMAPP) { if (APKV >= 8) { try { const L = await axOpen(); try { apk = await L.cmd('upd'); } finally { L.end(); } } catch (e) { apk = 'не удалось проверить новую сборку DMM Helper: ' + e.message; } }
      else { await apkCheck(); apk = APKN && APKN.vc > APKV ? 'есть новая версия приложения DMM Helper: оно предложит её поставить, когда в следующий раз запустится (или «Остановить» и «Запустить» внизу окна)' : 'новой версии приложения DMM Helper нет'; } }
    return send(res, 200, {st: [UPD_ST, eng, ai, apk ? apk[0].toUpperCase() + apk.slice(1) + '.' : ''].filter(Boolean).join(' ')}); }
  if (u.pathname === '/brinstall' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    if (!TXON) return send(res, 400, {error: 'на этом устройстве браузер ставится иначе'}); if (DMMAPP && APKV < 5) return send(res, 400, {error: 'нужен DMM Helper сборки 5 или новее'});
    if (await chrReady()) return send(res, 200, {ok: true, ready: true});
    if (!chrP) { clearTimeout(BRT); cfg.brFail = {v: VERSION, n: 0}; await saveCfg(); chrP = chrInstall().catch(e => { CHR.st = 'error'; CHR.err = String((e && e.message) || e); txLog('ошибка: ' + CHR.err); }).finally(() => { chrP = null; });
      chrP.then(async () => { if (CHR.st === 'ready') return; cfg.brFail.n++; await saveCfg(); if (cfg.brFail.n < BRA_MAX && process.env.DMM_BR_AUTO !== '0') brLater(); }); } // счёт неудач — заново; не поставился — неудача считается, следующая попытка через 30 минут, как у самоустановки
    return send(res, 200, {ok: true}); }
  if (u.pathname === '/brin' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    const x = BR.get(String(b.s || '')); if (!x || x.dead) return send(res, 404, {error: 'нет такой сессии'});
    if (b.a === 'done') { x.manual = 0; return send(res, 200, {ok: true}); }
    x.manual = Date.now() + 600000; // пока пользователь вводит — действия агента в этой сессии ждут (10 минут без действий — снова агенту)
    const M = (type, o) => x.c.send('Input.dispatchMouseEvent', Object.assign({type, x: +b.x || 0, y: +b.y || 0, button: 'left', clickCount: 1}, o));
    const K = (k, vk) => x.c.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: vk}).then(() => x.c.send('Input.dispatchKeyEvent', {type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk}));
    const KV = {Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39};
    if (b.a === 'tap') { await M('mouseMoved', {button: 'none'}); await M('mousePressed'); await wait(60); await M('mouseReleased'); }
    else if (b.a === 'text') { const D = cdpDev(x); for (const ch of [...String(b.t || '').slice(0, 500)]) await D.char(ch); } // по клавише, как ввод агента
    else if (b.a === 'key') { if (!KV[b.k]) return send(res, 400, {error: 'клавиша: ' + Object.keys(KV).join(', ')}); if (b.k === 'Enter') await x.c.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r'}).then(() => x.c.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13})); else await K(b.k, KV[b.k]); }
    else if (b.a === 'scroll') await M('mouseWheel', {button: 'none', deltaX: 0, deltaY: +b.dy || 0});
    else if (b.a === 'back') { const h = await x.c.send('Page.getNavigationHistory'); if (h.currentIndex > 0) await x.c.send('Page.navigateToHistoryEntry', {entryId: h.entries[h.currentIndex - 1].id}); }
    else if (b.a === 'go') { let w; try { w = new URL(String(b.url || '')); } catch (e) {} if (!w || !/^https?:$/.test(w.protocol)) return send(res, 400, {error: 'нужен адрес http(s)'}); await x.c.send('Page.navigate', {url: w.href, transitionType: 'typed'}); }
    else return send(res, 400, {error: 'действие: tap, text, key, scroll, back, go, done'});
    return send(res, 200, {ok: true}); }
  if (u.pathname === '/relay.js' && req.method === 'GET') { if (!own(u.searchParams.get('key'))) return send(res, 403, {error: 'нет доступа'}); return send(res, 200, RELAY_JS, 'text/plain; charset=utf-8'); }
  if (u.pathname === '/seen' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'}); cfg.seenV = VERSION; await saveCfg(); return send(res, 200, {ok: true}); } // изменения после обновления прочитаны (запрос 45, решение 4)
  if (u.pathname === '/newcode' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'}); newCode(); return send(res, 200, {ok: true}); }
  if (u.pathname === '/pending' && req.method === 'GET') { if (!own(u.searchParams.get('key'))) return send(res, 403, {error: 'нет доступа'});
    lastPoll = Date.now(); return send(res, 200, [...pending.values()].map(x => ({id: x.id, origin: x.origin, title: x.title, detail: x.detail, always: !!x.ruleKey}))); }
  /* сеть устройств из окна этого устройства (запрос 57, решение 4): только окно (ключ окна, свой адрес) — подтверждение не нужно, нажатие в окне и есть оно */
  if (u.pathname === '/winnet' && req.method === 'GET') { if (!own(u.searchParams.get('key'))) return send(res, 403, {error: 'нет доступа'}); return send(res, 200, {on: netOn(), n: Object.keys(cfg.net.peers || {}).length}); }
  if (u.pathname === '/winnet' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    try { return send(res, 200, await winNet(String(b.op || ''), String(b.password || ''))); } catch (e) { return send(res, 200, {error: String((e && e.message) || e)}); } }
  if (u.pathname === '/approve' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    const x = pending.get(b.id); if (x) x.done(['once', 'always', 'deny'].includes(b.answer) ? b.answer : 'deny'); return send(res, 200, {ok: true}); }
  if (u.pathname === '/mode' && req.method === 'GET') { if (!own(u.searchParams.get('key'))) return send(res, 403, {error: 'нет доступа'}); return send(res, 200, {mode: mode()}); }
  if (u.pathname === '/mode' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'}); if (MODES.includes(b.mode)) { cfg.mode = b.mode; await saveCfg(); } return send(res, 200, {mode: mode()}); }
  // нейросети окна (решение 6): ключ — только сюда, назад — «сохранён»
  if (u.pathname === '/ais' && req.method === 'GET') { if (!own(u.searchParams.get('key'))) return send(res, 403, {error: 'нет доступа'});
    const lg = {}; for (const [k, L] of Object.entries(LOGIN)) lg[k] = {st: L.st, msg: L.msg, url: L.url, alt: L.code || Date.now() - (L.t0 || 0) > (L.url ? 60000 : 20000) ? L.alt : '', code: L.code};
    const can = {}; for (const k of Object.keys(AIS)) can[k] = aiCan(k); const ver = {}; for (const k of Object.keys(AIS)) ver[k] = (await fs.readFile(path.join(AIDIR, k + '.ver'), 'utf8').catch(() => '')).trim();
    const latest = {}, upd = {}; for (const k of Object.keys(AIS)) if (can[k] && ver[k]) { latest[k] = aiLatest(k); upd[k] = !!latest[k] && verNew(latest[k], ver[k]); } /* новая версия есть — кнопка «Обновить» (решение 11) */
    return send(res, 200, {app: DMMAPP, apk: APKV, can, ver, latest, upd, login: lg, logged: cfg.aiLogin || {}, sub: await aiList(), conns: AKEYS.conns.map(c => ({name: c.name, kind: c.kind, url: c.url, fmt: c.fmt, model: c.model || '', models: c.models || [], has: !!c.key}))}); }
  if (u.pathname === '/ais/set' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    const k = KDEF[b.kind] ? b.kind : 'other', d = KDEF[k] || {}, name = k === 'other' ? String(b.name || '').trim() : d.name;
    if (!/^[^\n<>]{1,40}$/.test(name)) return send(res, 400, {error: 'нужно название до 40 знаков'});
    const url = k === 'other' ? String(b.url || '').trim().replace(/\/+$/, '') : d.url; if (!/^https:\/\/[^\s]+$/.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url)) return send(res, 400, {error: 'нужен адрес https://…'});
    const fmt = k === 'other' ? (b.fmt === 'anthropic' ? 'anthropic' : 'openai') : d.fmt; let c = kFind(name);
    if (c && k === 'other' && b.add) return send(res, 400, {error: 'такое название уже есть — выберите другое или уберите прежнее'});
    if (!c) { if (!String(b.apikey || '').trim()) return send(res, 400, {error: 'нужен ключ API'}); c = {name, kind: k}; AKEYS.conns.push(c); }
    else if (c.kind !== k || c.url !== url || c.fmt !== fmt) { if (!String(b.apikey || '').trim()) return send(res, 400, {error: 'адрес или формат меняется — нужен ключ API заново'}); c.kind = k; }
    const nk = String(b.apikey || '').trim(); if (nk || c.url !== url) cfg.rules = cfg.rules.filter(r => !(r.kind === 'ai' && r.key === 'ai|key|' + name)); // новый ключ или адрес — «разрешить всегда» заново
    Object.assign(c, {url, fmt}); if (nk) { c.key = nk; c.models = []; } if (b.model != null) c.model = String(b.model).slice(0, 120);
    await saveKeys(); await saveCfg(); return send(res, 200, {ok: true}); }
  // вход по подписке (решение 7): только из окна; ссылки и коды — только окну
  if (u.pathname === '/ais/login' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    const k = String(b.prog || ''); if (!AIS[k]) return send(res, 400, {error: 'нет такой программы'}); const L = LOGIN[k];
    if (L && L.st === 'install') return send(res, 409, {error: 'уже ставлю — подождите'}); if (L && L.st === 'wait' && L.p) try { L.p.kill(); } catch (e) {}
    if (AUPD) return send(res, 409, {error: 'обновляю программы нейросетей — подождите'});
    const o2 = Object.entries(LOGIN).find(([x, y]) => x !== k && (y.st === 'install' || y.st === 'wait')); if (o2) return send(res, 409, {error: 'идёт вход или установка ' + AIS[o2[0]].t + ' — подождите'});
    aiLogin(k, !!b.device); return send(res, 200, {ok: true}); }
  if (u.pathname === '/ais/code' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    const L = LOGIN[String(b.prog || '')], c = String(b.code || '').trim(); if (!L || !L.p || !c || /[\r\n]/.test(c)) return send(res, 400, {error: 'вход не идёт'}); L.p.stdin.write(c + '\n'); return send(res, 200, {ok: true}); }
  if (u.pathname === '/ais/update' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    const k = String(b.prog || ''); if (!AIS[k] || !aiCan(k)) return send(res, 400, {error: 'нельзя'}); if (aiBusy()) return send(res, 409, {error: 'идёт установка или вход — подождите'});
    const L = LOGIN[k] = {st: 'install', msg: '', url: '', alt: '', code: ''};
    aiInstall(k, m => { L.msg = m; }).then(v => { L.st = 'done'; L.msg = 'Обновлено: ' + v; }, e => { L.st = 'error'; L.msg = String(e.message || e); }); return send(res, 200, {ok: true}); }
  if (u.pathname === '/ais/del' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    const n = String(b.name || ''); AKEYS.conns = AKEYS.conns.filter(c => c.name !== n); cfg.rules = cfg.rules.filter(r => !(r.kind === 'ai' && r.key === 'ai|key|' + n)); await saveKeys(); await saveCfg(); return send(res, 200, {ok: true}); }
  if (u.pathname === '/ais/check' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'});
    const c = kFind(b.name); if (!c || !c.key) return send(res, 404, {error: 'нет такой нейросети'});
    try { c.models = await kModels(c); if (!c.model && c.models.length) c.model = c.models[0]; await saveKeys(); return send(res, 200, {ok: true, models: c.models, model: c.model}); }
    catch (e) { return send(res, 200, {error: kHide((e && e.message) || e, c)}); } }
  if (u.pathname === '/tools' && req.method === 'GET') { if (!own(u.searchParams.get('key'))) return send(res, 403, {error: 'нет доступа'}); return send(res, 200, (cfg.mytools || []).map(t => ({id: t.id, name: t.name, description: t.description || '', dir: t.dir, main: t.main}))); }
  if (u.pathname === '/tool/add' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'}); try { return send(res, 200, await myAdd(b)); } catch (e) { return send(res, 400, {error: String(e.message || e)}); } }
  if (u.pathname === '/tool/del' && req.method === 'POST') { const b = await body(req); if (!own(b.key) || !origin) return send(res, 403, {error: 'нет доступа'}); await myDel(String(b.id)); return send(res, 200, {ok: true}); }
  send(res, 404, {error: 'нет такого действия'});
}
// ---------- задания (запрос 30, решение 24): действие страницы с id — «взял» сразу, итог отдельно; задание с тем же id не выполняется второй раз;
// задания и итоги — в памяти 15 минут (после перезапуска их нет)
const JB = new Map(), JB_NO = p => !H[p] || /^\/(job|srv|net|data|page)\//.test(p) || ['/pair', '/hello', '/info', '/load'].includes(p);
const jbClean = () => { const t = Date.now(); for (const [k, v] of JB) if (v.state !== 'run' && t - v.end > 900000) JB.delete(k); };
H['/job/take'] = async (b, o) => { jbClean(); const id = String(b.job || '').slice(0, 80), pth = String(b.path || ''); if (!id) throw new Error('нет id задания');
  const x = JB.get(id); if (x) return {took: true, state: x.state};
  if (JB_NO(pth)) throw new Error('нет такого действия: ' + pth);
  const j = {state: 'run', t: Date.now(), path: pth, w: []}; JB.set(id, j);
  Promise.resolve().then(() => H[pth](b.body && typeof b.body === 'object' ? b.body : {}, o)).then(r => { j.state = 'done'; j.res = r; }, e => { j.state = 'err'; j.err = String((e && e.message) || e); })
    .finally(() => { j.end = Date.now(); j.w.splice(0).forEach(f => f()); });
  return {took: true, state: 'run'}; };
H['/job/get'] = async b => { const j = JB.get(String(b.job || '')); if (!j) return {state: 'none'};
  if (j.state === 'run' && +b.wait > 0) await new Promise(res => { const t = setTimeout(res, Math.min(20000, +b.wait)); j.w.push(() => { clearTimeout(t); res(); }); });
  if (j.stop) return {state: 'err', err: 'остановлено'};
  return j.state === 'run' ? {state: 'run'} : j.state === 'done' ? {state: 'done', res: j.res} : {state: 'err', err: j.err}; };
H['/job/stop'] = async b => { const j = JB.get(String(b.job || '')); if (j) j.stop = true; return {ok: !!j}; }; // идущее действие доходит до конца, его итог не отдаётся
// запрос страницы: o — сайт (через коннектор claude.ai — MO), tok — токен подключения, post — POST; ответ [код, JSON]
async function apiDo(pth, b, o, tok, post) {
  const paired = !!(tok && ((cfg.tokens[tok] && selfAlt(o).includes(cfg.tokens[tok].origin)) || netTokOk(tok, o))); // код подключения или вход в сеть устройств по паролю
  if (pth === '/hello') return [200, {app: 'agents-helper', version: VERSION, paired}];
  if (post && pth.startsWith('/net/')) { const r = await netApi(pth, b, o); if (r) return r; }
  if (pth === '/pair' && post) {
    if (Date.now() < lockTill) return [429, {error: 'много неверных кодов: подождите минуту и введите новый код из окна помощника'}];
    if (!codeOn()) return [403, {error: 'код не действует: нажмите «Новый код» в окне помощника'}];
    if (String(b.code || '').trim() !== code) { if (++fails >= 5) { const t0 = codeTill; newCode(); codeTill = t0; lockTill = Date.now() + 60000; } return [403, {error: 'неверный код'}]; } // подбор не продлевает 10 минут
    code = ''; const t = crypto.randomBytes(24).toString('hex'); cfg.tokens[t] = {origin: o, at: new Date().toISOString()}; await saveCfg(); console.log('Подключена страница ' + o); return [200, {token: t}]; }
  if (!paired) return [401, {error: 'страница не подключена: введите код из окна помощника'}];
  const h = H[pth]; if (!h || !post) return [404, {error: 'нет такого действия'}];
  return [200, await h(b, o)];
}
// ---------- интерфейс DMM на помощнике (запрос 33, уточнение 18.12.2026 (4)): страница кладёт сюда свой код (agents.html и vendor — запрос 30, решение 17),
// помощник отдаёт его по своему интернет-адресу: с незнакомого устройства интерфейс открывают прямо с помощника и входят в сеть паролем
const PG_DIR = path.join(os.homedir(), '.agents-helper-page');
const pgFile = p => ['/', '/agents.html', '/dmm-sw.js', '/dmm-load.js', '/dmm-page.json'].includes(p) ? p : null;
// интерфейс по адресу помощника (запрос 45, решение 1): помощник отдаёт только загрузчик, service worker и сведения о себе; сам интерфейс браузер скачивает из Helpers (PAGE_URL) и хранит у себя
const PAGE_URL = process.env.DMM_PAGE_URL || 'https://raw.githubusercontent.com/onelinkservice/Helpers/main/page/';
const PG_RAW = (() => { const m = /^https:\/\/raw\.githubusercontent\.com\/([\w.-]+\/[\w.-]+)\/([\w.-]+)\/(.*)$/.exec(PAGE_URL); return m ? {repo: m[1], br: m[2], dir: m[3]} : null; })();
async function pgSend(res, f) {
  if (f === '/dmm-page.json') { // без ключей и данных: id помощника в сети (не секрет), постоянный адрес, если он проверен, адрес папки интерфейса (решение 1); net — в сети устройств (решение 2)
    res.setHeader('Access-Control-Allow-Origin', '*');
    return send(res, 200, {app: 'agents-helper', net: netOn(), own: ownUse() && NET.ochk === 'ok' ? (() => { try { return new URL(cfg.own).origin; } catch (e) { return ''; } })() : '', pid: cfg.net.id, src: PAGE_URL, url: ownUse() ? cfg.own : NET.url, cf: NET.url, port: PORT}); } // url — интернет-адрес помощника: страница на 127.0.0.1 входит по нему (запрос 55)
  const t = f === '/dmm-sw.js' ? [PG_SW, 'text/javascript; charset=utf-8'] : f === '/dmm-load.js' ? [PG_LOAD(), 'text/javascript; charset=utf-8'] : [PG_LOADER, 'text/html; charset=utf-8'];
  res.writeHead(200, {'content-type': t[1], 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff'}); res.end(t[0]);
}
// скачивание интерфейса страницей (не service worker: его браузер может остановить посреди долгого скачивания): последний коммит → version.json и файлы этого коммита, сверка размера и sha256, кэш версии
const PG_LOAD = () => `/* DMM: скачивание интерфейса из ${PAGE_URL} (запрос 45, решение 1) */
(()=>{const RAW=${JSON.stringify(PG_RAW)},SRC=${JSON.stringify(PAGE_URL)};
const TY={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',woff2:'font/woff2',png:'image/png',webmanifest:'application/manifest+json',json:'application/json',txt:'text/plain; charset=utf-8',md:'text/plain; charset=utf-8'};
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
const sha=async b=>hex(await crypto.subtle.digest('SHA-256',b));
async function head(){if(!RAW)return '';try{const r=await fetch('https://api.github.com/repos/'+RAW.repo+'/commits/'+RAW.br,{headers:{accept:'application/vnd.github.sha'},cache:'no-store'});const t=r.ok?(await r.text()).trim():'';return /^[0-9a-f]{40}$/.test(t)?t:''}catch(e){return ''}}
async function get(base,f,nc){let last='';for(let i=0;i<4;i++){try{const r=await fetch(base+f+(nc?'?t='+Date.now()+i:''),{cache:'no-store',credentials:'omit'});if(r.ok)return await r.arrayBuffer();last='ответ '+r.status;if(r.status===429){await sleep(20000);continue}}catch(e){last=e.message}await sleep(1500*(i+1))}throw new Error('не скачался '+f+(last?' ('+last+')':''))}
async function latest(){const c=await head(),base=RAW&&c?'https://raw.githubusercontent.com/'+RAW.repo+'/'+c+'/'+RAW.dir:SRC;const v=JSON.parse(new TextDecoder().decode(await get(base,'version.json',!c)));
  if(!(+v.v>0)||!v.files||typeof v.files!=='object')throw new Error('version.json не читается');return {c,base,v}}
async function install(prog,L){L=L||await latest();const {c,base,v}=L,N=+v.v,fs=Object.entries(v.files),all=fs.reduce((a,[,x])=>a+(+x.size||0),0);let done=0;
  const ca=await caches.open('dmm-page-'+N);
  for(let i=0;i<fs.length;i++){const [f,x]=fs[i];if(!/^[\\w.-]+(\\/[\\w.-]+)*$/.test(f)||f.includes('..'))throw new Error('неверное имя файла в version.json: '+f);let b=null,ok=false;
    for(let t=0;t<3&&!ok;t++){b=await get(base,f,t>0||!c);ok=b.byteLength===+x.size&&await sha(b)===x.sha256;if(!ok)await sleep(1500)}
    if(!ok)throw new Error('файл '+f+' не сошёлся с version.json');
    await ca.put('/'+f,new Response(b,{headers:{'content-type':TY[f.split('.').pop()]||'application/octet-stream','x-content-type-options':'nosniff'}}));done+=+x.size||0;prog&&prog(i+1,fs.length,done,all)}
  await ca.put('/__dmm-files.json',new Response(JSON.stringify({v:N,files:fs.map(([f])=>f)}),{headers:{'content-type':'application/json'}}));
  await DMM_LOAD.sw('ready',{v:N});return N}
async function sw(t,o){const g=await navigator.serviceWorker.ready;return new Promise((ok,no)=>{const ch=new MessageChannel();const tm=setTimeout(()=>no(new Error('service worker не ответил')),15000);
  ch.port1.onmessage=e=>{clearTimeout(tm);e.data&&e.data.error?no(new Error(e.data.error)):ok(e.data)};g.active.postMessage(Object.assign({t},o),[ch.port2])})}
async function one(L){L=L||await latest();const o=L.v.one;if(!o)throw new Error('в version.json нет dmm.html');const b=await get(L.base,'dmm.html',!L.c);
  if(b.byteLength!==+o.size||await sha(b)!==o.sha256)throw new Error('dmm.html не сошёлся с version.json');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([b],{type:'text/html'}));a.download='dmm.html';document.body.append(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},60000);return +L.v.v}
window.DMM_LOAD={install,latest,one,sw,sha}})();
`;
// service worker: отвечает только на открытие страницы (/, /agents.html) и файлы интерфейса из кэша версии своей вкладки; остальное (запросы к помощнику) — мимо, без перехвата
const PG_SW = `/* DMM: service worker адреса помощника (запрос 45, решение 1) */
const DB='dmm-sw-page';let D=null;
const db=()=>D||(D=new Promise((ok,no)=>{const q=indexedDB.open(DB,1);q.onupgradeneeded=()=>q.result.createObjectStore('kv');q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error)}));
const kv=async(k,v)=>{const d=await db();return new Promise((ok,no)=>{const t=d.transaction('kv',v===undefined?'readonly':'readwrite'),s=t.objectStore('kv');const q=v===undefined?s.get(k):v===null?s.delete(k):s.put(v,k);t.oncomplete=()=>ok(q.result);t.onerror=()=>no(t.error)})};
const IFC=/^\\/(agents\\.html|manifest\\.webmanifest|vendor\\/[\\w.\\/-]+|icons\\/[\\w.-]+)$/;
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim().then(()=>tidy()).catch(()=>{})));
async function used(){const ids=new Set((await self.clients.matchAll({includeUncontrolled:true})).map(c=>c.id)),d=await db(),ks=await new Promise((ok,no)=>{const q=d.transaction('kv').objectStore('kv').getAllKeys();q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error)}),keep={};
  for(const k of ks){if(!String(k).startsWith('tab:'))continue;const id=String(k).slice(4);if(ids.has(id))keep[id]=await kv(k);else await kv(k,null)}return keep}
async function tidy(){const cur=await kv('cur'),keep=new Set(Object.values(await used()));if(cur)keep.add(cur);for(const n of await caches.keys()){const m=/^dmm-page-(\\d+)$/.exec(n);if(m&&!keep.has(+m[1]))await caches.delete(n)}}
async function file(v,p){const ca=await caches.open('dmm-page-'+v),L=await ca.match('/__dmm-files.json');if(!L)return null;const fl=await L.json();return fl.files.includes(p.slice(1))?ca.match(p):null}
self.addEventListener('message',e=>{const p=e.ports[0],m=e.data||{};e.waitUntil((async()=>{try{
  if(m.t==='ready'){const v=+m.v;if(!(v>0)||!(await file(v,'/agents.html')))throw new Error('версия '+m.v+' не скачана');await kv('cur',v);await tidy();p&&p.postMessage({ok:true,v});return}
  if(m.t==='cur'){p&&p.postMessage({v:(await kv('cur'))||0});return}
  p&&p.postMessage({error:'неизвестная команда'})}catch(x){p&&p.postMessage({error:String(x&&x.message||x)})}})())});
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);if(r.method!=='GET'||u.origin!==location.origin)return;
  const nav=r.mode==='navigate'&&(u.pathname==='/'||u.pathname==='/agents.html');if(!nav&&!IFC.test(u.pathname))return;
  e.respondWith((async()=>{const cur=await kv('cur').catch(()=>0);
    if(nav){const w=+u.searchParams.get('dmmv')||0,x0=w&&await file(w,'/agents.html');/* фоновая часть вкладки — версия этой вкладки */
      if(x0){const id=e.resultingClientId;if(id)await kv('tab:'+id,w);return x0}
      if(w)return new Response('Версия интерфейса '+w+' этой вкладки больше не сохранена: обновите вкладку.',{status:410,headers:{'content-type':'text/plain; charset=utf-8'}});/* фоновая часть не открывается другой версией */
      if(!cur)return fetch(r);const x=await file(cur,'/agents.html');if(!x)return fetch(r);const id=e.resultingClientId;if(id)await kv('tab:'+id,cur);return x}
    let v=e.clientId&&await kv('tab:'+e.clientId).catch(()=>0);if(!v&&cur){v=cur;if(e.clientId)await kv('tab:'+e.clientId,cur)}
    return (v&&await file(v,u.pathname))||fetch(r)})())});
`;
// загрузчик: адрес помощника без сохранённого интерфейса — переход на постоянный адрес этого же помощника, service worker, скачивание с ходом, перезагрузка в интерфейс
const PG_LOADER = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DMM</title>
<style>:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#eef0f3;color:#1d1d1b}@media(prefers-color-scheme:dark){body{background:#1b1a18;color:#eceae4}}main{max-width:460px;padding:24px}progress{width:100%}button{font:inherit;padding:6px 14px;margin-top:10px}</style></head>
<body><main><h1 style="font-size:20px">DMM</h1><p id="m">Загружаю интерфейс DMM…</p><progress id="p" hidden></progress><div><button id="r" hidden>Повторить</button><button id="o" hidden>Скачать dmm.html</button></div></main>
<script src="/dmm-load.js"></script><script>
const m=document.getElementById('m'),p=document.getElementById('p'),r=document.getElementById('r'),o=document.getElementById('o');
const mb=x=>(x/1048576).toFixed(1);
o.onclick=async()=>{o.disabled=true;try{await DMM_LOAD.one();m.textContent='dmm.html скачан: откройте его в браузере.'}catch(e){m.textContent='Не скачался dmm.html: '+e.message}o.disabled=false};
async function go(){r.hidden=true;
  if(!('serviceWorker' in navigator)||!window.caches||!window.isSecureContext){m.textContent='Этот браузер не сохраняет страницу с этого адреса. Можно скачать интерфейс одним файлом и открыть его.';o.hidden=false;return}
  try{const j=await (await fetch('/dmm-page.json',{cache:'no-store'})).json();
    if(j.own&&new URL(j.own).origin!==location.origin&&!/^(127\.0\.0\.1|localhost)$/.test(location.hostname)){/* на 127.0.0.1 — остаётся: страница хранится на этом устройстве (запрос 55) */const k=await fetch(j.own+'/dmm-page.json',{cache:'no-store'}).then(x=>x.json()).catch(()=>null);if(k&&k.pid===j.pid){location.replace(new URL(j.own).origin+location.pathname+location.search+location.hash);return}}}catch(e){}
  try{await navigator.serviceWorker.register('/dmm-sw.js',{scope:'/'});await navigator.serviceWorker.ready;
    const c=await DMM_LOAD.sw('cur'),n=+sessionStorage.getItem('dmm-ld')||0;/* сохранённая версия есть (открыли без service worker, например жёстким обновлением) — обычное обновление; дважды не помогло — ошибка */
    if(c.v&&n<2){sessionStorage.setItem('dmm-ld',String(n+1));location.reload();return}
    if(navigator.storage&&navigator.storage.persist)navigator.storage.persist().catch(()=>{});
    p.hidden=false;const v=await DMM_LOAD.install((i,n,d,a)=>{p.max=a||1;p.value=d;m.textContent='Загружаю интерфейс DMM: файл '+i+' из '+n+', '+mb(d)+' из '+mb(a)+' МБ'});
    sessionStorage.setItem('dmm-ld','1');m.textContent='Интерфейс DMM '+v+' сохранён. Открываю…';location.reload()}
  catch(e){p.hidden=true;m.textContent='Не скачался интерфейс: '+e.message;r.hidden=false;o.hidden=false}}
r.onclick=()=>{sessionStorage.removeItem('dmm-ld');go()};go();
</script></body></html>`;
// копий интерфейса у помощника нет (запрос 55, решение 4): /page/put и /page/done убраны; старая папка копий удаляется
fs.rm(path.join(PG_DIR, 'cur'), {recursive: true, force: true}).catch(() => {}); fs.rm(path.join(PG_DIR, 'srv'), {recursive: true, force: true}).catch(() => {});

// ---------- сервер на устройстве (запрос 30, решение 23): копии работы сохранений от страниц, подхват работы, когда страница пропала,
// страница-сервер — та же программа в браузере без окна с адреса 127.0.0.1 и ключом запуска. Копии — только в своём каталоге, обменом данных не рассылаются
const SRV_DIR = path.join(os.homedir(), '.agents-helper-srv'), SRV = new Map(), SRV_P = new Map();
const SRV_T = process.env.DMM_SRV_FAST === '1' ? 8000 : 30000; // сколько молчания — пропажа (в тестах — 8 с: больше 5 с между отметками вкладки)
const srvId = v => { v = String(v || ''); if (!/^[0-9A-Za-z_-]{1,60}$/.test(v)) throw new Error('неверный id сохранения'); return v; };
const srvMe = () => 'dev:' + cfg.net.id;
const srvDl = s => (s && s.data && Array.isArray(s.data.dialogs) ? s.data.dialogs : []).filter(D => D && D.id);
const srvMine = s => srvDl(s).filter(D => D.ck && D.ck.by === srvMe());
const dead0 = (s, T) => { const S = +((s.data && s.data.chat && s.data.chat.stop) || 0); return !!(T && S && (+(T.t0 || T.at) || 0) <= S); };
const srvTurn = s => { const c = s && s.data && s.data.chat; return c && c.turn && typeof c.turn === 'object' ? c.turn : null; }; // снимок хода Ассистента в копии (запрос 54)
const srvWork = s => srvMine(s).length > 0 || (srvTurn(s) || {}).by === srvMe(); // этот помощник ведёт работу сохранения: диалоги или ход Ассистента
async function srvKeep(s) { await fs.mkdir(SRV_DIR, {recursive: true, mode: 0o700}); await fs.writeFile(path.join(SRV_DIR, s.id + '.json'), JSON.stringify(s), {mode: 0o600}); }
(async () => { try { for (const f of await fs.readdir(SRV_DIR)) if (f.endsWith('.json')) { try { const s = JSON.parse(await fs.readFile(path.join(SRV_DIR, f), 'utf8')); if (s && s.id) SRV.set(s.id, s); } catch (e) {} } } catch (e) {}
  setTimeout(() => { for (const s of SRV.values()) srvTell(s, 'ask', {id: s.id}); }, 3000).unref(); })(); // после запуска: где теперь работа — спросить устройства работы (пока его не было, её могли взять)
// ---------- движок DMM на помощнике (запрос 46, решение 3): раздел движка из Helpers (page/engine.js; размер и sha256 — page/version.json, поле engine) ведёт работу
// сохранения вместо страницы-сервера: отдельный процесс Node (этот же файл с --engine), раздел — в vm без require и process; с помощником — каналом между процессами
// (те же действия, что у страницы-сервера: boot, put, beat, cmd, wait, parked, done, act). Доверие к файлу — как у самообновления: сверка с version.json того же репозитория.
// Движок берёт сохранение, только если знает его формат данных (поле v данных не новее engine.schema); нет движка или формат новее — страница-сервер, как прежде
const ENG_DIR = path.join(PG_DIR, 'engine'), ENG_BASE = process.env.DMM_ENGINE_URL || UPD_URL.replace(/[^/]*$/, '') + 'page/';
let ENG = null; // {v, schema, sha256, size} — проверенный движок на диске
let ENG_FAIL = 0, ENG_OFF = ''; // движок падал сразу при запуске 3 раза подряд — этот файл (sha256) здесь не запускается, пока не придёт другой
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
async function engLoad() { try { const m = JSON.parse(await fs.readFile(path.join(ENG_DIR, 'engine.json'), 'utf8')), b = await fs.readFile(path.join(ENG_DIR, 'engine.js'));
  if (b.length === +m.size && sha256(b) === m.sha256) { ENG = {v: m.v, schema: m.schema, sha256: m.sha256, size: m.size}; if (m.off) ENG_OFF = m.sha256; } } catch (e) {} }
let ENG_DL = null;
async function engDl() { if (ENG_DL) return ENG_DL; ENG_DL = (async () => { try {
  const r = await get(ENG_BASE + 'version.json?t=' + Date.now(), {timeout: 30000}); if (!r.ok) return; const v = await r.json(), e = v && v.engine;
  if (!e || !/^[0-9a-f]{64}$/.test(String(e.sha256 || '')) || !(+e.size > 0) || !(+e.schema > 0)) return;
  await engVendor(v).catch(er => console.log('Библиотеки движка DMM: ' + er.message));
  if (ENG && ENG.sha256 === e.sha256) return;
  const x = await get(ENG_BASE + 'engine.js?t=' + Date.now(), {timeout: 120000}); if (!x.ok) return; const b = Buffer.from(await x.arrayBuffer());
  if (b.length !== +e.size || sha256(b) !== e.sha256) { console.log('Движок DMM: скачанный файл не сошёлся с version.json — не взят'); return; }
  const m = {v: +v.v || 0, schema: +e.schema, sha256: e.sha256, size: b.length};
  await fs.mkdir(ENG_DIR, {recursive: true, mode: 0o700}); await fs.writeFile(path.join(ENG_DIR, 'engine.js.new'), b, {mode: 0o600}); await fs.rename(path.join(ENG_DIR, 'engine.js.new'), path.join(ENG_DIR, 'engine.js'));
  await fs.writeFile(path.join(ENG_DIR, 'engine.json'), JSON.stringify(m), {mode: 0o600}); ENG = m; ENG_FAIL = 0;
  console.log('Движок DMM ' + m.v + ' (формат данных ' + m.schema + ') скачан из Helpers'); } catch (e) {} finally { ENG_DL = null; } })(); return ENG_DL; }
// библиотеки для страницы движка (запрос 55, решение 4): vendor/*.js из Helpers (картинки, PDF, документы), сверка размера и sha256; уже есть такие же — не качаются
async function engVendor(v) { const F = Object.entries((v && v.files) || {}).filter(([f, x]) => /^vendor\/[\w.-]+\.js$/.test(f) && x && /^[0-9a-f]{64}$/.test(String(x.sha256 || '')));
  const d = path.join(ENG_DIR, 'vendor'); await fs.mkdir(d, {recursive: true, mode: 0o700});
  for (const [f, x] of F) { const t = path.join(ENG_DIR, f); try { if (sha256(await fs.readFile(t)) === x.sha256) continue; } catch (er) {}
    const r = await get(ENG_BASE + f + '?t=' + Date.now(), {timeout: 120000}); if (!r.ok) throw new Error(f + ': ' + r.status); const b = Buffer.from(await r.arrayBuffer());
    if (b.length !== +x.size || sha256(b) !== x.sha256) throw new Error(f + ' не сошёлся с version.json');
    await fs.writeFile(t + '.new', b, {mode: 0o600}); await fs.rename(t + '.new', t); } }
engLoad().then(() => { if (!ENG) engDl(); }); // движка ещё нет — скачать (без него работа без страницы не идёт); новый — только по кнопке «Проверить обновление» (запрос 54)
// виджеты DMM на экране телефона (запрос 50): снимок вида для телефона от страницы — в папку виджетов, список — для «Виджета DMM» в DMM Helper; нажатие открывает интерфейс
const WDG_DIR = path.join(os.homedir(), '.agents-helper', 'widgets');
H['/widgets/put'] = async b => { const id = String(b.id || ''); if (!/^w[0-9a-z]{1,40}$/.test(id)) throw new Error('неверный id виджета');
  const png = Buffer.from(String(b.png || ''), 'base64'); if (png.length < 8 || png.length > 4e6 || png.readUInt32BE(0) !== 0x89504e47) throw new Error('снимок виджета — не PNG до 4 МБ');
  await fs.mkdir(WDG_DIR, {recursive: true, mode: 0o700}); await fs.writeFile(path.join(WDG_DIR, id + '.png'), png, {mode: 0o600});
  const lf = path.join(WDG_DIR, 'list.json'); let L = []; try { L = JSON.parse(await fs.readFile(lf, 'utf8')); } catch (e) {} if (!Array.isArray(L)) L = [];
  L = L.filter(x => x && x.id !== id).concat([{id, name: String(b.name || 'Виджет').slice(0, 80), save: String(b.save || ''), at: Date.now(), open: ''}]);
  await fs.writeFile(lf, JSON.stringify(L), {mode: 0o600}); await wdgLink(true);
  return {ok: true}; };
// адрес, который открывает нажатие «Виджета DMM», — нынешний адрес помощника (адрес туннеля меняется при перезапуске): пишется в list.json при каждой смене, затем команда службе «wdg»
async function wdgLink(force) { const lf = path.join(WDG_DIR, 'list.json'); let L; try { L = JSON.parse(await fs.readFile(lf, 'utf8')); } catch (e) { return; } if (!Array.isArray(L)) return;
  const base = String((ownUse() ? cfg.own : NET.url) || '').replace(/\/$/, ''); let ch = false;
  L.forEach(x => { if (!x || !x.id) return; const o = base ? base + '/#w=' + x.id : ''; if (x.open !== o) { x.open = o; ch = true; } });
  if (ch) await fs.writeFile(lf, JSON.stringify(L), {mode: 0o600});
  if ((ch || force) && DMMAPP && APKV >= 8) { try { const A = await axOpen(); try { await A.cmd('wdg'); } finally { A.end(); } } catch (e) {} } } // DMM Helper перерисовывает «Виджеты DMM» на экране
H['/engine/update'] = async () => { await engDl(); return {engine: ENG ? {v: ENG.v, schema: ENG.schema} : null}; }; // «Проверить новый движок» в карточке помощника
const engOk = () => !!ENG && ENG_OFF !== ENG.sha256;
const engFits = s => engOk() && s.engOff !== ENG.sha256 && !(+((s.data || {}).v) > ENG.schema); // engOff — движок падал на этом сохранении
// файл движка не запускается на этом устройстве: отметка в описании на диске (переживает перезапуск помощника; новый файл — новое описание без неё)
function engOff() { if (!ENG) return; ENG_OFF = ENG.sha256; fs.writeFile(path.join(ENG_DIR, 'engine.json'), JSON.stringify(Object.assign({}, ENG, {off: true})), {mode: 0o600}).catch(() => {}); }
// адреса, которые пользователь задал сам (его нейросети по адресу и MCP-серверы): движку можно и в сеть устройства
function engAllow(s) { const A = new Set(), c = s.cfg || {}; for (const k of ['agents-llm-v1', 'agents-mcp-v1']) { let v = c[k]; try { if (typeof v === 'string') v = JSON.parse(v); } catch (e) { v = null; }
    (Array.isArray(v) ? v : v && Array.isArray(v.provs) ? v.provs : []).forEach(x => { try { if (x && x.url) A.add(new URL(String(x.url)).hostname.replace(/^\[|\]$/g, '').toLowerCase()); } catch (e) {} }); }
  return [...A]; }
async function engStart(s) { let code; try { code = await fs.readFile(path.join(ENG_DIR, 'engine.js')); } catch (e) { return false; }
  if (!ENG || sha256(code) !== ENG.sha256) return false;
  const env = {}; ['PATH', 'LD_LIBRARY_PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot'].forEach(k => { if (process.env[k] != null) env[k] = process.env[k]; }); // чтобы Node запустился (DMM Helper: библиотеки — LD_LIBRARY_PATH); ключи и настройки помощника движку не даются
  const p = spawn(process.execPath, [fileURLToPath(import.meta.url), '--engine'], {stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env, windowsHide: true});
  const x = {p, key: '', tk: null, dir: '', t0: Date.now(), eng: true, sha: ENG.sha256}; SRV_P.set(s.id, x); // sha — файл, с которым запущен (ENG может смениться, пока процесс идёт)
  p.on('error', () => {}); // канал к уже закрытому процессу (EPIPE) — не роняет помощника
  let err = ''; p.stderr.on('data', d => { err = (err + d).slice(-4000); String(d).split('\n').filter(Boolean).slice(0, 5).forEach(l => console.log('Движок «' + (s.name || s.id) + '»: ' + l.slice(0, 300))); });
  // падения сразу после запуска (раньше 30 с; код ошибки или сигнал): процесс не дошёл до кода движка (нет «up») — это файл движка: 3 раза подряд — он здесь не запускается,
  // отметка — на диске, пока не придёт другой; дошёл и упал — это работа этого сохранения: 3 раза подряд — его ведёт не движок (страница-сервер, если есть), причина — вкладке
  p.on('exit', (code, sig) => { const y = SRV_P.get(s.id); if (y && y.p === p) SRV_P.delete(s.id); if (!(y && y.p === p)) return; // закрыл сам помощник — не падение
    const last = err ? err.trim().split('\n').pop().slice(0, 300) : '';
    if ((code || sig) && Date.now() - x.t0 < 30000) {
      if (!x.up) { if (ENG && x.sha === ENG.sha256 && ++ENG_FAIL >= 3) { engOff(); console.log('Движок DMM не запускается на этом устройстве (3 раза подряд): работа без окна — как прежде, без движка' + (last ? '. Последняя ошибка: ' + last : '')); } }
      else if ((s.engFail = {sha: x.sha, n: (s.engFail && s.engFail.sha === x.sha ? +s.engFail.n || 0 : 0) + 1}).n >= 3) { s.engOff = x.sha; /* счёт — у этого файла движка: новый файл начинает заново */ s.wait = 'движок DMM не справился с этим сохранением' + (last ? ': ' + last : ''); srvKeep(s).catch(() => {});
        console.log('Сохранение «' + (s.name || s.id) + '»: движок DMM падал при его работе 3 раза подряд — его ведёт не движок' + (last ? '. Последняя ошибка: ' + last : '')); } }
    else { if (x.up) s.engFail = null; if (Date.now() - x.t0 >= 30000 && ENG && x.sha === ENG.sha256) ENG_FAIL = 0; } }); // дошёл до кода движка и закончил без ошибки или проработал дольше 30 с — серия сохранения прервана; дольше 30 с — и серия файла
  p.on('message', m => { if (m && m.up === 1) { x.up = true; if (ENG && x.sha === ENG.sha256) ENG_FAIL = 0; } }); // код движка выполнился: файл рабочий
  p.on('message', async m => { if (!m || typeof m.r !== 'number' || typeof m.p !== 'string' || !m.p.startsWith('/')) return; const y = SRV_P.get(s.id); if (!y || y.p !== p) return;
    const [c, j] = await srvSelf([s.id, y], false, s, m.p, m.b && typeof m.b === 'object' ? m.b : {});
    try { p.send(c === 200 ? {r: m.r, b: j} : {r: m.r, err: String((j && j.error) || ('ошибка ' + c))}); } catch (e) {} });
  const [, boot] = await srvSelf([s.id, x], true, s, '/boot', {});
  try { p.send({code: code.toString('utf8'), boot, allow: engAllow(s)}); } catch (e) { srvClose(s.id); return false; }
  console.log('Сохранение «' + (s.name || s.id) + '»: работа идёт на этом устройстве (движок DMM ' + ENG.v + ')'); return true; }
const srvCan = async () => engOk() || (!TERMUX && ((await brList().catch(() => [])).length > 0 || !!CFT_PF)); // движок или браузер для страницы-сервера
// чем вести работу сохранения: движком (знает формат данных) или страницей-сервером (её код этой версии есть)
const brOk = async () => { try { const f = (await brList())[0]; if (!f) return false; if (f.tx) return await chrReady(); return await exists(f.bin); } catch (e) { return false; } }; // браузер помощника есть на диске (тот, который откроет brBin)
const pgBad = s => s.pgFail && s.pgFail.sha === (ENG && ENG.sha256) && s.pgFail.n >= 3; // страница движка этого кода обработки закрывалась сама раньше минуты 3 раза подряд
const srvHow = async s => !engFits(s) ? '' : !pgBad(s) && await brOk() ? 'page' : 'eng'; // запрос 55, решение 4: сначала страница движка в браузере помощника (и на телефоне — его Chromium), иначе движок в Node // запрос 55, решение 4: страница движка в браузере помощника (картинки, PDF), нет браузера — движок в Node
// копия от другого устройства сети: работа его страницы-сервера (отметки — его, данные — его)
const srvPack = (k, o) => { const m = JSON.stringify(Object.assign({from: cfg.net.id, ts: Date.now()}, o)); return {m, s: hm(cfg.net.key, k + '|' + m)}; };
const srvOpen = (k, j) => { if (!netOn() || !j || typeof j.m !== 'string' || !same(j.s, hm(cfg.net.key, k + '|' + j.m))) return null; try { const m = JSON.parse(j.m); return Math.abs(Date.now() - +m.ts) > 120000 ? null : m; } catch (e) { return null; } };
function srvTell(s, k, o) { if (!netOn()) return; for (const id of s.devs || []) { const p = (cfg.net.peers || {})[id]; if (p && id !== cfg.net.id) netPeer(id, p, '/net/srv', srvPack('srv', Object.assign({k}, o))).catch(() => {}); } }
const srvUnpark = (s, id) => { s.cmd = (s.cmd || []).filter(c => !(c.c === 'park' && c.d === id)); }; // работа диалога снова здесь — старая команда «отпустить» по нему не нужна
const srvShare = s => srvTell(s, 'copy', {b: {id: s.id, name: s.name, time: s.time, ver: s.ver, devs: s.devs, dd: s.dd, pref: s.pref, hold: !!s.hold, fin: s.fin, data: s.data, cfg: s.cfg}, o: s.o}); // копия устройства — остальным устройствам работы
// данные копии (решение 23): у снимка работы — кто её ведёт (ck.by) и с какого времени (ck.at). Двое взяли одну работу — остаётся тот, кто взял позже; ход работы
// того же владельца обновляет только он сам; без снимка (кончил или остановил) — только от того, кто её вёл; снимок запуска, начатого до итога устройства (fin), итог не затирает.
// Работу этого устройства взял другой — открытая страница-сервер её отпускает
function srvMerge(s, data, from) { const F = s.fin || (s.fin = {}), ft = id => +((F[id] || {}).t || 0), fs = id => +((F[id] || {}).seq || 0), fn = id => +((F[id] || {}).n || 0), nw = (I, id) => (+I.seq || 0) > fs(id) || (Array.isArray(I.msgs) ? I.msgs.length : 0) > fn(id), at = D => +((D && D.ck && D.ck.at) || 0), snd = String(from || ''), me = srvMe();
  const cur = new Map(srvDl(s).map(D => [D.id, D])), inc = Array.isArray(data.dialogs) ? data.dialogs : [], lost = [];
  const pick = (E, I) => { if (!E) return I;
    if (E.ck && I.ck) { if (at(I) !== at(E)) return at(I) > at(E) ? I : E; return E.ck.by === I.ck.by && E.ck.by === snd && E.ck.by !== me ? I : E; }
    if (E.ck) return E.ck.by === snd || +(I.ce || 0) > at(E) ? I : E; // ce — работа там кончилась или остановлена позже, чем взята здесь
    if (I.ck && +(E.ce || 0) > at(I)) return E;
    if (I.ck) return (E.id in F) && at(I) <= ft(E.id) && !nw(I, E.id) ? E : I; // новее итога по времени или по числу писем и сообщений (часы устройств могут расходиться)
    return (E.id in F) && !nw(I, E.id) ? E : I; };
  const d = Object.assign({}, data);
  d.dialogs = inc.map(I => { if (!I || !I.id) return I; const E = cur.get(I.id), W = pick(E, I);
    if (W === I && E && E.ck && E.ck.by === me && !(I.ck && I.ck.by === me)) lost.push(I.id);
    if (W === I && (I.id in F) && (I.ck ? at(I) > ft(I.id) || nw(I, I.id) : nw(I, I.id))) delete F[I.id];
    return W; });
  cur.forEach((E, id) => { if (!inc.some(x => x && x.id === id) && E.ck && String(E.ck.by || '').startsWith('dev:')) d.dialogs.push(E); });
  const EC = (s.data && s.data.chat) || {}, IC = data.chat || {}, ES = +EC.stop || 0, IS = +IC.stop || 0, dead = (T, S) => !!(T && S && (+(T.t0 || T.at) || 0) <= S); // «Остановить» (запрос 58, решение 9): переписка с более новой остановкой — целиком, мёртвый ход снимается
  if (ES !== IS) { const ET = srvTurn(s), W = IS > ES ? IC : EC; d.chat = Object.assign({}, W, {turn: dead(W.turn, Math.max(ES, IS)) ? null : (W.turn || null)});
    if (IS > ES && ET && ET.by === me && dead(ET, IS) && (SRV_P.has(s.id) || SRV_ST.has(s.id))) s.cmd = (s.cmd || []).concat([{c: 'tstop'}]); }
  else { const ET = srvTurn(s), IT = data.chat && data.chat.turn; // ход Ассистента ведёт этот помощник (запрос 54): копия вкладки его не стирает; вкладка взяла ход позже — здесь он отпускается
    if (ET && ET.by === me && snd !== me && !(IT && IT.by === me)) { if (IT && (+IT.at || 0) > (+ET.at || 0)) { if (SRV_P.has(s.id) || SRV_ST.has(s.id)) s.cmd = (s.cmd || []).concat([{c: 'tpark'}]); } else d.chat = s.data.chat; } }
  if (d.chat && dead(d.chat.turn, +d.chat.stop || 0)) d.chat = Object.assign({}, d.chat, {turn: null});
  { const x = SRV_P.get(s.id); if (x && x.led) lost.forEach(id => x.led.delete(id)); }
  if (lost.length && (SRV_P.has(s.id) || SRV_ST.has(s.id))) s.cmd = (s.cmd || []).concat(lost.map(id => ({c: 'park', d: id})));
  return d; }
async function srvPut(b, o, from) {
  const id = srvId(b.id), s0 = SRV.get(id), s = s0 || {id, cmd: [], beats: {}};
  if (b.data && typeof b.data === 'object') s.data = srvMerge(s, b.data, from || String(b.by || ''));
  ['name', 'time', 'ver', 'by'].forEach(k => { if (b[k] != null) s[k] = String(b[k]).slice(0, 300); });
  if (b.cfg && typeof b.cfg === 'object') s.cfg = b.cfg;
  if (String(from || '').startsWith('dev:') && b.fin && typeof b.fin === 'object') Object.entries(b.fin).forEach(([k, f]) => { if (f && typeof f === 'object' && +f.t > +(((s.fin = s.fin || {})[k] || {}).t || 0)) s.fin[k] = {t: +f.t, seq: +f.seq || 0, n: +f.n || 0}; });
  if (Array.isArray(b.devs)) s.devs = b.devs.map(String).slice(0, 20);
  if (b.dd && typeof b.dd === 'object') s.dd = Object.fromEntries(Object.entries(b.dd).slice(0, 200).map(([k, v]) => [String(k), (Array.isArray(v) ? v : []).map(String).slice(0, 20)])); // устройства работы каждого диалога
  if (!String(from || '').startsWith('dev:')) s.hold = !!b.hold; else if (b.hold != null) s.hold = !!b.hold;
  if (b.pref && typeof b.pref === 'object') s.pref = Object.fromEntries(Object.entries(b.pref).slice(0, 200).map(([k, v]) => [String(k), String(v)])); // «Конкретное устройство» правила диалога: id устройства сети
  if (o) s.o = o; s.beats = s.beats || {}; s.beats[from || String(b.by || 'tab')] = Date.now(); s.done = false;
  SRV.set(id, s); await srvKeep(s); return s; }
H['/srv/copy'] = async (b, o) => { if (!(await srvCan())) throw new Error('на этом устройстве нет движка DMM и браузера для работы без окна');
  const s = await srvPut(b, o); const page = engFits(s); // движок этого формата данных есть — код страницы не нужен
  srvTell(s, 'copy', {b: {id: s.id, name: s.name, time: s.time, ver: s.ver, by: s.by, devs: s.devs, dd: s.dd, pref: s.pref, hold: !!s.hold, fin: s.fin, data: s.data, cfg: s.cfg}, o});
  return {ok: true, page}; };
H['/srv/beat'] = async b => { const t = Date.now(); for (const id of (Array.isArray(b.ids) ? b.ids : []).map(String)) { const s = SRV.get(id); if (s) { s.beats[String(b.by || 'tab')] = t; srvTell(s, 'beat', {id, by: String(b.by || 'tab')}); } } return {ok: true}; };
H['/srv/list'] = async () => ({srv: await srvCan(), items: [...SRV.values()].map(s => ({id: s.id, name: s.name, run: SRV_P.has(s.id), wait: s.wait || '', done: !!s.done, dev: cfg.net.id,
  turn: (T => T ? {by: String(T.by || ''), at: +T.at || 0, t0: +T.t0 || 0} : null)(srvTurn(s)), cn: ((s.data && s.data.chat && s.data.chat.msgs) || []).length, // ход Ассистента и число сообщений переписки (запрос 54)
  dialogs: srvDl(s).filter(D => D.ck).map(D => ({d: D.id, by: D.ck.by, at: +D.ck.at || 0})), fin: Object.entries(s.fin || {}).map(([d, f]) => ({d, t: +(f && f.t) || 0, seq: +(f && f.seq) || 0, n: +(f && f.n) || 0}))}))});
H['/srv/get'] = async b => { const s = SRV.get(srvId(b.id)), t = Date.now();
  const alive = s ? Object.fromEntries(srvDl(s).filter(D => D.ck && String(D.ck.by || '').startsWith('dev:')).map(D => [D.id, t - (+(s.beats || {})[D.ck.by] || 0) < SRV_T])) : {}; // работа диалога на устройстве идёт: его отметки свежие
  return s ? {id: s.id, name: s.name, time: s.time, data: s.data, wait: s.wait || '', asks: s.asks || {}, alive, run: SRV_P.has(s.id), done: !!s.done, dev: cfg.net.id} : {none: true}; };
H['/srv/cmd'] = async b => { const s = SRV.get(srvId(b.id)); if (!s) throw new Error('нет копии этого сохранения'); const c = b.cmd && typeof b.cmd === 'object' ? b.cmd : {};
  s.cmd = (s.cmd || []).concat([{d: String(c.d || ''), c: String(c.c || ''), text: c.text == null ? undefined : String(c.text).slice(0, 100000), to: c.to, i: c.i, k: c.k == null ? undefined : String(c.k).slice(0, 100), yes: !!c.yes}]).slice(-100); return {ok: true}; };
// работа диалога d (нет — всех) уходит отсюда к странице by: страница-сервер отпускает её, снимок отдаётся
H['/srv/take'] = async b => { const s = SRV.get(srvId(b.id)); if (!s) throw new Error('нет копии этого сохранения'); const by = String(b.by || ''), d = b.d ? String(b.d) : '';
  if (SRV_P.has(s.id) && srvMine(s).some(D => !d || D.id === d)) { s.parked = false; const pc = {c: 'park', d}; s.cmd = (s.cmd || []).concat([pc]);
    for (let i = 0; i < 300 && SRV_P.has(s.id) && !s.parked; i++) await wait(100);
    s.cmd = (s.cmd || []).filter(c => c !== pc);
    if (SRV_P.has(s.id) && !s.parked) throw new Error('страница-сервер не отпустила работу за 30 с — попробуйте ещё раз'); }
  const ta = Date.now(); srvMine(s).forEach(D => { if (!d || D.id === d) { D.ck.by = by; D.ck.at = ta; } }); if (d && s.asks) delete s.asks[d]; else s.asks = {}; s.hold = false;
  if (by) { s.by = by; s.beats[by] = Date.now(); srvTell(s, 'beat', {id: s.id, by}); } await srvKeep(s); srvShare(s); // остальные устройства тоже считают вкладку на связи
  if (!srvMine(s).length) srvClose(s.id); return {data: s.data}; }; // страница отпустила работу этого диалога; другие диалоги идут дальше
// работа диалога d переходит сюда (переключатель «Где идёт работа»): копию уже положила страница, снимок — этого устройства
H['/srv/run'] = async b => { const s = SRV.get(srvId(b.id)); if (!s) throw new Error('нет копии этого сохранения');
  const ids = (Array.isArray(b.ds) ? b.ds : [b.d]).map(x => String(x || '')), L = srvDl(s).filter(x => ids.includes(x.id) && x.ck);
  if (!L.length) throw new Error('у диалога нет идущей работы');
  const was = SRV_P.has(s.id) || SRV_ST.has(s.id), prev = L.map(D => D.ck.by);
  if (!was && !(await srvHow(s))) throw new Error('работа здесь не откроется: у помощника нет кода обработки DMM для этого формата данных');
  L.forEach(D => { D.ck.by = srvMe(); D.ck.at = Math.max(Date.now(), +D.ck.at || 0); srvUnpark(s, D.id); }); s.done = false; await srvKeep(s); srvShare(s);
  if (was) s.cmd = (s.cmd || []).concat(L.map(D => ({c: 'revive', d: D.id}))); // страница-сервер уже открыта — продолжит и эти диалоги
  else if (!(await srvStart(s).catch(() => false))) { L.forEach((D, i) => { D.ck.by = prev[i]; }); await srvKeep(s); srvShare(s); throw new Error('страница-сервер не открылась'); }
  return {ok: true}; };
H['/srv/stop'] = async b => { const s = SRV.get(srvId(b.id)); if (!s) return {ok: true}; s.cmd = (s.cmd || []).concat([{c: 'stop', d: String(b.d || '')}]); return {ok: true}; };
const SRV_ST = new Set(); // страница-сервер открывается (между проверкой и записью есть ожидание)
async function srvStart(s) { if (SRV_P.has(s.id) || SRV_ST.has(s.id)) return false; SRV_ST.add(s.id); try { return await srvStart0(s); } finally { SRV_ST.delete(s.id); } }
async function srvStart0(s) {
  const how = SRV_P.has(s.id) ? '' : await srvHow(s); if (!how) return false;
  s.cmd = (s.cmd || []).filter(c => c.c !== 'park' && c.c !== 'revive'); if (SRV_NL && s.nl) s.cmd = s.cmd.concat(s.nl.map(d => ({c: 'park', d})));
  if (how === 'eng') return engStart(s); // нет сети — отпущенное и у новой страницы; новая страница открывается со своими данными: старые «отпустить» и «продолжить» не нужны
  const B = await brBin(''), key = crypto.randomBytes(24).toString('hex'), tk = crypto.randomBytes(24).toString('hex'), dir = path.join(BR_DIR, 'srv-' + s.id);
  await fs.rm(dir, {recursive: true, force: true}); await fs.mkdir(dir, {recursive: true});
  const url = 'http://127.0.0.1:' + PORT + '/srv/eng/host.html#srv=' + s.id + '&t=' + tk; // страница движка: только код обработки и библиотеки (запрос 55, решение 4) // в адресе (его видно в списке процессов) — одноразовый билет: страница меняет его на ключ при первом запросе
  let env = process.env; if (B.tx) { const root = txRoot(), tmp = path.join(dir, 'tmp'), fc = path.join(dir, 'fonts.conf'); await fs.mkdir(tmp, {recursive: true}); // телефон: Chromium DMM Helper — с его библиотеками и шрифтами, как у браузера агентов (brStartTx)
    await fs.writeFile(fc, '<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>/system/fonts</dir><dir>/product/fonts</dir><cachedir>' + path.join(dir, 'fc') + '</cachedir></fontconfig>');
    env = Object.assign({}, process.env, {LD_LIBRARY_PATH: path.join(root, 'lib') + ':' + path.dirname(B.bin), PREFIX: root, HOME: dir, TMPDIR: tmp, FONTCONFIG_FILE: fc}); }
  const p = spawn(B.bin, ['--headless=new', '--user-data-dir=' + path.join(dir, 'prof'), '--no-first-run', '--no-default-browser-check', '--disable-features=Translate']
    .concat((process.getuid && process.getuid() === 0) || B.tx ? ['--no-sandbox'] : [], B.tx ? ['--disable-dev-shm-usage', '--disable-gpu'] : [], [url]), {stdio: 'ignore', env, cwd: dir});
  const ent = {p, key, tk, dir, t0: Date.now()}; SRV_P.set(s.id, ent); console.log('Сохранение «' + (s.name || s.id) + '»: работа идёт на этом устройстве (страница движка в браузере помощника, без окна)');
  const t0 = Date.now(); let gone = false; const end = () => { if (gone) return; gone = true; const x = SRV_P.get(s.id); if (x && x.p === p) SRV_P.delete(s.id); fs.rm(dir, {recursive: true, force: true}).catch(() => {});
    if (ent.closed) return; const sha = ENG && ENG.sha256; // закрыл сам помощник (работу забрали) — не сбой
    if (!s.done && Date.now() - t0 < 60000) { s.pgFail = {sha, n: (s.pgFail && s.pgFail.sha === sha ? s.pgFail.n : 0) + 1}; if (s.pgFail.n >= 3) console.log('Сохранение «' + (s.name || s.id) + '»: страница движка в браузере помощника закрывается сразу — работу ведёт движок в Node (до нового кода обработки)'); } else delete s.pgFail; };
  p.on('exit', end); p.on('error', e => { console.log('Страница движка: браузер не запустился — ' + ((e && e.message) || e)); end(); }); // нет права на запуск и т. п.: помощник не падает, это сбой
  return true; }
function srvClose(id) { const x = SRV_P.get(id); if (!x) return; SRV_P.delete(id); x.closed = true; try { x.p.kill(); } catch (e) {} }
process.on('exit', () => { for (const x of SRV_P.values()) try { x.p.kill(); } catch (e) {} });
function srvSig() { for (const g of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(g, () => process.exit(0)); } // при остановке помощника страницы-серверы закрываются тоже
srvSig();
// подхват: страница (или устройство), которая вела работу диалога, молчит дольше SRV_T — берёт «Конкретное устройство» правила диалога, если оно на связи, иначе устройство работы с меньшим id на связи
const srvOn = id => id === cfg.net.id || Date.now() - (SEEN[id] || 0) < 60000;
function srvTaker(s, D, gone) { const P = (s.pref || {})[D.id], A = (s.dd || {})[D.id], L = (Array.isArray(A) ? A : s.devs || []).filter(id => id !== gone && srvOn(id)); // устройства работы этого диалога (галочки)
  if (P && L.includes(P)) return P; return L.sort()[0] || ''; }
const SRV_T0 = Date.now(); // помощник только что запущен: отметки с диска старые, устройств сети ещё не видно — подхват ждёт 2 × SRV_T
// сеть устройства пропала (нет ни одного сетевого адреса, кроме своего) 20 с — работа отпускается: её подхватит другое устройство или вкладка; сеть вернулась — через SRV_T,
// если за это время никто не взял её позже, работа продолжается здесь. Адресов не видно вовсе (так бывает на телефоне) — проверки нет
let SRV_SEEN = false, SRV_DN = 0, SRV_NL = 0, SRV_BK = 0;
const srvNet = () => { try { const up = Object.values(os.networkInterfaces()).flat().some(a => a && !a.internal); if (up) SRV_SEEN = true; return up || !SRV_SEEN; } catch (e) { return true; } };
async function srvNetTick(t) { if (srvNet()) { SRV_DN = 0; if (!SRV_NL) return false;
    if (!SRV_BK) { SRV_BK = t; for (const s of SRV.values()) if (s.nl) srvTell(s, 'ask', {id: s.id}); return true; }
    if (t - SRV_BK < SRV_T) return true;
    SRV_NL = SRV_BK = 0; for (const s of SRV.values()) { if (!s.nl) continue; const ds = srvMine(s).filter(D => s.nl.includes(D.id)); delete s.nl; if (!ds.length) continue;
      ds.forEach(D => srvUnpark(s, D.id)); /* время взятия прежнее: взявший или остановивший её за это время (вкладка) — позже */ s.done = false; if (SRV_P.has(s.id) || SRV_ST.has(s.id)) s.cmd = (s.cmd || []).concat(ds.map(D => ({c: 'revive', d: D.id})));
      console.log('Сохранение «' + (s.name || s.id) + '»: сеть вернулась, работу никто не взял — она продолжается здесь'); await srvKeep(s); srvShare(s); }
    return false; }
  SRV_BK = 0; if (!SRV_DN) SRV_DN = t; if (SRV_NL) return true; if (t - SRV_DN < 20000) return false;
  SRV_NL = t; for (const s of SRV.values()) { const ds = srvMine(s).map(D => D.id); if (!ds.length) continue; s.nl = ds;
    if (SRV_P.has(s.id) || SRV_ST.has(s.id)) s.cmd = (s.cmd || []).filter(c => c.c !== 'revive').concat(ds.map(d => ({c: 'park', d})));
    console.log('Сохранение «' + (s.name || s.id) + '»: нет сети 20 с — работа отпущена, чтобы она не шла в двух местах'); }
  return true; }
async function srvTick() { const t = Date.now(), fresh = t - SRV_T0 < 2 * SRV_T;
  if (await srvNetTick(t)) return; // сети нет или ждём после её возврата — ни подхвата, ни запуска страниц
  if (fresh && t - SRV_T0 > 3000) for (const s of SRV.values()) if (srvWork(s)) srvTell(s, 'ask', {id: s.id}); // пока ждёт после запуска — спрашивает снова (адреса устройств обновляются раз в 15 с)
  for (const s of SRV.values()) { if (!s.data) continue; let ch = false;
    const x = SRV_P.get(s.id), pb = Math.max(+s.pb || 0, x ? x.t0 : 0); // последний признак жизни самой страницы-сервера (её отметка, запись или открытие)
    if (x && t - pb > 3 * SRV_T) { console.log('Сохранение «' + (s.name || s.id) + '»: страница-сервер не отвечает — открывается заново'); srvClose(s.id); }
    else if ((x && t - pb < SRV_T) || SRV_ST.has(s.id)) { if (srvWork(s)) { s.beats[srvMe()] = t; srvTell(s, 'beat', {id: s.id, by: srvMe()}); } } // страница-сервер работает — устройство на связи
    if (!fresh && await srvHow(s)) for (const D of srvDl(s)) { if (!D.ck) continue; const by = String(D.ck.by || '');
      if (by === srvMe() || !(by in (s.beats || {}))) continue; // работа того, кто здесь не отмечался (страница без устройств), не берётся
      if (!by.startsWith('dev:') && s.hold) continue; // вкладка отпустила работу до открытия сохранения («Отложить», смена сохранения, «Выход»)
      if (t - +s.beats[by] < SRV_T) continue;
      if (srvTaker(s, D, by.startsWith('dev:') ? by.slice(4) : '') === cfg.net.id) { D.ck.by = srvMe(); D.ck.at = t; s.done = false; srvUnpark(s, D.id); ch = true;
        if (SRV_P.has(s.id) || SRV_ST.has(s.id)) s.cmd = (s.cmd || []).concat([{c: 'revive', d: D.id}]); /* страница-сервер уже открыта — продолжит и этот диалог */ console.log('Сохранение «' + (s.name || s.id) + '»: ' + (by.startsWith('dev:') ? 'устройство работы пропало' : 'страница не на связи') + ' — работа диалога «' + (D.name || D.id) + '» продолжается здесь'); } }
    { const T = srvTurn(s), by = String((T && T.by) || ''); // ход Ассистента: вкладка, которая его вела, пропала (нет отметок SRV_T) — ход берёт помощник по тем же правилам (запрос 54)
      if (T && dead0(s, T)) { s.data.chat.turn = null; ch = true; } // ход не позже «Остановить» не перехватывается, а снимается (запрос 58, решение 9)
      else if (!fresh && T && by && by !== srvMe() && by in (s.beats || {}) && !(!by.startsWith('dev:') && s.hold) && t - +s.beats[by] >= SRV_T && await srvHow(s) && srvTaker(s, {id: ''}, by.startsWith('dev:') ? by.slice(4) : '') === cfg.net.id) {
        T.by = srvMe(); T.at = t; s.done = false; ch = true; if (SRV_P.has(s.id) || SRV_ST.has(s.id)) s.cmd = (s.cmd || []).concat([{c: 'turn'}]); console.log('Сохранение «' + (s.name || s.id) + '»: ход Ассистента продолжается здесь'); } }
    if (ch) { await srvKeep(s); srvShare(s); } // остальные устройства знают, где теперь работа
    if (srvWork(s) && !SRV_P.has(s.id) && !s.done && !fresh) srvStart(s).catch(e => console.log('Страница-сервер не открылась: ' + e.message)); } }
setInterval(() => { srvTick().catch(() => {}); }, Math.min(5000, SRV_T / 3)).unref();
// запросы страницы-сервера: только к своему порту по адресу 127.0.0.1, не через интернет-адрес; ключ запуска — в заголовке x-dmm-srv
// обёртка страницы движка: запускает движок (engineStart) и сторону фоновой работы (Bg), как процесс движка в Node; сеть шагов — через помощника (/srv/self/net), он проверяет адрес (запрос 55, решение 7)
const ENG_HOST = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>DMM — обработка</title></head><body><script>
(()=>{const F=window.fetch.bind(window),K=()=>{try{return (Persist.srv&&Persist.srv.k)||''}catch(e){return ''}};
  window.fetch=async(u,o)=>{const s=typeof u==='string'?u:(u&&u.url)||String(u);if(s.startsWith('/srv/')||s.startsWith(location.origin+'/srv/'))return F(u,o);o=o||{};
    let b=o.body;if(b!=null&&typeof b!=='string'){const a=new Uint8Array(await new Response(b).arrayBuffer());let t='';for(let i=0;i<a.length;i+=32768)t+=String.fromCharCode.apply(null,a.subarray(i,i+32768));b={b64:btoa(t)}}
    const h={};new Headers(o.headers||{}).forEach((v,k)=>{h[k]=v});
    const r=await F('/srv/self/net',{method:'POST',headers:{'content-type':'application/json','x-dmm-srv':K()},body:JSON.stringify({u:new URL(s,location.href).href,m:o.method||(b!=null?'POST':'GET'),h,b}),signal:o.signal});
    if(!r.ok){const j=await r.json().catch(()=>({}));throw new TypeError(j.error||('сеть: '+r.status))}
    const j=await r.json(),bt=Uint8Array.from(atob(j.b||''),c=>c.charCodeAt(0));const res=new Response([204,205,304].includes(j.st)?null:bt,{status:j.st,headers:j.h||{}});Object.defineProperty(res,'url',{value:j.u||s});return res}})();
</script><script src="engine.js"></script><script>
(async()=>{let ok=true;await engineStart({data:async()=>{const d=await Bg.data();ok=!!d;return d||{}}});if(typeof Timers!=='undefined'&&Timers.start)Timers.start();Bg.start(ok).catch(e=>Bg.fail(String((e&&e.message)||e)))})();
</script></body></html>`;
async function srvLocal(req, res, u) {
  const m = /^\/srv\/eng\/(host\.html|engine\.js|vendor\/[\w.-]+\.js)$/.exec(u.pathname);
  if (req.method === 'GET' && m) { const f = m[1]; let d; // страница движка (запрос 55, решение 4): обёртка, код обработки и библиотеки — из папки движка, скачанной из Helpers
    if (f === 'host.html') d = Buffer.from(ENG_HOST); else try { d = await fs.readFile(path.join(ENG_DIR, f)); } catch (e) { return send(res, 404, 'нет файла ' + f, 'text/plain; charset=utf-8'); }
    res.writeHead(200, {'content-type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'}); return res.end(d); }
  const tkh = String(req.headers['x-dmm-srv-t'] || ''), tent = tkh && u.pathname === '/srv/self/boot' ? [...SRV_P.entries()].find(([, x]) => x.tk && same(x.tk, tkh)) : null;
  if (tent) tent[1].tk = null; // билет — один раз
  const key = String(req.headers['x-dmm-srv'] || ''), ent = tent || [...SRV_P.entries()].find(([, x]) => key && same(x.key, key)), s = ent && SRV.get(ent[0]);
  if (!s || req.method !== 'POST') return send(res, 403, {error: 'нет доступа'});
  const b = await body(req), pth = u.pathname.replace(/^\/srv\/self/, '');
  const [c, j] = await srvSelf(ent, !!tent, s, pth, b); return send(res, c, j); }
// действия страницы-сервера или движка помощника (запрос 46, решение 3) со своей копией s: ent — её запуск, first — первый boot (по билету или при запуске движка)
async function srvSelf(ent, first, s, pth, b) { const R = (c, j) => [c, j], tent = first;
  try {
    if (pth === '/boot') { const led = ent[1].led || (ent[1].led = new Set()); srvMine(s).forEach(D => { if (tent || D.id === String(b.d || '')) led.add(D.id); }); // страница получила этот снимок — дальше она ведёт диалог
      return R(200, Object.assign({id: s.id, name: s.name, time: s.time, data: s.data, cfg: s.cfg || {}, dev: cfg.net.id}, tent ? {key: ent[1].key} : {})); }
    if (pth === '/put') { if (b.data && typeof b.data === 'object') { const mine = new Map(srvMine(s).map(D => [D.id, D])), led = ent[1].led || (ent[1].led = new Set()), me = srvMe();
        const inc = Array.isArray(b.data.dialogs) ? b.data.dialogs : []; led.forEach(id => { if (!mine.has(id)) led.delete(id); }); // работу диалога у неё забрали — она его больше не ведёт
        inc.forEach(D => { if (D && D.ck && D.ck.by === me) led.add(D.id); }); // диалоги, которые эта страница сама ведёт (присылала со своей отметкой)
        const done = new Set(); inc.forEach(D => { if (D && mine.has(D.id) && !D.ck && led.has(D.id)) { done.add(D.id); (s.fin = s.fin || {})[D.id] = {t: Date.now(), seq: +D.seq || 0, n: Array.isArray(D.msgs) ? D.msgs.length : 0}; led.delete(D.id); } }); // работа кончилась здесь — итог
        const own = D => mine.has(D.id) && (D.ck ? D.ck.by === me : done.has(D.id)); // свой диалог — со своей отметкой или законченный этой страницей; старый вид диалога, который она не вела, — нет
        const d = Object.assign({}, b.data); d.dialogs = inc.map(D => !D || own(D) || !srvDl(s).some(x => x.id === D.id) ? D : srvDl(s).find(x => x.id === D.id));
        srvDl(s).forEach(E => { if (!d.dialogs.some(x => x && x.id === E.id)) d.dialogs.push(E); }); /* диалоги, которых у страницы нет (новые, с других устройств), остаются */
        s.data = d; } s.time = String(b.time || s.time || ''); s.beats[srvMe()] = s.pb = Date.now(); await srvKeep(s); srvShare(s); return R(200, {ok: true}); }
    if (pth === '/net') { const nf = ent[1].net || (ent[1].net = mkNet(new Set(engAllow(s).map(x => String(x).toLowerCase())))); // сеть страницы движка — через помощника, с проверкой адреса (запрос 55, решение 7)
      const bd = b.b && typeof b.b === 'object' ? Buffer.from(String(b.b.b64 || ''), 'base64') : b.b != null ? String(b.b) : undefined;
      const r = await nf(String(b.u || ''), {method: String(b.m || 'GET'), headers: b.h && typeof b.h === 'object' ? b.h : {}, body: bd}); const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 60e6) return R(413, {error: 'ответ больше 60 МБ'}); const hh = {}; r.headers.forEach((v, k) => { hh[k] = v; });
      return R(200, {st: r.status, h: hh, u: r.url, b: buf.toString('base64')}); }
    if (pth === '/beat') { s.beats[srvMe()] = s.pb = Date.now(); srvTell(s, 'beat', {id: s.id, by: srvMe()}); return R(200, {ok: true}); }
    if (pth === '/cmd') { const mine = new Set(srvMine(s).map(D => D.id)), L = (s.cmd || []).filter(c => c.c === 'park' || !c.d || mine.has(c.d)); /* «отпустить» — и тот диалог, который у неё уже взяли */ s.cmd = (s.cmd || []).filter(c => !L.includes(c)); return R(200, {cmd: L}); }
    if (pth === '/wait') { s.wait = String(b.text || '').slice(0, 300); s.asks = b.asks && typeof b.asks === 'object' ? b.asks : {}; return R(200, {ok: true}); }
    if (pth === '/parked') { s.parked = true; return R(200, {ok: true}); }
    if (pth === '/done') { const rv = (s.cmd || []).some(c => c.c === 'revive'); s.cmd = (s.cmd || []).filter(c => c.c !== 'revive'); s.done = !rv; s.wait = ''; /* пока закрывалась, сюда перевели ещё работу — подхват откроет снова */ await srvKeep(s); setTimeout(() => srvClose(s.id), 500); return R(200, {ok: true}); }
    if (pth.startsWith('/act/')) { const a = '/' + pth.slice(5); if (a === '/hello') return R(200, {app: 'agents-helper', version: VERSION, paired: true});
      if (a.startsWith('/srv/') || a.startsWith('/net') || a.startsWith('/page/') || a.startsWith('/data/') || !H[a]) return R(404, {error: 'нет такого действия'});
      return R(200, await H[a](b, s.o || 'srv')); }
  } catch (e) { return R(500, {error: String((e && e.message) || e)}); }
  return R(404, {error: 'нет такого действия'}); }

// запросы страницы сайта (PORT) — только через интернет-адрес помощника; без Origin с x-dmm-relay — запрос страницы claude.ai через другого помощника (коннектор)
async function api(req, res, u, origin) {
  if (u.pathname.startsWith('/connector/') || u.pathname.startsWith('/.well-known/')) return mcpHttp(req, res, u);
  if (/^\/srv\/(self|eng|[0-9a-f]{16,64})\//.test(u.pathname) && !viaNet(req) && String(req.headers.host || '') === '127.0.0.1:' + PORT && !req.headers['x-forwarded-host']) return srvLocal(req, res, u); // только пути страницы движка: API /srv/copy и другие — страница на 127.0.0.1 (запрос 55) // страница-сервер (решение 23)
  const relay = !origin && req.headers['x-dmm-relay'] === '1';
  if (req.method === 'GET' && !relay && (viaNet(req) || viaLoc(req))) { const f = pgFile(u.pathname); if (f) return pgSend(res, f); } // загрузчик интерфейса DMM (запрос 45) — без входа: данные только после пароля сети
  if (relay) origin = MO;
  else {
    if (!origin && viaNet(req)) origin = netVia(req); // страница с этого помощника: браузер не шлёт Origin в GET к своему сайту
    if (!origin && viaLoc(req)) origin = 'http://' + req.headers.host;
    if (!origin || (!ANY && !ORIGINS.includes(origin) && origin !== NET.url && origin !== cfg.own && !LOCO.test(origin))) return send(res, 403, {error: 'сайт ' + (origin || '(нет)') + ' не разрешён: запустите помощника с --origin ' + (origin || 'адрес-сайта')});
    res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST'); res.writeHead(204); return res.end(); }
  }
  if (!viaNet(req) && !viaLoc(req)) return send(res, 403, {error: 'помощник принимает запросы только через свой интернет-адрес или с этого же устройства на 127.0.0.1' + (NET.url ? ' ' + NET.url : ': ' + NET.msg)});
  const tok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''), post = req.method === 'POST';
  const [c, j] = await apiDo(u.pathname, post && u.pathname !== '/hello' ? await body(req) : {}, origin, tok, post);
  send(res, c, j);
}
// ---------- коннектор claude.ai: помощник — MCP-сервер (Streamable HTTP, ответы JSON) по адресу <интернет-адрес>/connector/<ключ>.
// Страница в claude.ai в интернет не ходит: её запросы к помощникам идут инструментом call — к этому помощнику или через него к другому по его интернет-адресу.
// Ответ claude.ai ждёт недолго: долгий запрос — {wait}, продолжение — {job}; большой ответ — частями {part, i}; большой запрос — частями {up, i, data}, затем вызов с up вместо body
const MO = 'claude.ai', MCPV = ['2025-06-18', '2025-11-25', '2025-03-26', '2024-11-05'], PART = 256000, JOBS = new Map(), UPS = new Map(), DOWNS = new Map();
const rid = () => crypto.randomBytes(9).toString('hex');
const CALL = {name: 'call', title: 'Помощник DMM',
  description: 'Запрос страницы DMM к помощнику на устройстве пользователя: к этому (url — его адрес или пусто) или к другому по его интернет-адресу. path — действие помощника, body — параметры, token — подключение страницы (код из окна помощника — действие /pair). Ответ {status, json}; {wait} — ещё выполняется, продолжить {job}; {parts, id} — большой ответ, части {part, i}. Большой запрос — части {up, i, data}, затем вызов с up вместо body.',
  inputSchema: {type: 'object', properties: {url: {type: 'string'}, token: {type: 'string'}, path: {type: 'string'}, body: {type: 'object'}, job: {type: 'string'}, part: {type: 'string'}, up: {type: 'string'}, i: {type: 'integer'}, data: {type: 'string'}}}};
// запрос к другому помощнику — по его интернет-адресу; тот отвечает как странице claude.ai (MO)
async function relay(url, pth, b, tok) {
  if (!/^https:\/\/(?![\d.]+(:\d+)?$)[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/i.test(url) || /\.(local|localhost|lan|home|internal)(:\d+)?$/i.test(url)) throw new Error('нужен интернет-адрес помощника https://…');
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 900000);
  try {
    let r; try { r = await fetch(url + pth, {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + tok, 'x-dmm-relay': '1'}, body: JSON.stringify(b), signal: ac.signal, redirect: 'manual'}); }
    catch (e) { throw new Error('нет связи с ' + url + ': помощник не запущен или перезапущен — тогда впишите новый адрес из его окна'); }
    return [r.status, await r.json().catch(() => ({error: 'нет связи с ' + url + ' (ответ ' + r.status + '): помощник не запущен или перезапущен — тогда впишите новый адрес из его окна'}))];
  } finally { clearTimeout(t); }
}
async function mcpCall(a) {
  const now = Date.now(); for (const M of [JOBS, UPS, DOWNS]) for (const [k, v] of M) if (now - v.at > 900000) M.delete(k);
  if (a.data != null) { const id = String(a.up || ''); if (!id) throw new Error('нет up');
    const x = UPS.get(id) || {at: now, p: [], n: 0}; x.n += String(a.data).length; if (x.n > 30e6) { UPS.delete(id); throw new Error('слишком большой запрос'); }
    x.p[Math.max(0, +a.i || 0)] = String(a.data); x.at = now; UPS.set(id, x); return {ok: true}; }
  if (a.part) { const id = String(a.part), x = DOWNS.get(id); if (!x) throw new Error('ответ устарел: повторите запрос'); const i = Math.max(0, +a.i || 0);
    x.at = now; if ((i + 1) * PART >= x.s.length) DOWNS.delete(id); return x.s.slice(i * PART, (i + 1) * PART); }
  let job;
  if (a.job) { job = JOBS.get(String(a.job)); if (!job) throw new Error('запрос устарел: повторите'); }
  else {
    let b = a.body && typeof a.body === 'object' ? a.body : {};
    if (a.up) { const x = UPS.get(String(a.up)); UPS.delete(String(a.up)); if (!x) throw new Error('запрос устарел: повторите'); try { b = JSON.parse(x.p.join('')); } catch (e) { throw new Error('запрос пришёл не целиком: повторите'); } }
    const pth = String(a.path || ''), url = String(a.url || '').replace(/\/+$/, ''), tok = String(a.token || '');
    if (!/^\/[a-z0-9/_-]*$/i.test(pth)) throw new Error('нет такого действия: ' + pth);
    job = {id: rid(), at: now}; JOBS.set(job.id, job);
    job.p = (!url || url === NET.url || (cfg.own && url === cfg.own) ? apiDo(pth, b, MO, tok, true) : relay(url, pth, b, tok)).then(r => { job.r = r; }, e => { job.r = [500, {error: String(e && e.message || e)}]; });
  }
  let t; await Promise.race([job.p, new Promise(r => { t = setTimeout(r, 50000); })]); clearTimeout(t);
  if (!job.r) { job.at = Date.now(); return {wait: job.id}; }
  JOBS.delete(job.id);
  const out = {status: job.r[0], json: job.r[1]}, s = JSON.stringify(out);
  if (s.length <= PART) return out;
  const id = rid(); DOWNS.set(id, {at: Date.now(), s}); return {parts: Math.ceil(s.length / PART), id};
}
async function mcpDo(method, p) {
  if (method === 'initialize') return {protocolVersion: MCPV.includes(p.protocolVersion) ? p.protocolVersion : MCPV[0], capabilities: {tools: {}}, serverInfo: {name: 'DMM Helper', version: String(VERSION)}};
  if (method === 'ping') return {};
  if (method === 'tools/list') return {tools: [CALL]};
  if (method === 'tools/call') {
    if (p.name !== 'call') throw Object.assign(new Error('нет инструмента ' + p.name), {rpc: -32602});
    try { const r = await mcpCall(p.arguments || {}); return {content: [{type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r)}]}; }
    catch (e) { return {content: [{type: 'text', text: String(e && e.message || e)}], isError: true}; }
  }
  throw Object.assign(new Error('нет метода ' + method), {rpc: -32601});
}
// адрес коннектора — только с ключом и через интернет-адрес; авторизации OAuth нет (/.well-known/… — 404)
async function mcpHttp(req, res, u) {
  if (u.pathname !== '/connector/' + cfg.mcpKey || !viaNet(req)) return send(res, 404, {error: 'нет такого действия'});
  if (req.method !== 'POST') { res.writeHead(405, {allow: 'POST'}); return res.end(); }
  let m; try { m = await body(req); } catch (e) { return send(res, 400, {jsonrpc: '2.0', id: null, error: {code: -32700, message: String(e.message || e)}}); }
  const one = async x => { if (!x || typeof x !== 'object' || x.id == null) return null;
    try { return {jsonrpc: '2.0', id: x.id, result: await mcpDo(String(x.method || ''), x.params || {})}; }
    catch (e) { return {jsonrpc: '2.0', id: x.id, error: {code: e.rpc || -32603, message: String(e && e.message || e)}}; } };
  const out = Array.isArray(m) ? (await Promise.all(m.map(one))).filter(Boolean) : await one(m);
  if (!out || (Array.isArray(out) && !out.length)) { res.writeHead(202); return res.end(); }
  send(res, 200, out);
}
let INFL = 0; // запросы в работе: пока они есть, обновление ждёт
const serve = w => http.createServer(async (req, res) => {
  if (!w && req.url !== '/hello' && req.url !== '/load') { INFL++; res.on('close', () => INFL--); }
  const u = new URL(req.url, 'http://x'), origin = req.headers.origin || '';
  try { await (w ? win : api)(req, res, u, origin); } catch (e) { send(res, 500, {error: String(e && e.message || e)}); }
});
serve(true).listen(WPORT, '127.0.0.1');
serve(false).listen(PORT, '127.0.0.1', () => {
  console.log('Помощник DMM работает.\nСайты: ' + SITES + '\nРабочая папка: ' + DIR + '\nОкно помощника: ' + SELF[0] + '/');
  newCode();
  limNow().then(L => { if (L.length) console.log('Ограничения на этом устройстве:\n - ' + L.join('\n - ') + '\n'); });
  tunnel(); setInterval(tunnel, 10000).unref();
  if (DMMAPP && APKV >= HWV) setTimeout(() => { hwSync().catch(() => {}); }, 2000).unref(); // переключатели «Разрешений» — службе DMM Helper (решение 6)
  if (!NOUPD && process.env.DMM_WORKER === '1') { if (process.env.DMM_UPDATE_DELAY) setTimeout(updCheck, +process.env.DMM_UPDATE_DELAY).unref(); /* только тест; обновление — только по кнопке «Проверить обновление» (запрос 54) */ setTimeout(brAuto, +process.env.DMM_BR_DELAY || 30000).unref(); }
  else if (process.env.DMM_BR_AUTO === '1') setTimeout(brAuto, +process.env.DMM_BR_DELAY || 30000).unref(); // тест: сам ставит и без рабочего процесса
});
// проверка обновления: файл помощника из корня репозитория Helpers; версия новее — сохраняется (только владельцу), проверяется синтаксис;
// нет работы (запросов, заданий, сессий браузера и приложений, запросов разрешения) — выход с кодом 75, обёртка запускает новую
let updNew = 0, UPD_W = 0;
// новая сборка DMM Helper и её изменения (запрос 45, решение 4): apk.json и apk-changes.json рядом с файлом помощника в Helpers; ставит сборку само приложение
async function apkCheck() { if (!DMMAPP) return; try { const base = UPD_URL.replace(/[^/]*$/, ''), g = async f => { const r = await fetch(base + f, {signal: AbortSignal.timeout(30000)}); if (!r.ok) throw new Error(f + ': ' + r.status); return r.json(); };
  const a = await g('apk.json'); if (!(+a.vc > APKV)) { APKN = null; return; } if (APKN && APKN.vc === +a.vc) return; /* та же новая сборка — её изменения уже есть: раз в минуту один запрос */ let L = []; try { const c = await g('apk-changes.json'); L = (Array.isArray(c) ? c : []).filter(x => x && +x.v > APKV && Array.isArray(x.items)).map(x => ({v: +x.h || +x.v, date: String(x.date || ''), items: x.items.map(String)})); /* h — версия DMM Helper, с которой вышла сборка (запрос 55, решение 5) */ } catch (e) {}
  APKN = {vc: +a.vc, items: L}; } catch (e) { if (process.env.DMM_UPDATE_DEBUG) console.log('сборка DMM Helper: ' + (e && e.message || e)); } }
let UPD_ST = '', UPD_T = null, UPD_ET = '', UPD_EM = '', UPD_P = null, UPD_X = false, UPD_NEXT = 0, UPD_BO = 0;
// что с обновлением — для окна помощника («Проверить обновление», запрос 53); UPD_T — одна ждущая повторная проверка; UPD_ET — метка (ETag) последнего
// отвергнутого или не нового файла и UPD_EM — что о нём сказать (304 — файл тот же); UPD_P — идущая проверка (вторая ждёт её); UPD_X — уже выхожу;
// UPD_NEXT, UPD_BO — пауза после отказа Helpers (429/403): 2, 4, 8… минут, не больше часа, или сколько сказал Retry-After
const updBusy = () => !!(INFL || JOBS.size || AIJ.size || [...JB.values()].some(j => j.state === 'run') || BR.size || AP.size || pending.size || (SRV_P.size && Date.now() - (UPD_W || (UPD_W = Date.now())) < 3600000)); // страница-сервер — до часа (решение 23)
const updWhy = () => [INFL && 'запрос к помощнику', (JOBS.size || AIJ.size || [...JB.values()].some(j => j.state === 'run')) && 'задание', BR.size && 'сессия браузера', AP.size && 'сессия приложения', pending.size && 'вопрос в окне помощника', SRV_P.size && Date.now() - UPD_W < 3600000 && 'работа сохранения (жду не дольше часа)'].filter(Boolean);
const updCheck = force => UPD_P || (UPD_P = updRun(force).finally(() => { UPD_P = null; })); // force — кнопка: и во время паузы после отказа
async function updRun(force) {
  if (UPD_X) return; clearTimeout(UPD_T);
  try {
    if (!updNew) {
      if (!force && Date.now() < UPD_NEXT) return;
      const r = await fetch(UPD_URL, {redirect: 'follow', signal: AbortSignal.timeout(60000), headers: UPD_ET ? {'if-none-match': UPD_ET} : {}}); // файл не менялся — ответ 304 без файла: проверка раз в минуту почти не тратит трафик
      if (r.status === 304) { UPD_BO = 0; UPD_ST = UPD_EM; return; }
      if (r.status === 429 || r.status === 403) { const ra = +r.headers.get('retry-after'); UPD_BO = Math.min(60, (UPD_BO || 1) * 2); UPD_NEXT = Date.now() + (ra > 0 ? Math.min(ra, 3600) * 1000 : UPD_BO * 60000);
        UPD_ST = 'Helpers ответил ' + r.status + ' (слишком много запросов): следующая проверка через ' + Math.ceil((UPD_NEXT - Date.now()) / 60000) + ' мин.'; return; }
      if (!r.ok) { UPD_ST = 'Не удалось проверить обновление: Helpers ответил ' + r.status + '.'; return; } UPD_BO = 0; const t = await r.text(), v = verOf(t), et = r.headers.get('etag') || '';
      if (!t.startsWith('#!/usr/bin/env node')) { UPD_ET = et; UPD_ST = UPD_EM = 'Ответ Helpers не похож на файл помощника — не обновляюсь.'; return; }
      if (v <= VERSION) { UPD_ET = et; UPD_ST = UPD_EM = 'Новой версии нет: у вас последняя (' + VERSION + ').'; return; }
      const tmp = UPD_F.replace(/\.mjs$/, '.part.mjs'); /* .mjs — node --check читает его как модуль */ await fs.writeFile(tmp, t, {mode: 0o600});
      const okSyn = await new Promise(res => execFile(process.execPath, ['--check', tmp], e => { if (e && process.env.DMM_UPDATE_DEBUG) console.log(String(e.message).slice(0, 600)); res(!e); }));
      if (!okSyn) { await fs.rm(tmp, {force: true}); console.log('Помощник DMM: скачанная версия ' + v + ' не прошла проверку — не обновляюсь'); UPD_ET = et; UPD_ST = UPD_EM = 'Скачанная версия ' + v + ' не прошла проверку — не обновляюсь.'; return; } // метка — тот же файл больше не качается
      await fs.rename(tmp, UPD_F); updNew = v; console.log('Помощник DMM: скачана версия ' + v + ', перезапущусь, когда не будет работы');
    }
    if (updBusy()) { UPD_ST = 'Скачана версия ' + updNew + ': перезапущусь, когда закончится: ' + updWhy().join(', ') + '.'; UPD_T = setTimeout(updCheck, 60000); UPD_T.unref(); return; }
    console.log('Помощник DMM: обновляюсь до версии ' + updNew); UPD_ST = 'Обновляюсь до версии ' + updNew + ': окно откроется заново через несколько секунд.'; UPD_X = true;
    setTimeout(() => { if (updBusy()) { UPD_X = false; UPD_ST = 'Скачана версия ' + updNew + ': перезапущусь, когда закончится: ' + updWhy().join(', ') + '.'; UPD_T = setTimeout(updCheck, 60000); UPD_T.unref(); return; } process.exit(UPD_CODE); }, 1500); // окно успевает получить ответ; за это время пришла работа — выход отложен
  } catch (e) { UPD_ST = 'Не удалось проверить обновление: ' + ((e && e.message) || e) + '.'; if (process.env.DMM_UPDATE_DEBUG) console.log('обновление: ' + (e && e.message || e)); }
}

// ---------- процесс движка (запрос 46, решение 3): раздел движка — в vm с адаптерами места запуска (DMM_IO: envHost), без require и process.
// Действия у своего помощника — каналом между процессами (адрес /srv/self/…, как у страницы-сервера). Сеть — только http(s), адрес проверяется при соединении
// (после DNS): без этого устройства, частных и link-local адресов, кроме адресов, заданных пользователем (его нейросети и MCP-серверы)
// сеть кода обработки (движок в Node и страница движка в браузере помощника): адреса этого устройства и его сети — только из разрешённых (запрос 47; запрос 55, решение 7)
function mkNet(allow) {
  const deny = h => Object.assign(new TypeError('адрес ' + h + ' — на этом устройстве или в его сети: движку нельзя'), {deny: true});
  const lookup = (host, o, cb) => dnsCb.lookup(host, Object.assign({}, o, {all: true}), (e, L) => { if (e) return cb(e);
    const A = allow.has(String(host).toLowerCase()) ? L : L.filter(a => !privIp(a.address) && !ownIp(a.address)); if (!A.length) return cb(deny(host));
    if (o && o.all) cb(null, A); else cb(null, A[0].address, A[0].family); });
  const unzip = (r, enc) => enc === 'gzip' || enc === 'x-gzip' ? r.pipe(zlib.createGunzip()) : enc === 'deflate' ? r.pipe(zlib.createInflate()) : enc === 'br' ? r.pipe(zlib.createBrotliDecompress()) : r;
  async function netFetch(u, o, hop) { o = o || {}; hop = hop || 0; const x = new URL(String(u && u.url ? u.url : u)); if (!/^https?:$/.test(x.protocol)) throw new TypeError('движку можно только адреса http(s)');
    const h = x.hostname.replace(/^\[|\]$/g, '').toLowerCase(); if (net.isIP(h) && (privIp(h) || ownIp(h)) && !allow.has(h)) throw deny(h);
    const method = String(o.method || (o.body != null ? 'POST' : 'GET')).toUpperCase(), rq = o.body != null ? new Request(x.href, {method, headers: o.headers, body: o.body, duplex: 'half'}) : null;
    const hd = {}; new Headers(rq ? rq.headers : (o.headers || {})).forEach((v, k) => { hd[k] = v; }); if (!hd['accept-encoding']) hd['accept-encoding'] = 'gzip, deflate, br';
    const data = rq ? Buffer.from(await rq.arrayBuffer()) : null; if (data) hd['content-length'] = String(data.length);
    return await new Promise((y, j) => { const q = (x.protocol === 'https:' ? https : http).request(x, {method, headers: hd, lookup}, r => {
        const st = r.statusCode;
        if ([301, 302, 303, 307, 308].includes(st) && r.headers.location && (o.redirect || 'follow') === 'follow') { r.resume(); if (hop > 9) return j(new TypeError('слишком много перенаправлений'));
          const nu = new URL(r.headers.location, x); let to = st === 303 || ((st === 301 || st === 302) && method === 'POST') ? Object.assign({}, o, {method: 'GET', body: undefined}) : o;
          if (nu.origin !== x.origin) { const h2 = new Headers(o.headers || {}); ['authorization', 'proxy-authorization', 'cookie'].forEach(k => h2.delete(k)); to = Object.assign({}, to, {headers: h2}); } // как у fetch: ключи — только своему сайту
          return netFetch(nu.href, to, hop + 1).then(y, j); }
        const enc = String(r.headers['content-encoding'] || '').toLowerCase(), H2 = new Headers();
        for (const [k, v] of Object.entries(r.headers)) if (!(enc && (k === 'content-encoding' || k === 'content-length'))) (Array.isArray(v) ? v : [v]).forEach(z => H2.append(k, String(z)));
        const none = [204, 205, 304].includes(st) || method === 'HEAD', res = new Response(none ? null : Readable.toWeb(unzip(r, enc)), {status: st, statusText: r.statusMessage, headers: H2});
        Object.defineProperty(res, 'url', {value: x.href}); y(res); });
      q.on('error', e => j(e && (e.name === 'AbortError' || e.deny) ? e : new TypeError('сеть: ' + ((e && e.message) || e))));
      const sg = o.signal; if (sg) { const ab = () => { const e = new Error('The operation was aborted'); e.name = 'AbortError'; q.destroy(e); }; if (sg.aborted) ab(); else sg.addEventListener('abort', ab, {once: true}); }
      q.end(data || undefined); }); }
  return netFetch; }
async function engineChild() {
  process.on('disconnect', () => process.exit(0));
  const init = await new Promise(r => process.once('message', r));
  const allow = new Set((Array.isArray(init.allow) ? init.allow : []).map(x => String(x).toLowerCase()));
  let n = 0; const W = new Map();
  process.on('message', m => { const w = m && W.get(m.r); if (!w) return; W.delete(m.r); if (m.err) w.j(new Error(m.err)); else w.y(m.b); });
  const call = (p, b) => new Promise((y, j) => { const r = ++n; W.set(r, {y, j}); process.send({r, p, b}); });
  const netFetch = mkNet(allow);
  const json = (c, o) => new Response(JSON.stringify(o), {status: c, headers: {'content-type': 'application/json'}});
  const F = async (u, o) => { if (typeof u === 'string' && u.startsWith('/srv/self/')) { let b = {}; try { b = o && o.body ? JSON.parse(o.body) : {}; } catch (e) {}
      return call(u.slice('/srv/self'.length), b).then(v => json(200, v), e => json(500, {error: e.message})); }
    return netFetch(u, o); };
  const File0 = typeof File === 'function' ? File : class File extends Blob { constructor(b, nm, o) { super(b, o); this.name = String(nm); this.lastModified = (o && o.lastModified) || Date.now(); } };
  const out = (...a) => { try { process.stderr.write(a.map(String).join(' ').slice(0, 2000) + '\n'); } catch (e) {} };
  const io = {hash: '#srv=' + String(init.boot && init.boot.id) + '&t=' + '0'.repeat(16), syncPost: () => ({status: 200, text: JSON.stringify(init.boot || {})}),
    arch: async () => process.arch === 'arm64' ? 'arm64' : 'amd64'};
  const ctx = {console: {log: () => {}, info: () => {}, debug: () => {}, warn: out, error: out}, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, structuredClone,
    URL, URLSearchParams, Blob, File: File0, TextEncoder, TextDecoder, crypto: crypto.webcrypto, atob, btoa, AbortController, AbortSignal, Event, EventTarget, DOMException,
    Response, Headers, Request, FormData, ReadableStream: globalThis.ReadableStream, performance, fetch: F, DMM_IO: io};
  vm.createContext(ctx);
  const E = vm.runInContext(String(init.code) + '\n;({engineStart, Bg});', ctx, {filename: 'engine.js'});
  process.send({up: 1}); // код движка выполнился — дальше падение уже на работе сохранения
  let ok = false; await E.engineStart({data: async () => { const d = await E.Bg.data(); ok = !!d; return d || {}; }});
  E.Bg.start(ok).catch(e => E.Bg.fail(String((e && e.message) || e)));
  await new Promise(() => {}); // процесс живёт, пока помощник держит канал (disconnect — выход)
}
