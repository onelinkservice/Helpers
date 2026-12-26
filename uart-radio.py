# Пример драйвера формата 1 (docs/driver-format.md, запрос 61): прозрачный радиомодем с последовательным портом.
# У таких модулей что вошло в порт с одной стороны — выходит из порта с другой. Пакет уходит кадром:
# 0xC5 0x3A, длина (2 байта), байты пакета, CRC-16/CCITT (2 байта). Битые и обрезанные кадры отбрасываются.
DMM_DRIVER = {
    'format': 1,
    'name': 'Прозрачный радиомодем',
    'version': '1.0',
    'device': 'радиомодуль с последовательным портом (UART), который передаёт байты как есть',
    'port': 'serial',
    'bitrate': 9600,
    'settings': [
        {'key': 'speed', 'label': 'Скорость порта', 'type': 'number', 'min': 1200, 'max': 921600, 'default': 9600},
    ],
}

import struct, threading, time

SYNC = b'\xc5\x3a'
MAXP = 1064
P = None
BUF = bytearray()
L = threading.Lock()

def crc16(b):
    c = 0xFFFF
    for x in b:
        c ^= x << 8
        for _ in range(8): c = ((c << 1) ^ 0x1021) & 0xFFFF if c & 0x8000 else (c << 1) & 0xFFFF
    return c

def open(port, settings):
    global P
    P = port
    P.timeout = 0.2

def send(packet):
    body = struct.pack('>H', len(packet)) + packet
    with L: P.write(SYNC + body + struct.pack('>H', crc16(body)))

def recv():
    end = time.time() + 1
    while time.time() < end:
        i = BUF.find(SYNC)
        if i < 0: del BUF[:-1]
        elif i > 0: del BUF[:i]
        if len(BUF) >= 4 and BUF[:2] == SYNC:
            n = struct.unpack('>H', BUF[2:4])[0]
            if n > MAXP: del BUF[:2]; continue
            if len(BUF) >= 6 + n:
                body = bytes(BUF[2:4 + n]); crc = struct.unpack('>H', BUF[4 + n:6 + n])[0]
                if crc == crc16(body): del BUF[:6 + n]; return body[2:]
                del BUF[:2]; continue
        d = P.read(256)
        if d: BUF.extend(d)
    return None

def close():
    pass
