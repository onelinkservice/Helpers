#!/usr/bin/env python3
# Канал «Wi‑Fi Direct» сети устройств на компьютере с Linux (запрос 63, решение 2а): как DMM Helper на телефоне (Net.java) —
# своя служба bonjour «dmm» (_dmm._tcp), поиск устройств и их служб, устройству со службой «dmm» — Connect кнопочным способом WPS;
# входящий запрос группы от такого устройства — тем же Connect. Дальше сеть группы — у канала «Локальная сеть и Wi‑Fi» (AutoInterface).
# wpa_supplicant по D-Bus (jeepney); доступ к нему даёт правило D-Bus, которое помощник ставит с паролем администратора.
# Команды — строками JSON в stdin: {op: 'start' | 'stop'}; ответы в stdout: {on, st, err, links}.
import sys, os, json, threading, time

S = 'fi.w1.wpa_supplicant1'; P2P = S + '.Interface.P2PDevice'
# записи bonjour так же, как WifiP2pDnsSdServiceInfo.newInstance("dmm", "_dmm._tcp", {v: 1}) у телефона (сжатие имён DNS — как в Android)
Q_PTR = bytes.fromhex('045f646d6dc00c' + '000c' + '01'); R_PTR = bytes.fromhex('03646d6d' + 'c027')
Q_TXT = bytes.fromhex('03646d6d' + '045f646d6dc00c' + '0010' + '01'); R_TXT = bytes.fromhex('03763d31')
ALL = bytes.fromhex('0200' + '01' + '01')     # TLV: длина 2, протокол bonjour, номер — все службы bonjour
OL = threading.Lock()
def say(o):
    with OL: sys.stdout.write(json.dumps(o, ensure_ascii=False) + '\n'); sys.stdout.flush()

