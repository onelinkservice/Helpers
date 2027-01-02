#!/usr/bin/env python3
# Сеть устройств DMM через Reticulum (запрос 3, решение 2): модуль помощника. Пакет rns без изменений, только его API.
# С помощником — строки JSON (stdin — команды, stdout — события). Между помощниками — связи Reticulum (Link) с потоком (Buffer):
# в потоке кадры «4 байта длины + JSON»: {t:'q',id,p,b} — запрос (тот же путь /net/*, что был по HTTP), {t:'a',id,c,b} — ответ.
# Каналы — интерфейсы Reticulum из настроек (раздел «Каналы связи»), у всех — код доступа (IFAC) из пароля сети.
# Временный экземпляр «подключение» (--pair) — отдельный процесс без кода доступа, share_instance = No: только для входа по карточке.
# Текст лицензии Reticulum (пакет rns, https://reticulum.network; в колесе с PyPI файла лицензии нет — копия здесь, окно помощника показывает её):
#| Reticulum License
#|
#| Copyright (c) 2016-2026 Mark Qvist
#|
#| Permission is hereby granted, free of charge, to any person obtaining a copy
#| of this software and associated documentation files (the "Software"), to deal
#| in the Software without restriction, including without limitation the rights
#| to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
#| copies of the Software, and to permit persons to whom the Software is
#| furnished to do so, subject to the following conditions:
#|
#| - The Software shall not be used in any kind of system which includes amongst
#|   its functions the ability to purposefully do harm to human beings.
#|
#| - The Software shall not be used, directly or indirectly, in the creation of
#|   an artificial intelligence, machine learning or language model training
#|   dataset, including but not limited to any use that contributes to the
#|   training or development of such a model or algorithm.
#|
#| - The above copyright notice and this permission notice shall be included in
#|   all copies or substantial portions of the Software.
#|
#| THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
#| IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
#| FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
#| AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
#| LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
#| OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
#| SOFTWARE.
import sys, os, json, time, threading, struct, argparse, hashlib, secrets

ap = argparse.ArgumentParser()
ap.add_argument('--dir', required=True)            # папка настроек и ключа этого экземпляра
ap.add_argument('--cfg', required=True)            # JSON: каналы и код доступа (пишет помощник)
ap.add_argument('--pair', action='store_true')     # экземпляр «подключение»
A = ap.parse_args()

for k in ('ANDROID_ROOT', 'ANDROID_ARGUMENT'):     # rns считает платформу по ним: на Android — обычные интерфейсы (решение 2в)
    os.environ.pop(k, None)
# порт USB-модуля телефона (запрос 61, решение 2е): адрес dmmusb://<номер канала> открывается через мост DMM Helper; порт и ключ моста — из cfg.json,
# в настройках и журнале Reticulum их нет. Любой другой адрес — прежним классом pyserial. Ошибка открытия любого порта — событие помощнику (состояние канала).
PORTST = {}
def _serial_patch(bridges):
    try:
        import serial, serial.urlhandler.protocol_socket as ps
    except Exception: return
    Orig = serial.Serial
    class Bridge(ps.Serial):
        def open(self):
            super().open()
            self._socket.sendall((self._dmm_key + '\n').encode())
    def tell(port, err):
        if PORTST.get(port) != err: PORTST[port] = err; say({'op': 'port', 'port': port, 'err': err})
    def factory(*a, **k):
        port = k.get('port', a[0] if a else None)
        try:
            if isinstance(port, str) and port.startswith('dmmusb://'):
                b = bridges.get(port[9:].strip('/'))
                if not b: raise serial.SerialException('мост USB канала не найден')
                kw = {x: v for x, v in k.items() if x in ('baudrate', 'bytesize', 'parity', 'stopbits', 'timeout', 'xonxoff', 'rtscts', 'write_timeout', 'dsrdtr', 'inter_byte_timeout')}
                s = Bridge(None, **kw); s._dmm_key = str(b['key']); s.port = 'socket://127.0.0.1:' + str(int(b['port']))
                try: s.open()
                except Exception: raise serial.SerialException('модуль не подключён')   # без адреса моста: в тексте ошибки pyserial — адрес
            else: s = Orig(*a, **k)
        except Exception as e:
            m = str(e); tell(port, 'нет доступа к порту' if 'ermission' in m or 'Errno 13' in m else 'модуль не подключён' if isinstance(port, str) and port.startswith('dmmusb://') or 'No such file' in m or 'Errno 2' in m or 'could not open' in m else m[:200]); raise
        tell(port, ''); return s
    serial.Serial = factory
import RNS
RNS.logcall = lambda t: (sys.stderr.write(str(t) + '\n'), sys.stderr.flush()); RNS.logdest = RNS.LOG_CALLBACK  # журнал Reticulum — в stderr: stdout только для строк JSON

