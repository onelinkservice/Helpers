#!/usr/bin/env python3
# Исполнитель своего драйвера канала связи (запрос 61, решение 3; формат — docs/driver-format.md).
# Вызовы:
#   drv.py --info <файл.py>      — описание драйвера без выполнения его кода (разбор ast): {"ok": true, "info": {...}} или {"err": "..."}
#   drv.py --check <файл.py> '<JSON полей>' — то же и значения полей формы по описанию: {"ok": true, "info": {...}, "settings": {...}}
#   drv.py --list [--libusb <файл>] — последовательные порты и устройства USB этого компьютера (для формы канала)
#   drv.py --chan <файл канала>  — надзиратель: канал Reticulum (PipeInterface, кадры HDLC по stdin/stdout); вне песочницы
#   drv.py --work <файл драйвера> — рабочий процесс (запускает надзиратель, в песочнице): связь с надзирателем — только stdin/stdout
# Надзиратель всё время читает stdin (очередь до 64 пакетов, лишние отбрасываются), сам открывает порт или устройство USB,
# перезапускает рабочий процесс с растущей паузой, пишет состояние канала в файл (поле "st" файла канала).
import sys, os, json, time, threading, struct, base64, subprocess, ast, queue, socket, errno

FORMAT = 1
QMAX = 64                      # очередь пакетов к драйверу (моё решение)
T_CALL, T_RECV, T_ALIVE = 10, 5, 15   # сроки: open/send/close, recv, отметка «жив» (моё решение)
PAUSES = [5, 10, 20, 40, 80, 160, 300]  # перезапуск после ошибки драйвера; сброс после 10 минут работы
FLAG, ESC, MASK = 0x7E, 0x7D, 0x20     # кадры HDLC, как у PipeInterface Reticulum
MTU = 1064
FUNCS = ('open', 'send', 'recv', 'close')
KINDS = ('number', 'text', 'choice')

def out(o): sys.stdout.write(json.dumps(o, ensure_ascii=False) + '\n'); sys.stdout.flush()

# ---------- описание драйвера без выполнения кода ----------
def info(path):
    try:
        if os.path.getsize(path) > 200 * 1024: return {'err': 'файл драйвера больше 200 КБ'}
        src = open(path, 'rb').read().decode('utf-8')
        tree = ast.parse(src, filename=os.path.basename(path))
    except UnicodeDecodeError: return {'err': 'файл не в UTF-8'}
    except SyntaxError as e: return {'err': 'ошибка в коде Python, строка ' + str(e.lineno) + ': ' + str(e.msg)}
    except OSError as e: return {'err': 'файл не читается: ' + e.strerror}
    d = None; fn = set()
    for n in tree.body:
        if isinstance(n, ast.Assign) and any(isinstance(x, ast.Name) and x.id == 'DMM_DRIVER' for x in n.targets):
            try: d = ast.literal_eval(n.value)
            except Exception: return {'err': 'DMM_DRIVER — только строки, числа, списки и словари'}
        elif isinstance(n, ast.FunctionDef): fn.add(n.name)
    if not isinstance(d, dict): return {'err': 'нет описания DMM_DRIVER = {...} вверху файла'}
    f = d.get('format')
    if f != FORMAT: return {'err': 'драйвер формата ' + str(f) + ', этот помощник знает формат ' + str(FORMAT) + ' — обновите помощник' if isinstance(f, int) and f > FORMAT else 'в описании нет format: 1'}
    for k in ('name', 'version', 'device'):
        if not isinstance(d.get(k), str) or not d[k].strip(): return {'err': 'в описании нет «' + k + '» (строка)'}
    if d.get('port') not in ('serial', 'usb'): return {'err': "port — 'serial' или 'usb'"}
    if 'bitrate' in d and (not isinstance(d['bitrate'], (int, float)) or isinstance(d['bitrate'], bool) or d['bitrate'] < 5): return {'err': 'bitrate — число бит/с, от 5'}
    S = d.get('settings', [])
    if not isinstance(S, list) or len(S) > 30: return {'err': 'settings — список полей, не больше 30'}
    keys = set()
    for s in S:
        if not isinstance(s, dict) or not isinstance(s.get('key'), str) or not s['key'].isidentifier(): return {'err': 'у поля settings нет key (имя латиницей)'}
        if s['key'] in keys: return {'err': 'поле «' + s['key'] + '» — дважды'}
        keys.add(s['key'])
        if s.get('type') not in KINDS: return {'err': 'поле «' + s['key'] + "»: type — 'number', 'text' или 'choice'"}
        if not isinstance(s.get('label'), str): return {'err': 'поле «' + s['key'] + '»: нет label'}
        if s['type'] == 'choice' and (not isinstance(s.get('choices'), list) or not s['choices']): return {'err': 'поле «' + s['key'] + '»: нет choices'}
    miss = [x for x in FUNCS if x not in fn]
    if miss: return {'err': 'нет функций: ' + ', '.join(miss)}
    return {'ok': True, 'info': {k: d[k] for k in ('format', 'name', 'version', 'device', 'port', 'bitrate', 'settings') if k in d}}