class Wpa:
    def __init__(s):
        from jeepney.io.blocking import open_dbus_connection
        import jeepney
        s.j = jeepney; s.c = open_dbus_connection(bus='SYSTEM'); s.SL = threading.Lock(); s.W = {}; s.WC = threading.Condition(); s.on = False
        s.st = ''; s.err = ''; s.dmm = set(); s.groups = set(); s.last = None; s.dev = None
        threading.Thread(target=s.loop, daemon=True).start()
        s.call('/org/freedesktop/DBus', 'org.freedesktop.DBus', 'AddMatch', 's', ("type='signal',sender='" + S + "'",), dest='org.freedesktop.DBus')
    def tell(s, err=None):
        if err is not None: s.err = err
        o = {'on': s.on, 'st': s.st, 'err': s.err, 'links': len(s.groups)}
        if o != s.last: s.last = o; say(o)
    def call(s, path, iface, meth, sig=None, body=(), dest=S, to=20):
        j = s.j; m = j.new_method_call(j.DBusAddress(path, bus_name=dest, interface=iface), meth, sig, body)
        with s.SL: n = next(s.c.outgoing_serial); s.W[n] = None; s.c.send(m, serial=n)
        end = time.time() + to
        with s.WC:
            while s.W.get(n) is None:
                if time.time() > end: s.W.pop(n, None); raise OSError('wpa_supplicant не ответил')
                s.WC.wait(1)
            r = s.W.pop(n)
        if r.header.message_type == j.MessageType.error:
            raise OSError(str(r.header.fields.get(j.HeaderFields.error_name)) + ': ' + (str(r.body[0]) if r.body else ''))
        return r.body
    def prop(s, path, iface, name): return s.call(path, 'org.freedesktop.DBus.Properties', 'Get', 'ss', (iface, name))[0][1]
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
            elif t == j.MessageType.signal and s.on: threading.Thread(target=s.sig, args=(h.fields.get(j.HeaderFields.member), m.body), daemon=True).start()
    def sig(s, name, b):
        try:
            if name == 'ServiceDiscoveryResponse':       # ответ поиска служб: есть «_dmm» — подключиться
                d = b[0]; peer = d.get('peer_object', ('o', ''))[1]; tl = bytes(d.get('tlvs', ('ay', b''))[1])
                if b'\x04_dmm' in tl and peer: s.dmm.add(peer); s.join(peer)
            elif name == 'DeviceFound':
                peer = b[0]; s.call(s.dev, P2P, 'ServiceDiscoveryRequest', 'a{sv}', ({'peer_object': ('o', peer), 'tlv': ('ay', ALL)},))
            elif name == 'GONegotiationRequest':       # входящий запрос группы: только от устройства со службой «dmm»
                if b[0] in s.dmm: s.join(b[0])
            elif name == 'GroupStarted':
                g = b[0]; s.groups.add(str(g.get('group_object', ('o', ''))[1])); s.st = 'в группе'; s.tell()
            elif name == 'GroupFinished':
                s.groups.clear(); s.st = 'ищу устройства'; s.tell()
        except Exception as e: s.tell(str(e)[:300])
    def join(s, peer):
        if s.groups: return
        s.st = 'подключаюсь'; s.tell()
        s.call(s.dev, P2P, 'Connect', 'a{sv}', ({'peer': ('o', peer), 'wps_method': ('s', 'pbc'), 'go_intent': ('i', 7)},), to=60)
    def find_dev(s):                 # интерфейс с P2PDevice: тот, у которого есть свойство P2PDeviceConfig
        try: L = s.prop('/fi/w1/wpa_supplicant1', S, 'Interfaces')
        except OSError as e: raise OSError('нет доступа к wpa_supplicant — нажмите «Разрешить доступ к Wi‑Fi Direct»' if 'AccessDenied' in str(e) else 'wpa_supplicant не запущен' if 'ServiceUnknown' in str(e) or 'NameHasNoOwner' in str(e) else 'wpa_supplicant: ' + str(e)[:200])
        for p in L:
            try: s.prop(p, P2P, 'P2PDeviceConfig'); return p
            except OSError: continue
        raise OSError('у этого компьютера нет Wi‑Fi Direct (карта Wi‑Fi не умеет P2P)')
    def start(s):
        s.dev = s.find_dev(); s.on = True
        for q, r in ((Q_PTR, R_PTR), (Q_TXT, R_TXT)):
            try: s.call(s.dev, P2P, 'AddService', 'a{sv}', ({'service_type': ('s', 'bonjour'), 'query': ('ay', q), 'response': ('ay', r)},))
            except OSError as e:
                if 'exist' not in str(e).lower(): raise
        s.st = 'ищу устройства'; s.tell('')
        def go():
            while s.on:
                try:
                    if not s.groups: s.call(s.dev, P2P, 'Find', 'a{sv}', ({'Timeout': ('i', 30)},))
                except OSError as e: s.tell(str(e)[:300])
                for _ in range(20):
                    if not s.on: return
                    time.sleep(1)
        threading.Thread(target=go, daemon=True).start()
    def stop(s):
        s.on = False
        for q in (Q_PTR, Q_TXT):
            try: s.call(s.dev, P2P, 'DeleteService', 'a{sv}', ({'service_type': ('s', 'bonjour'), 'query': ('ay', q)},), to=5)
            except Exception: pass
        for m in ('StopFind', 'Disconnect'):    # Disconnect — выйти из группы, как removeGroup у телефона
            try: s.call(s.dev, P2P, m, to=5)
            except Exception: pass
        s.groups.clear()
        s.st = ''; s.tell('')

def main():
    W = [None]
    for l in sys.stdin:
        try: q = json.loads(l)
        except ValueError: continue
        try:
            if W[0] is None: W[0] = Wpa()
            if q.get('op') == 'start' and not W[0].on: W[0].start()
            elif q.get('op') == 'stop' and W[0].on: W[0].stop()
            else: W[0].tell()
        except Exception as e:
            say({'on': False, 'st': '', 'err': str(e)[:300], 'links': 0})
            if W[0]: W[0].on = False
    os._exit(0)

if __name__ == '__main__': main()
