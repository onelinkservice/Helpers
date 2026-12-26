#!/usr/bin/env python3
# Канал «Bluetooth» сети устройств на компьютере (запрос 63, решение 1): то же, что DMM Helper на телефоне (Net.java) —
# свои службы RFCOMM с теми же UUID, связь только с сопряжёнными устройствами, исходящие раз в 30 с; каждая связь переносит
# байты в мост Reticulum помощника (TCP 127.0.0.1:hub). Кадры и код доступа сети — у Reticulum, здесь только байты.
# Команды — строками JSON в stdin: {op: 'start' | 'stop', what: 'net' | 'pair', hub}; ответы в stdout: {what, on, links, err, paired}.
# Linux — BlueZ по D-Bus (jeepney), Windows — Winsock RFCOMM (ctypes), macOS — IOBluetooth (PyObjC).
import sys, os, json, socket, threading, time

UU = {'net': '6d6d6e65-742d-4468-8d6d-2d72666e6574', 'pair': '6d6d7061-6972-4468-8d6d-2d72666e6574'}
NM = {'net': 'DMM сеть устройств', 'pair': 'DMM подключение'}
OL = threading.Lock()
def say(o):
    with OL: sys.stdout.write(json.dumps(o, ensure_ascii=False) + '\n'); sys.stdout.flush()

def pump(a, b):                      # байты из a в b, пока обе стороны живы
    try:
        while True:
            d = a.recv(4096)
            if not d: break
            b.sendall(d)
    except OSError: pass
    for s in (a, b):
        try: s.shutdown(socket.SHUT_RDWR)
        except OSError: pass

class Chan:                          # одна служба: сеть или «подключение рядом»
    def __init__(s, what): s.what = what; s.uuid = UU[what]; s.on = False; s.hub = 0; s.err = ''; s.links = {}; s.paired = 0; s.L = threading.Lock(); s.last = None
    def st(s, err=None):
        if err is not None: s.err = err
        o = {'what': s.what, 'on': s.on, 'links': len(s.links), 'err': s.err, 'paired': s.paired}
        if o != s.last: s.last = o; say(o)
    def link(s, k, addr):            # связь с устройством addr → мост Reticulum; одна связь на устройство
        with s.L:
            if not s.on or not s.hub or addr in s.links:
                try: k.close()
                except OSError: pass
                return
            s.links[addr] = k
        s.st()
        def run():
            t = None
            try:
                t = socket.create_connection(('127.0.0.1', s.hub), timeout=10); t.settimeout(None); k.settimeout(None)
                th = threading.Thread(target=pump, args=(k, t), daemon=True); th.start(); pump(t, k); th.join()
            except OSError: pass
            finally:
                for x in (k, t):
                    try: x and x.close()
                    except OSError: pass
                with s.L: s.links.pop(addr, None)
                s.st()
        threading.Thread(target=run, daemon=True).start()
    def drop(s):
        with s.L: L = list(s.links.values()); s.links.clear()
        for k in L:
            try: k.close()
            except OSError: pass