def settings_ok(inf, vals):  # значения полей формы — по описанию
    o = {}
    for s in inf.get('settings', []):
        v = vals.get(s['key'], s.get('default'))
        if s['type'] == 'number':
            try: v = float(v); v = int(v) if v == int(v) else v
            except Exception: raise ValueError('поле «' + s['label'] + '» — число')
            if 'min' in s and v < s['min'] or 'max' in s and v > s['max']: raise ValueError('поле «' + s['label'] + '» — от ' + str(s.get('min')) + ' до ' + str(s.get('max')))
        elif s['type'] == 'choice':
            if v not in s['choices']: raise ValueError('поле «' + s['label'] + '» — одно из: ' + ', '.join(map(str, s['choices'])))
        else: v = str(v if v is not None else '')[:500]
        o[s['key']] = v
    return o

# ---------- кадры ----------
def hdlc(b): return bytes([FLAG]) + b.replace(bytes([ESC]), bytes([ESC, ESC ^ MASK])).replace(bytes([FLAG]), bytes([ESC, FLAG ^ MASK])) + bytes([FLAG])
class Unhdlc:
    def __init__(s): s.buf = bytearray(); s.inf = False; s.esc = False
    def feed(s, data):
        r = []
        for c in data:
            if c == FLAG:
                if s.inf and s.buf: r.append(bytes(s.buf))
                s.inf = True; s.buf = bytearray(); s.esc = False
            elif s.inf:
                if c == ESC: s.esc = True
                else:
                    if s.esc: c ^= MASK; s.esc = False
                    if len(s.buf) < MTU: s.buf.append(c)
        return r
def mux(t, b): return t + struct.pack('>I', len(b)) + b       # кадр к рабочему процессу: вид (1 байт), длина, байты
def read_exact(f, n):
    b = b''
    while len(b) < n:
        x = f.read(n - len(b))
        if not x: return None
        b += x
    return b
def read_mux(f):
    h = read_exact(f, 5)
    if not h: return None, None
    n = struct.unpack('>I', h[1:])[0]
    if n > 4 * 1024 * 1024: return None, None
    return h[:1], read_exact(f, n)