OUT = threading.Lock()
def say(o):
    with OUT:
        sys.stdout.write(json.dumps(o, ensure_ascii=False) + '\n'); sys.stdout.flush()

C = json.load(open(A.cfg, encoding='utf-8'))
_serial_patch(C.get('usb') or {})
os.makedirs(A.dir, exist_ok=True)

def q(v):   # значение настроек Reticulum (ConfigObj): запятая, #, кавычки, пробелы по краям — в тройных кавычках (команда драйвера, запрос 61)
    if any(c in v for c in ',#"\'\n') or v != v.strip():
        if "'''" in v or '\n' in v: raise ValueError('значение настройки канала нельзя записать')
        return "'''" + v + "'''"
    return v

def conf_text():
    L = ['[reticulum]', '  enable_transport = No', '  share_instance = No', '  instance_name = ' + ('dmm-pair' if A.pair else 'dmm-net'),
         '  panic_on_interface_error = No', '', '[logging]', '  loglevel = 2', '',
         # «марки» rns 1.6 (подбор доказательства работы для запросов пути и связи) — на всех ядрах, в фоновых процессах: на телефоне тратят заряд, подключение затягивали за минуту;
         # каналы сети защищены кодом доступа, подключение — сверкой и кодом карточки, поэтому стоимость 0 и один процесс (моё решение)
         '[stamps]', '  destination_cost = 0', '  destination_value = 0', '  lr_cost = 0', '  pr_cost = 0', '  pr_value = 0', '  max_workers = 1', '  worker_niceness = 19', '', '[interfaces]']
    ifac = '' if A.pair else str(C.get('ifac') or '')
    for i, x in enumerate(C.get('ifaces') or []):
        if not x.get('on', True): continue
        L.append('  [[' + str(x.get('name') or ('канал ' + str(i))).replace(']', ')') + ']]')
        L.append('    type = ' + x['type']); L.append('    enabled = yes')
        for k, v in (x.get('opt') or {}).items(): L.append('    ' + k + ' = ' + q(str(v)))
        if ifac: L.append('    passphrase = ' + ifac); L.append('    ifac_size = 128')   # одна длина кода доступа на всех каналах: у разных видов интерфейсов своя по умолчанию (Pipe, Serial — 8 байт, TCP — 16), мост между ними иначе не сходится
    return '\n'.join(L) + '\n'

open(os.path.join(A.dir, 'config'), 'w', encoding='utf-8').write(conf_text())
R = RNS.Reticulum(configdir=A.dir)
idf = os.path.join(A.dir, 'identity')
ID = RNS.Identity.from_file(idf) if os.path.isfile(idf) else None
if not ID: ID = RNS.Identity(); ID.to_file(idf)
APP = 'dmm'
ME = RNS.Destination(ID, RNS.Destination.IN, RNS.Destination.SINGLE, APP, 'pair' if A.pair else 'helper')
ME.set_proof_strategy(RNS.Destination.PROVE_ALL)

# ---------- поток кадров на связи ----------
BIG = 16000   # кадр больше — ресурсом Reticulum (RNS.Resource: окна, сжатие), меньше — потоком канала; большие данные — ресурсами (решение 2а)
class Pipe:
    def __init__(s, link, out):
        s.link, s.out, s.buf, s.w, s.ok, s.run = link, out, b'', threading.Event(), False, ''
        s.lk = threading.Lock()   # запись в поток канала — из многих потоков запросов: по одному кадру
        ch = link.get_channel()
        s.rw = RNS.Buffer.create_bidirectional_buffer(0, 0, ch, s.ready)
        link.set_resource_strategy(RNS.Link.ACCEPT_ALL)
        link.set_resource_concluded_callback(s.res)
        s.ok = True
    def res(s, r):
        if r.status != RNS.Resource.COMPLETE: return
        try: got(s, json.loads(r.data.read().decode('utf-8')))
        except Exception as e: say({'op': 'log', 'text': 'ресурс не разобран: ' + str(e)})
    def ready(s, n):
        try:
            s.buf += s.rw.read(n)
        except Exception: return
        while len(s.buf) >= 4:
            m = struct.unpack('>I', s.buf[:4])[0]
            if len(s.buf) < 4 + m: break
            f, s.buf = s.buf[4:4 + m], s.buf[4 + m:]
            try: got(s, json.loads(f.decode('utf-8')))
            except Exception as e: say({'op': 'log', 'text': 'кадр не разобран: ' + str(e)})
    def send(s, o):
        d = json.dumps(o, ensure_ascii=False).encode('utf-8')
        if len(d) > BIG: RNS.Resource(d, s.link); return
        with s.lk: s.rw.write(struct.pack('>I', len(d)) + d); s.rw.flush()