# ---------- Linux: BlueZ по D-Bus (решение 1а) ----------
class BlueZ:
    def __init__(s):
        from jeepney.io.blocking import open_dbus_connection
        import jeepney
        s.j = jeepney; s.c = open_dbus_connection(bus='SYSTEM', enable_fds=True); s.SL = threading.Lock(); s.W = {}; s.WC = threading.Condition(); s.ch = {}
        threading.Thread(target=s.loop, daemon=True).start()
        s.call('/org/freedesktop/DBus', 'org.freedesktop.DBus', 'AddMatch', 's', ("type='signal',sender='org.bluez'",), dest='org.freedesktop.DBus')
    def call(s, path, iface, meth, sig=None, body=(), dest='org.bluez', to=25):
        j = s.j; m = j.new_method_call(j.DBusAddress(path, bus_name=dest, interface=iface), meth, sig, body)
        with s.SL: n = next(s.c.outgoing_serial); s.W[n] = None; s.c.send(m, serial=n)
        end = time.time() + to
        with s.WC:
            while s.W.get(n) is None:
                if time.time() > end: s.W.pop(n, None); raise OSError('служба Bluetooth не ответила')
                s.WC.wait(1)
            r = s.W.pop(n)
        if r.header.message_type == j.MessageType.error:
            raise OSError(str(r.header.fields.get(j.HeaderFields.error_name)) + ': ' + (str(r.body[0]) if r.body else ''))
        return r.body
    def loop(s):
        j = s.j
        while True:
            try: m = s.c.receive()
            except Exception: os._exit(3)
            h = m.header; t = h.message_type
            if t in (j.MessageType.method_return, j.MessageType.error):
                n = h.fields.get(j.HeaderFields.reply_serial)
                with s.WC:
                    if n in s.W: s.W[n] = m; s.WC.notify_all()
            elif t == j.MessageType.method_call: s.serve(m)
    def serve(s, m):                 # org.bluez.Profile1: NewConnection, RequestDisconnection, Release
        j = s.j; f = m.header.fields; path = f.get(j.HeaderFields.path); meth = f.get(j.HeaderFields.member)
        C = s.ch.get(path)
        if meth == 'NewConnection' and C:
            dev, fd = m.body[0], m.body[1]
            try: k = fd.to_socket()
            except Exception: k = socket.socket(fileno=os.dup(fd.fileno() if hasattr(fd, 'fileno') else int(fd)))
            C.link(k, dev)
        elif meth == 'RequestDisconnection' and C:
            with C.L: k = C.links.pop(m.body[0], None)
            if k:
                try: k.close()
                except OSError: pass
            C.st()
        with s.SL: s.c.send(j.new_method_return(m) if meth in ('NewConnection', 'RequestDisconnection', 'Release') else j.new_error(m, 'org.bluez.Error.NotSupported'))
    def objs(s):
        return s.call('/', 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects')[0]
    def state(s, C):                 # адаптер и сопряжённые устройства; ошибка — словами
        try: O = s.objs()
        except OSError as e: raise OSError('служба Bluetooth (BlueZ) не запущена' if 'ServiceUnknown' in str(e) or 'NameHasNoOwner' in str(e) else 'служба Bluetooth не ответила: ' + str(e)[:200])
        ad = [v['org.bluez.Adapter1'] for v in O.values() if 'org.bluez.Adapter1' in v]
        if not ad: raise OSError('нет адаптера Bluetooth')
        if not any(a.get('Powered', ('b', False))[1] for a in ad): raise OSError('Bluetooth выключен в настройках системы')
        D = [p for p, v in O.items() if 'org.bluez.Device1' in v and v['org.bluez.Device1'].get('Paired', ('b', False))[1]]
        C.paired = len(D); return D
    def start(s, C):
        p = '/dmm/bt/' + C.what; s.ch[p] = C
        opt = {'Name': ('s', NM[C.what]), 'Channel': ('q', 0), 'RequireAuthorization': ('b', False), 'AutoConnect': ('b', False)}
        s.call('/org/bluez', 'org.bluez.ProfileManager1', 'RegisterProfile', 'osa{sv}', (p, C.uuid, opt))
    def stop(s, C):
        p = '/dmm/bt/' + C.what; s.ch.pop(p, None)
        try: s.call('/org/bluez', 'org.bluez.ProfileManager1', 'UnregisterProfile', 'o', (p,), to=5)
        except OSError: pass
    def out(s, C, D):                # исходящие: только эта служба (не Device1.Connect — тот подключил бы звук и ввод)
        for d in D:
            if not C.on: return
            if d in C.links: continue
            try: s.call(d, 'org.bluez.Device1', 'ConnectProfile', 's', (C.uuid,), to=30)
            except OSError: pass     # там DMM не слушает — позже

# ---------- Windows: Winsock RFCOMM (решение 1б) ----------
class Winsock:
    def __init__(s):
        import ctypes, ctypes.wintypes as W, uuid
        s.c = ctypes; s.W = W; s.uuid = uuid; s.ws = ctypes.WinDLL('ws2_32'); s.bt = ctypes.WinDLL('bthprops.cpl')
        class GUID(ctypes.Structure): _fields_ = [('d1', ctypes.c_uint32), ('d2', ctypes.c_uint16), ('d3', ctypes.c_uint16), ('d4', ctypes.c_ubyte * 8)]
        class SA(ctypes.Structure): _pack_ = 1; _fields_ = [('family', ctypes.c_ushort), ('addr', ctypes.c_ulonglong), ('guid', GUID), ('port', ctypes.c_ulong)]
        s.GUID, s.SA = GUID, SA; d = ctypes.create_string_buffer(512)
        if s.ws.WSAStartup(0x0202, d) != 0: raise OSError('служба Bluetooth не ответила (WSAStartup)')
        s.ws.socket.restype = ctypes.c_size_t; s.ws.accept.restype = ctypes.c_size_t; s.srv = {}
    def guid(s, u):
        b = s.uuid.UUID(u).bytes_le; g = s.GUID.from_buffer_copy(b); return g
    def paired(s):                   # BluetoothFindFirstDevice: сопряжённые (fReturnAuthenticated)
        c = s.c
        class P(c.Structure): _fields_ = [('dwSize', c.c_ulong), ('a', c.c_int), ('r', c.c_int), ('u', c.c_int), ('k', c.c_int), ('i', c.c_int), ('t', c.c_ubyte), ('h', c.c_void_p)]
        class DI(c.Structure): _fields_ = [('dwSize', c.c_ulong), ('addr', c.c_ulonglong), ('cod', c.c_ulong), ('conn', c.c_int), ('rem', c.c_int), ('auth', c.c_int), ('seen', c.c_ubyte * 16), ('used', c.c_ubyte * 16), ('name', c.c_wchar * 248)]
        p = P(c.sizeof(P), 1, 0, 0, 0, 0, 0, None); di = DI(); di.dwSize = c.sizeof(DI); s.bt.BluetoothFindFirstDevice.restype = c.c_void_p
        h = s.bt.BluetoothFindFirstDevice(c.byref(p), c.byref(di)); L = []
        if not h:
            if s.bt.BluetoothFindFirstRadio(c.byref(c.c_ulong(4)), c.byref(c.c_void_p())) == 0: raise OSError('нет адаптера Bluetooth')
            return L
        while True:
            if di.auth: L.append(di.addr)
            if not s.bt.BluetoothFindNextDevice(c.c_void_p(h), c.byref(di)): break
        s.bt.BluetoothFindDeviceClose(c.c_void_p(h)); return L
    def sock(s):
        c = s.c; h = s.ws.socket(32, 1, 3)   # AF_BTH, SOCK_STREAM, BTHPROTO_RFCOMM
        if h in (0, c.c_size_t(-1).value): raise OSError('Bluetooth выключен в настройках системы или нет адаптера (' + str(s.ws.WSAGetLastError()) + ')')
        return h
    def wrap(s, h): return socket.socket(fileno=h)
    def start(s, C):
        c = s.c; h = s.sock(); a = s.SA(32, 0, s.GUID(), 0xFFFFFFFF)   # BT_PORT_ANY
        if s.ws.bind(c.c_size_t(h), c.byref(a), c.sizeof(a)) != 0 or s.ws.listen(c.c_size_t(h), 4) != 0: raise OSError('служба Bluetooth не ответила (' + str(s.ws.WSAGetLastError()) + ')')
        n = c.c_int(c.sizeof(a)); s.ws.getsockname(c.c_size_t(h), c.byref(a), c.byref(n))
        class CSA(c.Structure): _fields_ = [('la', c.c_void_p), ('lal', c.c_int), ('ra', c.c_void_p), ('ral', c.c_int), ('st', c.c_int), ('pr', c.c_int)]
        class QS(c.Structure): _fields_ = [('dwSize', c.c_ulong), ('name', c.c_wchar_p), ('cls', c.POINTER(s.GUID)), ('ver', c.c_void_p), ('comment', c.c_wchar_p), ('ns', c.c_ulong), ('nsp', c.c_void_p), ('ctx', c.c_wchar_p), ('np', c.c_ulong), ('pi', c.c_void_p), ('q', c.c_wchar_p), ('nca', c.c_ulong), ('ca', c.POINTER(CSA)), ('fl', c.c_ulong), ('blob', c.c_void_p)]
        g = s.guid(C.uuid); ca = CSA(c.cast(c.byref(a), c.c_void_p), c.sizeof(a), None, 0, 1, 3)
        q = QS(c.sizeof(QS), NM[C.what], c.pointer(g), None, None, 16, None, None, 0, None, None, 1, c.pointer(ca), 0, None)   # NS_BTH
        if s.ws.WSASetServiceW(c.byref(q), 0, 0) != 0: raise OSError('служба Bluetooth не ответила (WSASetService ' + str(s.ws.WSAGetLastError()) + ')')   # RNRSERVICE_REGISTER
        s.srv[C.what] = (h, q, g, ca, a)
        def acc():                   # accept через Winsock: адрес устройства числом — тот же ключ, что у исходящих
            while C.on:
                r = s.SA(); n = c.c_int(c.sizeof(r)); x = s.ws.accept(c.c_size_t(h), c.byref(r), c.byref(n))
                if x in (0, c.c_size_t(-1).value): return
                C.link(s.wrap(x), str(r.addr))
        threading.Thread(target=acc, daemon=True).start()
    def stop(s, C):
        x = s.srv.pop(C.what, None)
        if x:
            try: s.ws.WSASetServiceW(s.c.byref(x[1]), 2, 0)   # RNRSERVICE_DELETE (1 — DEREGISTER — оставил бы запись SDP)
            except Exception: pass
            try: s.ws.closesocket(s.c.c_size_t(x[0]))
            except Exception: pass
    def state(s, C): D = s.paired(); C.paired = len(D); return D
    def out(s, C, D):
        c = s.c
        for d in D:
            if not C.on or str(d) in C.links: continue
            h = s.sock(); a = s.SA(32, d, s.guid(C.uuid), 0)   # порт 0 и UUID службы: Windows сама находит канал
            if s.ws.connect(c.c_size_t(h), c.byref(a), c.sizeof(a)) == 0: C.link(s.wrap(h), str(d))
            else: s.ws.closesocket(c.c_size_t(h))

# ---------- macOS: IOBluetooth через PyObjC (решение 1в) ----------
class IOB:
    # все вызовы IOBluetooth — в одном потоке, который крутит свой цикл событий (уведомления и каналы привязаны к циклу потока)
    def __init__(s):
        import objc, IOBluetooth, Foundation, collections
        s.o, s.I, s.F = objc, IOBluetooth, Foundation; s.srv = {}; s.ch = {}; s.q = collections.deque(); s.ready = threading.Event()
        R = s
        class D(Foundation.NSObject):   # уведомления: открыт канал RFCOMM; данные канала; канал закрыт
            def opened_channel_(self, note, ch): R.got(ch)
            def rfcommChannelData_data_length_(self, ch, data, n): R.data(ch, data, n)
            def rfcommChannelClosed_(self, ch): R.closed(ch)
            def tick_(self, t): R.drain()
        s.D = D.alloc().init(); threading.Thread(target=s.run, daemon=True).start(); s.ready.wait(10)
    def run(s):                      # таймер — источник цикла: без него пустой цикл возвращается сразу
        s.F.NSTimer.scheduledTimerWithTimeInterval_target_selector_userInfo_repeats_(0.05, s.D, b'tick:', None, True); s.ready.set()
        while True: s.F.NSRunLoop.currentRunLoop().runUntilDate_(s.F.NSDate.dateWithTimeIntervalSinceNow_(1.0))
    def drain(s):
        while s.q:
            f, ev, box = s.q.popleft()
            try: box.append((True, f()))
            except Exception as e: box.append((False, e))
            ev.set()
    def do(s, f, to=60):             # выполнить в потоке цикла событий и дождаться
        ev, box = threading.Event(), []; s.q.append((f, ev, box))
        if not ev.wait(to): raise OSError('Bluetooth macOS не ответил')
        ok, v = box[0]
        if not ok: raise v
        return v
    def state(s, C): return s.do(lambda: s._state(C))
    def _state(s, C):
        H = s.I.IOBluetoothHostController.defaultController()
        if H is None: raise OSError('нет адаптера Bluetooth')
        if H.powerState() == 0: raise OSError('Bluetooth выключен в настройках системы')
        D = list(s.I.IOBluetoothDevice.pairedDevices() or []); C.paired = len(D); return D
    def start(s, C): return s.do(lambda: s._start(C))
    def _start(s, C):
        u = s.I.IOBluetoothSDPUUID.uuidWithBytes_length_(bytes.fromhex(C.uuid.replace('-', '')), 16)
        rec = {'0001 - ServiceClassIDList': [u], '0004 - ProtocolDescriptorList': [[s.I.IOBluetoothSDPUUID.uuid16_(0x0100)], [s.I.IOBluetoothSDPUUID.uuid16_(0x0003), {'DataElementType': 1, 'DataElementSize': 1, 'DataElementValue': 0}]], '0100 - ServiceName*': NM[C.what]}
        r = s.I.IOBluetoothSDPServiceRecord.publishedServiceRecordWithDictionary_(rec)
        if r is None: raise OSError('macOS не дала доступ к Bluetooth: Системные настройки → Конфиденциальность и безопасность → Bluetooth')
        ok, cid = r.getRFCOMMChannelID_(None)
        n = s.I.IOBluetoothRFCOMMChannel.registerForChannelOpenNotifications_selector_withChannelID_direction_(s.D, b'opened:channel:', cid, 1)
        s.srv[C.what] = (r, n); s.ch_c = getattr(s, 'ch_c', {}); s.ch_c[C.what] = C
    def stop(s, C): return s.do(lambda: s._stop(C))
    def _stop(s, C):
        x = s.srv.pop(C.what, None)
        if x:
            try: x[1].unregister(); x[0].removeServiceRecord()
            except Exception: pass
    def got(s, ch):                  # открыт канал (входящий): какая служба — по номеру канала записи
        cid = ch.getChannelID(); C = None
        for w, (r, n) in s.srv.items():
            ok, c2 = r.getRFCOMMChannelID_(None)
            if c2 == cid: C = s.ch_c.get(w)
        if not C: ch.closeChannel(); return
        s.pipe(C, ch)
    def pipe(s, C, ch):              # канал IOBluetooth ↔ пара сокетов: дальше — как у Linux и Windows
        a, b = socket.socketpair(); ch.setDelegate_(s.D); s.ch[id(ch)] = (ch, a, C)
        def w():
            try:
                while True:
                    d = a.recv(4096)
                    if not d: break
                    s.do(lambda d=d: ch.writeSync_length_(d, len(d)))
            except OSError: pass
            try: s.do(lambda: ch.closeChannel(), 10)
            except Exception: pass
        threading.Thread(target=w, daemon=True).start(); C.link(b, ch.getDevice().addressString())
    def data(s, ch, d, n):           # указатель на байты: PyObjC отдаёт объект с срезом или уже bytes
        x = s.ch.get(id(ch))
        if x:
            try: d = bytes(d[:n])
            except Exception: d = bytes(d)[:n]
            try: x[1].sendall(d)
            except OSError: pass
    def closed(s, ch):
        x = s.ch.pop(id(ch), None)
        if x:
            try: x[1].close()
            except OSError: pass
    def out(s, C, D): return s.do(lambda: s._out(C, D), 300)
    def _out(s, C, D):
        u = s.I.IOBluetoothSDPUUID.uuidWithBytes_length_(bytes.fromhex(C.uuid.replace('-', '')), 16)
        for d in D:
            if not C.on or d.addressString() in C.links: continue
            try:
                if d.performSDPQuery_uuids_(None, [u]) != 0: continue
                r = d.getServiceRecordForUUID_(u)
                if r is None: continue
                ok, cid = r.getRFCOMMChannelID_(None)
                res, ch = d.openRFCOMMChannelSync_withChannelID_delegate_(None, cid, s.D)
                if res == 0 and ch is not None: s.pipe(C, ch)
            except Exception: pass

def backend():
    if sys.platform.startswith('linux'): return BlueZ()
    if sys.platform == 'win32': return Winsock()
    if sys.platform == 'darwin': return IOB()
    raise OSError('Bluetooth на этой системе не поддерживается')

def main():
    C = {w: Chan(w) for w in UU}; B = [None]; BL = threading.Lock(); EV = threading.Event()   # EV — проверить сразу (после включения)
    def be():
        with BL:
            if B[0] is None: B[0] = backend()
            return B[0]
    def tick():                      # раз в 30 с: состояние и исходящие
        while True:
            for c in C.values():
                if not c.on: continue
                try: D = be().state(c); c.st('' if D else 'нет сопряжённых устройств — сопрягите устройство в настройках Bluetooth'); be().out(c, D); c.st()
                except Exception as e: c.st(str(e)[:300])
            EV.wait(30); EV.clear()
    threading.Thread(target=tick, daemon=True).start()
    for l in sys.stdin:
        try: q = json.loads(l)
        except ValueError: continue
        c = C.get(q.get('what') or 'net')
        if not c: continue
        if q.get('op') == 'start':
            c.hub = int(q.get('hub') or 0)
            if c.on: c.st(); continue
            try: be().start(c); c.on = True; c.st(''); EV.set()
            except Exception as e: c.on = False; c.st(str(e)[:300])
        elif q.get('op') == 'stop':
            c.on = False; c.drop()
            try: be().stop(c)
            except Exception: pass
            c.st('')
    os._exit(0)

if __name__ == '__main__': main()