# ---------- libusb (вид 'usb' на компьютере) ----------
class LibUsb:
    def __init__(s, lib):
        import ctypes
        s.c = ctypes; s.L = ctypes.CDLL(lib)
        s.ctx = ctypes.c_void_p()
        if s.L.libusb_init(ctypes.byref(s.ctx)) != 0: raise OSError('libusb не запустилась')
        s.h = None; s.claimed = []
    def _desc(s, dev):
        c = s.c
        class D(c.Structure): _fields_ = [('bLength', c.c_uint8), ('bDescriptorType', c.c_uint8), ('bcdUSB', c.c_uint16), ('cls', c.c_uint8), ('sub', c.c_uint8), ('proto', c.c_uint8), ('mps', c.c_uint8), ('idVendor', c.c_uint16), ('idProduct', c.c_uint16), ('bcdDevice', c.c_uint16), ('iMan', c.c_uint8), ('iProd', c.c_uint8), ('iSer', c.c_uint8), ('nConf', c.c_uint8)]
        d = D(); s.L.libusb_get_device_descriptor(c.c_void_p(dev), c.byref(d)); return d   # указатель — c_void_p: число Python ctypes обрезал бы до 32 бит
    def devices(s):
        c = s.c; lst = c.POINTER(c.c_void_p)(); n = s.L.libusb_get_device_list(s.ctx, c.byref(lst)); r = []
        for i in range(max(n, 0)):
            d = s._desc(lst[i]); e = {'vid': d.idVendor, 'pid': d.idProduct, 'serial': '', 'name': ''}
            h = c.c_void_p()
            if s.L.libusb_open(c.c_void_p(lst[i]), c.byref(h)) == 0:
                for k, idx in (('serial', d.iSer), ('name', d.iProd)):
                    if idx:
                        b = c.create_string_buffer(256); m = s.L.libusb_get_string_descriptor_ascii(h, c.c_uint8(idx), b, 256)
                        if m > 0: e[k] = b.value.decode('ascii', 'replace')
                s.L.libusb_close(h)
            r.append(e)
        if n > 0: s.L.libusb_free_device_list(lst, 1)
        return r
    def open(s, vid, pid, serial, nth):
        c = s.c; lst = c.POINTER(c.c_void_p)(); n = s.L.libusb_get_device_list(s.ctx, c.byref(lst)); k = 0; err = 'устройство USB не подключено'
        try:
            for i in range(max(n, 0)):
                d = s._desc(lst[i])
                if d.idVendor != vid or d.idProduct != pid: continue
                h = c.c_void_p(); r = s.L.libusb_open(c.c_void_p(lst[i]), c.byref(h))
                if r != 0: err = 'нет доступа к устройству USB' if r == -3 else 'устройство USB не открылось (' + str(r) + ')'; continue
                sn = ''
                if d.iSer:
                    b = c.create_string_buffer(256)
                    if s.L.libusb_get_string_descriptor_ascii(h, c.c_uint8(d.iSer), b, 256) > 0: sn = b.value.decode('ascii', 'replace')
                if (serial and sn != serial) or (not serial and k != nth): k += 1; s.L.libusb_close(h); continue
                s.h = h; s.L.libusb_set_auto_detach_kernel_driver(h, 1); s.ifaces = s._ifaces(lst[i])
                for f in s.ifaces:
                    if s.L.libusb_claim_interface(h, f['n']) == 0: s.claimed.append(f['n'])
                if not s.claimed: s.close(); raise OSError('устройство USB занято или система его не отдаёт')
                return
        finally:
            if n > 0: s.L.libusb_free_device_list(lst, 1)
        raise OSError(err)
    def _ifaces(s, dev):
        c = s.c
        class EP(c.Structure): _fields_ = [('bLength', c.c_uint8), ('bDescriptorType', c.c_uint8), ('addr', c.c_uint8), ('attr', c.c_uint8), ('mps', c.c_uint16), ('interval', c.c_uint8), ('refresh', c.c_uint8), ('synch', c.c_uint8), ('extra', c.c_void_p), ('extra_length', c.c_int)]
        class ID(c.Structure): _fields_ = [('bLength', c.c_uint8), ('bDescriptorType', c.c_uint8), ('num', c.c_uint8), ('alt', c.c_uint8), ('nep', c.c_uint8), ('cls', c.c_uint8), ('sub', c.c_uint8), ('proto', c.c_uint8), ('iI', c.c_uint8), ('ep', c.POINTER(EP)), ('extra', c.c_void_p), ('extra_length', c.c_int)]
        class IF(c.Structure): _fields_ = [('alt', c.POINTER(ID)), ('nalt', c.c_int)]
        class CF(c.Structure): _fields_ = [('bLength', c.c_uint8), ('bDescriptorType', c.c_uint8), ('wTotalLength', c.c_uint16), ('nif', c.c_uint8), ('val', c.c_uint8), ('iC', c.c_uint8), ('attr', c.c_uint8), ('power', c.c_uint8), ('iface', c.POINTER(IF)), ('extra', c.c_void_p), ('extra_length', c.c_int)]
        p = c.POINTER(CF)(); r = []
        if s.L.libusb_get_active_config_descriptor(c.c_void_p(dev), c.byref(p)) != 0: return [{'n': 0, 'cls': 0, 'eps': []}]
        for i in range(p.contents.nif):
            a = p.contents.iface[i].alt[0]
            r.append({'n': a.num, 'cls': a.cls, 'eps': [{'addr': a.ep[e].addr, 'type': ('control', 'iso', 'bulk', 'interrupt')[a.ep[e].attr & 3], 'size': a.ep[e].mps} for e in range(a.nep)]})
        s.L.libusb_free_config_descriptor(p); return r
    def do(s, q):
        c = s.c; op = q.get('op'); t = int(min(max(float(q.get('timeout', 1)), 0.01), 30) * 1000)
        if not s.h: raise OSError(errno.ENODEV, 'модуль не подключён')
        if op == 'info': return {'ifaces': s.ifaces}
        if op == 'control':
            data = base64.b64decode(q['data']) if q.get('data') else None; n = len(data) if data is not None else int(q.get('len', 0))
            b = c.create_string_buffer(data, n) if data is not None else c.create_string_buffer(max(n, 1))
            r = s.L.libusb_control_transfer(s.h, c.c_uint8(int(q['type'])), c.c_uint8(int(q['req'])), c.c_uint16(int(q.get('value', 0))), c.c_uint16(int(q.get('index', 0))), b, c.c_uint16(n), c.c_uint(t))
            if r < 0: raise s.err(r)
            return {'n': r, 'data': base64.b64encode(b.raw[:r]).decode() if data is None else ''}
        ep = int(q['ep']); kind = next((e['type'] for f in s.ifaces for e in f['eps'] if e['addr'] == ep), 'bulk'); fn = s.L.libusb_interrupt_transfer if kind == 'interrupt' else s.L.libusb_bulk_transfer
        got = c.c_int(0)
        if op == 'read':
            n = int(min(max(int(q.get('len', 64)), 1), 1 << 16)); b = c.create_string_buffer(n)
            r = fn(s.h, c.c_uint8(ep), b, n, c.byref(got), c.c_uint(t))
            if r not in (0, -7): raise s.err(r)   # -7 — время вышло
            return {'n': got.value, 'data': base64.b64encode(b.raw[:got.value]).decode()}
        if op == 'write':
            data = base64.b64decode(q.get('data') or ''); b = c.create_string_buffer(data, len(data))
            r = fn(s.h, c.c_uint8(ep), b, len(data), c.byref(got), c.c_uint(t))
            if r not in (0, -7): raise s.err(r)
            return {'n': got.value}
        raise OSError('нет такого обмена: ' + str(op))
    def err(s, r): return OSError(errno.ENODEV if r in (-1, -4) else errno.EIO, 'обмен USB: ошибка ' + str(r))   # -4 — устройство отключено, -1 — ошибка ввода-вывода
    def close(s):
        if s.h:
            for n in s.claimed: s.L.libusb_release_interface(s.h, n)
            s.L.libusb_close(s.h); s.h = None; s.claimed = []