RUN = secrets.token_hex(4)   # этот запуск модуля: по нему второе устройство видит, что мы перезапустились (запрос 73)
LINKS = {}      # адрес второго конца (hex) → Pipe исходящей связи
IN = {}         # link_id (hex) → Pipe входящей связи
WAIT = {}       # id запроса → [Event, ответ, связь]
PAIR = {}       # link_id → состояние сверки (временный экземпляр)

def got(p, f):
    t = f.get('t')
    if t == 'q':   # запрос с другого устройства → помощнику
        lid = p.link.link_id.hex(); ri = p.link.get_remote_identity(); h = RNS.Destination.hash(ri, APP, 'helper').hex() if ri else ''
        say({'op': 'in', 'lid': lid, 'id': f.get('id'), 'p': f.get('p'), 'b': f.get('b'), 'from': h})
        o = LINKS.get(h); r = f.get('r')
        if o and r and o.run and o.run != r and p.link.activated_at > o.link.activated_at: o.link.teardown()   # второе устройство перезапустилось после нашей связи с ним: она мертва, Reticulum заметил бы это позже
    elif t == 'a':
        p.run = str(f.get('r') or '')
        w = WAIT.get(f.get('id'))
        if w: w[1] = f; w[0].set()
    elif t in ('c', 'n', 'r'):
        pair_got(p, f)
    elif t == 'x' and A.pair:   # подключение: сообщения окна (совпадает, код, ключи сети) — помощнику как есть
        say({'op': 'px', 'lid': p.link.link_id.hex(), 'd': f.get('d')})

def inbound(link):
    lid = link.link_id.hex()
    def done(l): IN.pop(lid, None); PAIR.pop(lid, None); say({'op': 'closed', 'lid': lid})
    link.set_link_closed_callback(done)
    def ident(l, ri): pass
    link.set_remote_identified_callback(ident)
    IN[lid] = Pipe(link, False)
ME.set_link_established_callback(inbound)

def lost(h, l):   # исходящая связь закрылась: ответ по ней прийти не может — ждущие запросы узнают сразу (запрос 73)
    p = LINKS.get(h)
    if p and p.link is l: LINKS.pop(h, None)   # новую связь к этому устройству не трогать
    say({'op': 'closed', 'lid': l.link_id.hex()})
    for w in list(WAIT.values()):
        if w[2] is l: w[0].set()

def link_to(h, ms):
    p = LINKS.get(h)
    if p and p.link.status == RNS.Link.ACTIVE: return p
    dh = bytes.fromhex(h)
    t0 = time.time()
    if not RNS.Transport.has_path(dh):
        RNS.Transport.request_path(dh)
        while not RNS.Transport.has_path(dh):
            if time.time() - t0 > ms: raise Exception('устройство не найдено ни одним каналом')
            time.sleep(0.1)
    ri = RNS.Identity.recall(dh)
    if not ri: raise Exception('ключ устройства неизвестен')
    d = RNS.Destination(ri, RNS.Destination.OUT, RNS.Destination.SINGLE, APP, 'pair' if A.pair else 'helper')
    ev = threading.Event(); L = RNS.Link(d, established_callback=lambda l: ev.set(), closed_callback=lambda l: (lost(h, l), ev.set()))
    if not ev.wait(max(1, ms - (time.time() - t0))) or L.status != RNS.Link.ACTIVE: raise Exception('связь не установилась')
    L.identify(ID)  # второй конец проверяет наш ключ (решение 2е)
    p = Pipe(L, True); LINKS[h] = p
    return p

def request(o):
    i = o.get('id'); ms = max(2, float(o.get('ms') or 30))
    try:
        p = link_to(str(o['to']), ms)
        ev = threading.Event(); WAIT[i] = [ev, None, p.link]
        p.send({'t': 'q', 'id': i, 'p': o.get('p'), 'b': o.get('b'), 'r': RUN})
        if p.link.status == RNS.Link.CLOSED: ev.set()   # закрылась раньше, чем запрос начал ждать
        if not ev.wait(ms): raise Exception('нет ответа за ' + str(int(ms)) + ' с')
        a = WAIT[i][1]
        if not a: raise Exception('связь прервалась')
        say({'op': 'res', 'id': i, 'c': a.get('c', 200), 'b': a.get('b')})
    except Exception as e:
        say({'op': 'res', 'id': i, 'err': str(e)})
    finally:
        WAIT.pop(i, None)

# ---------- сверка при подключении (временный экземпляр, решение 2е) ----------
# числа сверки: обязательство нового помощника (хеш его случайного числа) раньше числа устройства сети; ключи — проверенные Reticulum для этой связи
def sas(ka, kb, na, nb):
    return '%06d' % (int.from_bytes(hashlib.sha256(b'dmm-pair|' + ka + kb + na + nb).digest()[:8], 'big') % 1000000)