# ---------- рабочий процесс (в песочнице) ----------
def work(path):
    sin, sout = sys.stdin.buffer, sys.stdout.buffer; W = threading.Lock()
    def put(t, b):
        with W: sout.write(mux(t, b)); sout.flush()
    def die(t): put(b'E', t.encode('utf-8')); os._exit(3)
    t, cfg = read_mux(sin)
    if t != b'C': os._exit(2)
    cfg = json.loads(cfg); kind = cfg.get('kind')
    sys.path[:0] = [x for x in cfg.get('pylib') or [] if isinstance(x, str)]   # pyserial из пакетов помощника (решение 3а; python -I не берёт PYTHONPATH)
    put(b'A', b'')   # первая отметка «жив» — до загрузки кода драйвера: по ней надзиратель знает, что песочница встала
    def alive():
        while True: time.sleep(2); put(b'A', b'')
    threading.Thread(target=alive, daemon=True).start()
    BUF = bytearray(); BC = threading.Condition(); RP = {}; RC = threading.Condition(); NQ = [0]
    class SerialPort:
        timeout = 0.1
        def read(self, n=1):
            end = time.time() + (self.timeout if self.timeout is not None else 1e9)
            with BC:
                while not BUF:
                    w = end - time.time()
                    if w <= 0: return b''
                    BC.wait(w)
                b = bytes(BUF[:n]); del BUF[:n]; return b
        def write(self, data): put(b'B', bytes(data)); return len(data)
    class UsbPort:
        def _q(self, q):
            with RC: NQ[0] += 1; q['id'] = NQ[0]
            put(b'U', json.dumps(q).encode())
            with RC:
                end = time.time() + 35
                while q['id'] not in RP:
                    if time.time() > end: raise OSError('нет ответа обмена USB')
                    RC.wait(1)
                r = RP.pop(q['id'])
            if r.get('err'): raise OSError(r['err'])
            return r
        def info(self): return self._q({'op': 'info'}).get('ifaces', [])
        def control(self, type, req, value=0, index=0, data=None, timeout=1.0):
            q = {'op': 'control', 'type': type, 'req': req, 'value': value, 'index': index, 'timeout': timeout}
            if isinstance(data, (bytes, bytearray)): q['data'] = base64.b64encode(bytes(data)).decode()
            else: q['len'] = int(data or 0)
            r = self._q(q); return base64.b64decode(r.get('data') or '') if not isinstance(data, (bytes, bytearray)) else r.get('n', 0)
        def read(self, ep, length=64, timeout=1.0): return base64.b64decode(self._q({'op': 'read', 'ep': ep, 'len': length, 'timeout': timeout}).get('data') or '')
        def write(self, ep, data, timeout=1.0): return self._q({'op': 'write', 'ep': ep, 'data': base64.b64encode(bytes(data)).decode(), 'timeout': timeout}).get('n', 0)
    port = SerialPort() if kind == 'serial' else UsbPort()
    import importlib.util
    try:
        spec = importlib.util.spec_from_file_location('dmm_driver', path); D = importlib.util.module_from_spec(spec); spec.loader.exec_module(D)
    except Exception as e: die('ошибка драйвера при загрузке: ' + type(e).__name__ + ': ' + str(e)[:300])
    def call(name, sec, *a):
        res = {}
        def run():
            try: res['v'] = getattr(D, name)(*a)
            except BaseException as e: res['e'] = e
        th = threading.Thread(target=run, daemon=True); th.start(); th.join(sec)
        if th.is_alive(): die('драйвер завис в ' + name)
        if 'e' in res: die('ошибка драйвера в ' + name + ': ' + type(res['e']).__name__ + ': ' + str(res['e'])[:300])
        return res.get('v')
    def reader():                        # кадры от надзирателя: пакеты к отправке, байты порта, ответы USB
        while True:
            t, b = read_mux(sin)
            if t is None: os._exit(0)
            if t == b'P':
                try: SQ.put_nowait(b)
                except queue.Full: pass   # send отстаёт — лишнее отбрасывается (решение 3д), байты порта и ответы USB идут дальше
            elif t == b'B':
                with BC: BUF.extend(b); del BUF[:-1 << 20]; BC.notify_all()
            elif t == b'u':
                r = json.loads(b)
                with RC: RP[r.get('id')] = r; RC.notify_all()
            elif t == b'X': os._exit(0)
    SQ = queue.Queue(QMAX)
    threading.Thread(target=reader, daemon=True).start()
    call('open', T_CALL, port, cfg.get('settings') or {})
    put(b'I', b'')
    def sender():
        while True:
            p = SQ.get(); call('send', T_CALL, p)
    threading.Thread(target=sender, daemon=True).start()
    while True:
        p = call('recv', T_RECV)
        if p:
            if not isinstance(p, (bytes, bytearray)): die('ошибка драйвера в recv: вернул не bytes')
            put(b'P', bytes(p)[:MTU])

# ---------- надзиратель ----------
class Sup:
    def __init__(s, cf):
        s.C = json.load(open(cf, encoding='utf-8')); s.stf = s.C['st']; s.Q = queue.Queue(QMAX); s.wk = None; s.port = None; s.W = threading.Lock(); s.WK = threading.Lock(); s.alive = 0; s.nowrap = False   # W — запись в Reticulum, WK — в рабочий процесс: отстающий рабочий процесс не держит приём
        s.kind = s.C['kind']; s.state = {}; s.wk_ok = False; s.err = ''; s.UL = threading.Lock()   # обмен с мостом «устройство» — по одному запросу
    def st(s, st, err='', **x):
        o = dict({'st': st, 'err': err, 't': int(time.time())}, **x)
        if {k: o.get(k) for k in ('st', 'err', 'pause')} == {k: s.state.get(k) for k in ('st', 'err', 'pause')}: return
        s.state = o; tmp = s.stf + '.' + str(threading.get_ident()) + '.tmp'
        try:
            with open(tmp, 'w', encoding='utf-8') as f: json.dump(o, f, ensure_ascii=False)
            os.replace(tmp, s.stf)
        except OSError: pass
    def out(s, b):
        with s.W: sys.stdout.buffer.write(hdlc(b)); sys.stdout.buffer.flush()
    def rns_in(s):                       # stdin Reticulum читается всегда; рабочего процесса нет или он отстаёт — лишнее отбрасывается
        u = Unhdlc(); f = sys.stdin.buffer
        while True:
            d = f.read1(4096) if hasattr(f, 'read1') else os.read(f.fileno(), 4096)
            if not d: os._exit(0)
            for p in u.feed(d):
                try: s.Q.put_nowait(p)
                except queue.Full: pass
    # --- порт ---
    def open_port(s):
        P = s.C.get('port') or {}
        if s.kind == 'serial':
            if P.get('bridge'):
                k = socket.create_connection(('127.0.0.1', int(P['bridge']['port'])), timeout=5); k.sendall((P['bridge']['key'] + '\n').encode()); k.settimeout(None)
                return ('sock', k)
            import serial
            try: return ('ser', serial.Serial(P['path'], baudrate=int(P.get('speed') or 9600), timeout=0.2))
            except serial.SerialException as e:
                en = getattr(e, 'errno', None)
                raise OSError(errno.EACCES if en == errno.EACCES or 'ermission' in str(e) else errno.ENOENT, str(e))
        if P.get('bridge'):
            k = socket.create_connection(('127.0.0.1', int(P['bridge']['port'])), timeout=5); k.sendall((P['bridge']['key'] + '\n').encode()); k.settimeout(40)
            return ('ubr', k, k.makefile('rb'))
        if not P.get('libusb'): raise OSError(errno.ENOENT, 'библиотека USB не установлена')
        try: L = LibUsb(P['libusb'])
        except OSError as e: raise OSError(errno.ENOEXEC, 'библиотека USB не подходит к этой системе')
        try: L.open(int(P['vid']), int(P['pid']), P.get('serial') or '', int(P.get('nth') or 0))
        except OSError as e: raise OSError(errno.EACCES if 'доступа' in str(e) else errno.ENOENT, str(e))
        return ('lib', L)
    def port_close(s):
        p = s.port; s.port = None
        if not p: return
        try:
            if p[0] in ('sock', 'ubr'): p[1].close()
            elif p[0] == 'ser': p[1].close()
            elif p[0] == 'lib': p[1].close()
        except Exception: pass
    def port_loop(s):                    # порт: ошибка — повтор раз в 5 с, рабочий процесс не перезапускается
        while True:
            if not s.port:
                try: s.port = s.open_port(); s.st('работает' if s.wk_ok else 'запускается')
                except OSError as e:
                    acc = e.errno == errno.EACCES; gone = e.errno in (errno.ENOENT, errno.ECONNREFUSED, errno.ECONNRESET, errno.ENODEV) or isinstance(e, ConnectionError)
                    s.st('нет доступа к порту' if acc else 'модуль не подключён' if gone else 'порт не открылся', '' if acc or gone else str(e.strerror or e)[:200], access=acc)
                    time.sleep(5); continue
            p = s.port
            if p[0] == 'lib': time.sleep(1); continue   # отключение устройства видно по ошибке обмена (usb_do закрывает порт)
            if p[0] == 'ubr':                            # мост закрыл соединение (модуль отключили) — открыть снова
                time.sleep(1)
                if s.UL.acquire(False):
                    try:
                        p[1].setblocking(False)
                        try:
                            if p[1].recv(1, socket.MSG_PEEK) == b'': raise OSError('мост закрыт')
                        except BlockingIOError: pass
                        finally:
                            try: p[1].settimeout(40)
                            except OSError: pass
                    except OSError: s.port_close(); s.st('модуль не подключён')
                    finally: s.UL.release()
                    if not s.port: time.sleep(4)
                continue
            try:
                d = p[1].recv(4096) if p[0] == 'sock' else p[1].read(4096)
                if p[0] == 'sock' and not d: raise OSError(errno.ECONNRESET, 'мост закрыт')
                if d: s.to_wk(b'B', d)
            except (OSError, Exception):
                s.port_close(); s.st('модуль не подключён'); time.sleep(5)
    def port_write(s, d):
        p = s.port
        if not p: return
        try:
            if p[0] == 'sock': p[1].sendall(d)
            elif p[0] == 'ser': p[1].write(d)
        except Exception: s.port_close()
    def usb_do(s, q):
        p = s.port
        try:
            if not p: raise OSError('модуль не подключён')
            if p[0] not in ('lib', 'ubr'): raise OSError('не устройство USB')
            with s.UL:                   # обмен и закрытие порта — под одним замком: второй поток драйвера не берёт закрытое устройство
                if s.port is not p: raise OSError(errno.ENODEV, 'модуль не подключён')
                try:
                    if p[0] == 'lib': r = p[1].do(q)
                    else:
                        p[1].sendall((json.dumps(q) + '\n').encode()); l = p[2].readline()
                        if not l: raise OSError(errno.ENODEV, 'модуль не подключён')
                        r = json.loads(l)
                except Exception as e:
                    if p[0] == 'ubr' or getattr(e, 'errno', None) == errno.ENODEV: s.port_close(); s.st('модуль не подключён')   # отключили или ответы сбились — port_loop откроет снова (решение 3е)
                    raise
            r = dict(r); r['id'] = q.get('id')
        except Exception as e: r = {'id': q.get('id'), 'err': str(e)[:300]}
        s.to_wk(b'u', json.dumps(r).encode())
    # --- рабочий процесс ---
    def to_wk(s, t, b):
        w = s.wk
        if not w: return
        try:
            with s.WK: w.stdin.write(mux(t, b)); w.stdin.flush()
        except Exception: pass
    def spawn(s):
        w = None if s.nowrap else s.C.get('wrap')   # песочница: готовая команда помощника {cmd, args, env}; нет — без песочницы (только после галочки и пароля сети)
        if w:
            cmd, env = [w['cmd']] + list(w['args']), dict(w.get('env') or {})
            if w.get('job'):   # Windows: каждый запуск — новое задание sandbox-runtime, его файл удаляется после запуска (решение 3ж)
                J = json.load(open(w['job'], encoding='utf-8')); n = w['job'][:-5] + '-' + os.urandom(4).hex() + '.json'
                J['keep'] = False; J['cmdline'] = J['cmdline'].replace(w['job'], n)
                with open(os.open(n, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w', encoding='utf-8') as f: json.dump(J, f)
                cmd = [n if a == w['job'] else a for a in cmd]
        else: cmd, env = [sys.executable, '-I', os.path.abspath(__file__), '--work', s.C['driver']], {k: v for k, v in os.environ.items() if k in ('PATH', 'SystemRoot', 'LANG', 'TZ', 'HOME', 'TMPDIR', 'TEMP', 'TMP')}
        env['PYTHONUNBUFFERED'] = '1'
        s.wk = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, close_fds=True)
        s.alive = time.time(); s.err = ''; s.heard = False   # heard — от рабочего процесса пришёл хоть один кадр: песочница встала
        s.to_wk(b'C', json.dumps({'kind': s.kind, 'settings': s.C.get('settings') or {}, 'pylib': s.C.get('pylib') or []}).encode())
    def wk_read(s, w):
        while True:
            t, b = read_mux(w.stdout)
            if t is None: return
            s.alive = time.time(); s.heard = True
            if t == b'P': s.out(b)
            elif t == b'B': s.port_write(b)
            elif t == b'U': threading.Thread(target=s.usb_do, args=(json.loads(b),), daemon=True).start()   # libusb — тоже по одному: s.UL
            elif t == b'E': s.err = b.decode('utf-8', 'replace')
            elif t == b'I': s.wk_ok = True; s.st('работает' if s.port else 'модуль не подключён', sbx=bool(s.C.get('wrap')) and not s.nowrap)
    def feed(s, w):                       # очередь пакетов Reticulum → рабочий процесс
        while s.wk is w and w.poll() is None:
            try: p = s.Q.get(timeout=1)
            except queue.Empty: continue
            s.to_wk(b'P', p)
    def run(s):
        s.wk_ok = False; s.err = ''
        threading.Thread(target=s.rns_in, daemon=True).start()
        threading.Thread(target=s.port_loop, daemon=True).start()
        fails = 0
        while True:
            s.wk_ok = False; s.spawn(); w = s.wk; t0 = time.time()
            rd = threading.Thread(target=s.wk_read, args=(w,), daemon=True); rd.start()
            threading.Thread(target=s.feed, args=(w,), daemon=True).start()
            er = []
            def errs(): [er.append(l.decode('utf-8', 'replace').rstrip()) for l in w.stderr]
            threading.Thread(target=errs, daemon=True).start()
            hung = False
            while w.poll() is None:
                time.sleep(0.5)
                if time.time() - s.alive > T_ALIVE: hung = True; w.kill(); break
            w.wait(); rd.join(2); s.wk = None   # дочитать кадры: признак «песочница встала» (heard) — до разбора кода выхода
            if time.time() - t0 > 600: fails = 0
            why = 'драйвер завис (нет отметки «жив»)' if hung else s.err or (('ошибка драйвера: ' + er[-1][:300]) if er else 'драйвер остановился (код ' + str(w.returncode) + ')')
            if w.returncode in (120, 124, 125) and s.C.get('wrap') and not s.nowrap and not s.heard:   # код от самого драйвера (кадры уже шли) — не сбой песочницы   # 124 — фильтр сокетов не встал, 125 (sbx.py) и 120 (sandbox-runtime Windows) — песочница не запустилась (решение 3ж)
                why = ('сеть в песочнице открыта' if w.returncode == 124 else 'песочница не запустилась') + ': ' + (er[-1][:200] if er else '')
                if s.C.get('nosbx'): s.nowrap = True; s.st(why.split(':')[0] + ' — работает без песочницы (галочка канала)', why); time.sleep(1); continue
            pause = PAUSES[min(fails, len(PAUSES) - 1)]; fails += 1
            s.st(why.split(':')[0] if why.startswith('ошибка драйвера') else why, why, pause=pause)
            time.sleep(pause)

def main():
    a = sys.argv[1:]
    if a[:1] == ['--info']: out(info(a[1])); return
    if a[:1] == ['--check']:   # описание и значения полей: drv.py --check <файл.py> '<JSON полей>'
        r = info(a[1])
        if r.get('ok'):
            try: r['settings'] = settings_ok(r['info'], json.loads(a[2]) if len(a) > 2 else {})
            except ValueError as e: r = {'err': str(e)}
        out(r); return
    if a[:1] == ['--work']: work(a[1]); return
    if a[:1] == ['--chan']: Sup(a[1]).run(); return
    if a[:1] == ['--list']:
        r = {'serial': [], 'usb': []}
        try:
            from serial.tools import list_ports
            r['serial'] = [{'path': p.device, 'name': p.description or '', 'vid': p.vid, 'pid': p.pid, 'serial': p.serial_number or ''} for p in list_ports.comports()]
        except Exception as e: r['serial_err'] = str(e)
        if '--libusb' in a:
            try: r['usb'] = LibUsb(a[a.index('--libusb') + 1]).devices()
            except Exception as e: r['usb_err'] = 'библиотека USB не подходит к этой системе'
        out(r); return
    sys.stderr.write('drv.py --info | --list | --chan | --work\n'); sys.exit(2)

if __name__ == '__main__': main()