def pair_got(p, f):
    lid = p.link.link_id.hex(); S = PAIR.setdefault(lid, {})
    t = f.get('t')
    if not p.out:   # мы — новый помощник (к нам подключились)
        ri = p.link.get_remote_identity()
        if not ri: return
        if t == 'n' and 'na' in S and 'nb' not in S:   # число устройства сети пришло после нашего обязательства — один раз на связь (повторное n раскрыло бы число и дало новое число сверки)
            S['nb'] = bytes.fromhex(f['n']); p.send({'t': 'r', 'n': S['na'].hex()})
            say({'op': 'sas', 'lid': lid, 'code': sas(ri.get_public_key(), ID.get_public_key(), S['nb'], S['na'])})
    else:
        if t == 'c' and 'c' not in S:   # обязательство — одно на связь
            S['c'] = f['c']; S['nb'] = secrets.token_bytes(16); p.send({'t': 'n', 'n': S['nb'].hex()})
        elif t == 'r' and 'c' in S and 'na' not in S:
            na = bytes.fromhex(f['n']); S['na'] = na
            if hashlib.sha256(na).hexdigest() != S.get('c'): say({'op': 'sas', 'lid': lid, 'err': 'обязательство не сходится — подключение прервано'}); p.link.teardown(); return
            say({'op': 'sas', 'lid': lid, 'out': True, 'to': p.link.destination.hash.hex(), 'code': sas(ID.get_public_key(), p.link.destination.identity.get_public_key(), S['nb'], na)})

def pair_start(lid):  # новый помощник: связь установлена и второй конец назвал себя — обязательство
    p = IN.get(lid)
    if not p or not p.link.get_remote_identity(): return False
    S = PAIR.setdefault(lid, {}); S['na'] = secrets.token_bytes(16)
    p.send({'t': 'c', 'c': hashlib.sha256(S['na']).hexdigest()}); return True

def pair_watch():
    while True:
        for lid, p in list(IN.items()):
            if lid not in PAIR and p.link.get_remote_identity(): pair_start(lid)
        time.sleep(0.2)
if A.pair: threading.Thread(target=pair_watch, daemon=True).start()

def announce_loop():
    while True:
        try: ME.announce(app_data=((b'A' if C.get('role') == 'add' else b'J') + str(C.get('name') or '')[:60].encode('utf-8') if A.pair else None))   # подключение: J — новое устройство («Подключиться к сети»), A — устройство сети
        except Exception: pass
        time.sleep(5 if A.pair else 300)
threading.Thread(target=announce_loop, daemon=True).start()

class Seen:   # временный экземпляр: какие устройства «подключение» видны рядом (название — из объявления, не заверено)
    aspect_filter = APP + '.pair'
    def received_announce(self, destination_hash, announced_identity, app_data):
        if destination_hash == ME.hash: return
        d = app_data or b''; role = 'add' if d[:1] == b'A' else 'join' if d[:1] == b'J' else ''
        say({'op': 'near', 'hash': destination_hash.hex(), 'role': role, 'name': (d[1:] if role else d).decode('utf-8', 'replace')[:60]})
if A.pair: RNS.Transport.register_announce_handler(Seen())

say({'op': 'up', 'hash': ME.hash.hex(), 'ifaces': [str(i) for i in RNS.Transport.interfaces]})

for line in sys.stdin:
    try: o = json.loads(line)
    except Exception: continue
    op = o.get('op')
    if op == 'req': threading.Thread(target=request, args=(o,), daemon=True).start()
    elif op == 'ans':
        p = IN.get(str(o.get('lid')))
        if p:
            try: p.send({'t': 'a', 'id': o.get('id'), 'c': o.get('c', 200), 'b': o.get('b'), 'r': RUN})
            except Exception as e: say({'op': 'log', 'text': 'ответ не ушёл: ' + str(e)})
    elif op == 'pair' and A.pair:   # устройство сети: подключиться к новому помощнику для сверки
        def go(h=str(o.get('to'))):
            try: link_to(h, 30)
            except Exception as e: say({'op': 'sas', 'to': h, 'err': str(e)})
        threading.Thread(target=go, daemon=True).start()
    elif op == 'px' and A.pair:   # подключение: сообщение окна на связь lid
        lid = str(o.get('lid')); p = IN.get(lid) or next((x for x in LINKS.values() if x.link.link_id.hex() == lid), None)
        if p:
            try: p.send({'t': 'x', 'd': o.get('d')})
            except Exception as e: say({'op': 'log', 'text': 'сообщение подключения не ушло: ' + str(e)})
    elif op == 'announce': ME.announce()
    elif op == 'stop': break
os._exit(0)
