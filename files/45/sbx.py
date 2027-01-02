#!/usr/bin/env python3
# Запускатель песочницы для программ агентов (запрос 9, решение 13): Landlock + фильтр seccomp + отдельная группа процессов, затем exec команды.
# Вызов: python3 sbx.py '<JSON>'  — {"cmd": [...], "cwd": "...", "env": {...}, "ro": [папки чтения и запуска], "rw": [папки чтения и записи],
#   "files": [файлы /dev и подобные: чтение и запись], "deny_ports": [порты помощника], "home_real": "настоящая домашняя папка", "android": false,
#   "nosock": false — драйвер канала связи: сокеты запрещены, сети нет (запрос 61)}
# python3 sbx.py --probe — печатает {"landlock": ABI или 0, "seccomp": true/false, "arch": "..."} и выходит.
# Ограничения ставятся на этот процесс и наследуются всеми дочерними; снять их нельзя. Ошибка постановки — код выхода 125 и строка в stderr.
import ctypes, json, os, platform, struct, sys

libc = ctypes.CDLL(None, use_errno=True)
libc.syscall.restype = ctypes.c_long
MACH = platform.machine().lower()
X86 = MACH in ('x86_64', 'amd64'); A32 = struct.calcsize('P') == 4 and (MACH.startswith('arm') or MACH == 'aarch64')  # 32-битный ARM, в том числе на 64-битном ядре (запрос 59)
ARM = A32 or MACH in ('aarch64', 'arm64')
SYS_LL_CREATE, SYS_LL_ADD, SYS_LL_RESTRICT = 444, 445, 446           # одинаковые на x86_64, arm64 и arm
NR = {'socket': 41, 'socketpair': 53, 'ioctl': 16, 'io_uring_setup': 425} if X86 else {'socket': 281, 'socketpair': 288, 'ioctl': 54, 'io_uring_setup': 425} if A32 else {'socket': 198, 'socketpair': 199, 'ioctl': 29, 'io_uring_setup': 425}
AUDIT_ARCH = 0xc000003e if X86 else 0x40000028 if A32 else 0xc00000b7

# права Landlock на файлы
EXECUTE, WRITE_FILE, READ_FILE, READ_DIR, REMOVE_DIR, REMOVE_FILE = 1, 2, 4, 8, 16, 32
MAKE_CHAR, MAKE_DIR, MAKE_REG, MAKE_SOCK, MAKE_FIFO, MAKE_BLOCK, MAKE_SYM = 64, 128, 256, 512, 1024, 2048, 4096
REFER, TRUNCATE, IOCTL_DEV = 8192, 16384, 32768
FILE_ONLY = EXECUTE | WRITE_FILE | READ_FILE | TRUNCATE | IOCTL_DEV  # права, которые можно дать на файл (не папку)

def die(t):
    sys.stderr.write('sbx: ' + t + '\n'); sys.stderr.flush(); os._exit(125)

def ll_abi():
    if not (X86 or ARM): return 0
    r = libc.syscall(SYS_LL_CREATE, None, ctypes.c_size_t(0), ctypes.c_uint32(1))  # LANDLOCK_CREATE_RULESET_VERSION
    return r if r > 0 else 0

def fs_all(abi):
    a = (EXECUTE | WRITE_FILE | READ_FILE | READ_DIR | REMOVE_DIR | REMOVE_FILE | MAKE_CHAR | MAKE_DIR | MAKE_REG | MAKE_SOCK | MAKE_FIFO | MAKE_BLOCK | MAKE_SYM)
    if abi >= 2: a |= REFER
    if abi >= 3: a |= TRUNCATE
    if abi >= 5: a |= IOCTL_DEV
    return a

def landlock(abi, ro, rw, files, deny_ports, nonet=False):
    hfs = fs_all(abi); hnet = 3 if abi >= 4 else 0; scope = 3 if abi >= 6 else 0
    attr = struct.pack('<Q', hfs) + (struct.pack('<Q', hnet) if abi >= 4 else b'') + (struct.pack('<Q', scope) if abi >= 6 else b'')
    buf = ctypes.create_string_buffer(attr, len(attr))
    fd = libc.syscall(SYS_LL_CREATE, buf, ctypes.c_size_t(len(attr)), ctypes.c_uint32(0))
    if fd < 0: die('landlock_create_ruleset: ' + os.strerror(ctypes.get_errno()))
    rx = EXECUTE | READ_FILE | READ_DIR
    def add(p, acc):
        try: st = os.stat(p)
        except OSError: return                                         # нет такой папки — пропустить
        isdir = os.path.isdir(p); a = (acc if isdir else acc & FILE_ONLY) & hfs
        try: pfd = os.open(p, os.O_PATH | os.O_CLOEXEC)
        except OSError: return
        rule = ctypes.create_string_buffer(struct.pack('<Qi', a, pfd), 12)   # landlock_path_beneath_attr (packed)
        r = libc.syscall(SYS_LL_ADD, ctypes.c_int(fd), ctypes.c_int(1), rule, ctypes.c_uint32(0))
        os.close(pfd)
        if r < 0: die('landlock_add_rule ' + p + ': ' + os.strerror(ctypes.get_errno()))
    for p in ro: add(p, rx)
    for p in rw: add(p, fs_all(abi))
    for p in files: add(p, READ_FILE | WRITE_FILE | (TRUNCATE if abi >= 3 else 0) | (IOCTL_DEV if abi >= 5 else 0))
    if abi >= 4 and not nonet:                                          # сеть: все порты, кроме портов помощника (пункт в); драйвер канала (запрос 61) — без сети
        deny = set(int(x) for x in deny_ports)
        for port in range(0, 65536):
            if port in deny: continue
            rule = ctypes.create_string_buffer(struct.pack('<QQ', 3, port), 16)
            if libc.syscall(SYS_LL_ADD, ctypes.c_int(fd), ctypes.c_int(2), rule, ctypes.c_uint32(0)) < 0:
                die('landlock net rule: ' + os.strerror(ctypes.get_errno()))
    if libc.prctl(38, 1, 0, 0, 0) != 0: die('no_new_privs')          # PR_SET_NO_NEW_PRIVS
    if libc.syscall(SYS_LL_RESTRICT, ctypes.c_int(fd), ctypes.c_uint32(0)) < 0: die('landlock_restrict_self: ' + os.strerror(ctypes.get_errno()))
    os.close(fd)

def bpf(code, jt, jf, k): return struct.pack('<HBBI', code, jt, jf, k & 0xffffffff)
LD_W_ABS, JEQ_K, JSET_K, RET_K, AND_K = 0x20, 0x15, 0x45, 0x06, 0x54
ALLOW, EPERM = 0x7fff0000, 0x00050000 | 1                              # SECCOMP_RET_ALLOW, SECCOMP_RET_ERRNO|EPERM

def seccomp(android, nosock=False):
    # seccomp_data: nr @0, arch @4, ip @8, args @16 (+8 на аргумент; младшие 32 бита — первые 4 байта на little-endian)
    P = [bpf(LD_W_ABS, 0, 0, 4), bpf(JEQ_K, 1, 0, AUDIT_ARCH), bpf(RET_K, 0, 0, EPERM),   # чужая архитектура (i386, AArch32) — отказ
         bpf(LD_W_ABS, 0, 0, 0)]
    if X86: P += [bpf(JSET_K, 0, 1, 0x40000000), bpf(RET_K, 0, 0, EPERM)]                 # x32 — отказ
    P += [bpf(JEQ_K, 0, 1, NR['io_uring_setup']), bpf(RET_K, 0, 0, EPERM)]
    P += [bpf(JEQ_K, 0, 3, NR['ioctl']), bpf(LD_W_ABS, 0, 0, 24), bpf(JEQ_K, 0, 1, 0x5412), bpf(RET_K, 0, 0, EPERM), bpf(LD_W_ABS, 0, 0, 0)]  # TIOCSTI по младшим 32 битам
    if nosock:                                                          # драйвер канала (запрос 61, решение 3ж): никаких сокетов — ни сети, ни UNIX
        P += [bpf(JEQ_K, 0, 1, NR['socket']), bpf(RET_K, 0, 0, EPERM), bpf(JEQ_K, 0, 1, NR['socketpair']), bpf(RET_K, 0, 0, EPERM)]
    elif not android:
        P += [bpf(JEQ_K, 0, 3, NR['socket']), bpf(LD_W_ABS, 0, 0, 16), bpf(JEQ_K, 0, 1, 1), bpf(RET_K, 0, 0, EPERM)]  # socket(AF_UNIX)
    P += [bpf(RET_K, 0, 0, ALLOW)]
    # после ветки ioctl загружен номер вызова снова — переходы ниже ветки socket рассчитаны на это
    prog = b''.join(P); n = len(P)
    arr = ctypes.create_string_buffer(prog, len(prog))
    fprog = struct.pack('<HxxI' if A32 else '<HxxxxxxQ', n, ctypes.addressof(arr))         # struct sock_fprog {u16 len; filter *}
    fb = ctypes.create_string_buffer(fprog, len(fprog))
    if libc.prctl(22, 2, fb, 0, 0) != 0:                                # PR_SET_SECCOMP, SECCOMP_MODE_FILTER
        if nosock: sys.stderr.write('sbx: фильтр сокетов не встал: ' + os.strerror(ctypes.get_errno()) + '\n'); sys.stderr.flush(); os._exit(124)   # драйвер: «сеть в песочнице открыта» (запрос 61, решение 3ж)
        die('seccomp: ' + os.strerror(ctypes.get_errno()))

CLONE_NEWNS, CLONE_NEWUSER, CLONE_NEWPID = 0x20000, 0x10000000, 0x20000000
def pidns():
    # свой /proc (запрос 9, решение 13б): пространства имён пользователя, PID и папок — процессы вне песочницы (помощник, его окружение в /proc/<pid>/environ) не видны.
    # Родитель ждёт и передаёт код выхода; ребёнок — PID 1 в новом пространстве, умирает вместе с родителем (PR_SET_PDEATHSIG). Не вышло — без него (False)
    uid, gid = os.getuid(), os.getgid()
    if libc.unshare(CLONE_NEWUSER | CLONE_NEWPID | CLONE_NEWNS) != 0: return False
    try:
        open('/proc/self/setgroups', 'w').write('deny'); open('/proc/self/uid_map', 'w').write('%d %d 1' % (uid, uid)); open('/proc/self/gid_map', 'w').write('%d %d 1' % (gid, gid))
    except OSError: return False
    pid = os.fork()
    if pid:
        import signal
        for sg in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP): signal.signal(sg, lambda n, f: os.kill(pid, signal.SIGKILL))
        while True:
            try: _, st = os.waitpid(pid, 0); break
            except InterruptedError: continue
            except ChildProcessError: os._exit(1)
        os._exit(os.WEXITSTATUS(st) if os.WIFEXITED(st) else 128 + os.WTERMSIG(st))
    libc.prctl(1, 9, 0, 0, 0)                                           # PR_SET_PDEATHSIG, SIGKILL
    MS_REC, MS_PRIVATE, MS_NOSUID, MS_NODEV, MS_NOEXEC = 0x4000, 0x40000, 2, 4, 8
    libc.mount.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_ulong, ctypes.c_void_p]
    if libc.mount(None, b'/', None, MS_REC | MS_PRIVATE, None) != 0 or libc.mount(b'proc', b'/proc', b'proc', MS_NOSUID | MS_NODEV | MS_NOEXEC, None) != 0:
        die('свой /proc: ' + os.strerror(ctypes.get_errno()))
    return True

def probe_ll():                                                          # отдельным процессом: до Android 16 фильтр приложений завершает его сигналом
    pid = os.fork()
    if pid == 0: os._exit(min(ll_abi(), 99))
    _, st = os.waitpid(pid, 0)
    return os.WEXITSTATUS(st) if os.WIFEXITED(st) else 0

def probe_pidns():
    pid = os.fork()                                                     # отдельным процессом: фильтр seccomp Android может завершить его сигналом
    if pid == 0:
        ok = libc.unshare(CLONE_NEWUSER | CLONE_NEWPID | CLONE_NEWNS) == 0
        os._exit(0 if ok else 3)
    _, st = os.waitpid(pid, 0)
    return os.WIFEXITED(st) and os.WEXITSTATUS(st) == 0

def sys_dirs(home_real):
    # из /var и /run — только /var/tmp и папки, на которые ведут ссылки из /etc; никогда — папка с настоящей домашней, /run/media, /media, /mnt
    out = []
    try: names = os.listdir('/etc')
    except OSError: names = []
    for n in names:
        p = os.path.join('/etc', n)
        if not os.path.islink(p): continue
        t = os.path.realpath(p)
        if not (t.startswith('/var/') or t.startswith('/run/')): continue
        d = t if os.path.isdir(t) else os.path.dirname(t)
        out.append(d)
    hr = os.path.realpath(home_real) if home_real else ''
    bad = ('/run/media', '/media', '/mnt', '/run/user')
    def ok(d):
        if any(d == b or d.startswith(b + '/') for b in bad): return False
        if hr and (hr == d or hr.startswith(d.rstrip('/') + '/')): return False
        return True
    return [d for d in dict.fromkeys(out) if ok(d)]

# ---------- ядро без Landlock (запрос 66): надзиратель. Фильтр seccomp останавливает вызовы, которые открывают, создают и удаляют файлы, соединяют с портами и шлют сигналы;
# надзиратель выполняет их сам по тем же правилам папок и отдаёт программе готовый файл (SECCOMP_RET_USER_NOTIF, ядро 5.9+): путь программы читается один раз, подменить его после проверки нельзя.
NOTIF = 0x7fc00000
NRN = {'open': 2, 'creat': 85, 'openat': 257, 'openat2': 437, 'truncate': 76, 'unlink': 87, 'rmdir': 84, 'unlinkat': 263, 'mkdir': 83, 'mkdirat': 258, 'mknod': 133, 'mknodat': 259,
       'rename': 82, 'renameat': 264, 'renameat2': 316, 'link': 86, 'linkat': 265, 'symlink': 88, 'symlinkat': 266, 'connect': 42, 'bind': 49, 'kill': 62, 'tkill': 200, 'tgkill': 234,
       'rt_sigqueueinfo': 129, 'rt_tgsigqueueinfo': 297, 'pidfd_open': 434, 'execve': 59, 'execveat': 322} if X86 else {
       'openat': 56, 'openat2': 437, 'truncate': 45, 'unlinkat': 35, 'mkdirat': 34, 'mknodat': 33, 'renameat': 38, 'renameat2': 276, 'linkat': 37, 'symlinkat': 36, 'connect': 203, 'bind': 200,
       'kill': 129, 'tkill': 130, 'tgkill': 131, 'rt_sigqueueinfo': 138, 'rt_tgsigqueueinfo': 240, 'pidfd_open': 434, 'execve': 221, 'execveat': 281}
# программе нельзя: ptrace, process_vm_readv, process_vm_writev, pidfd_getfd, open_by_handle_at; mount, umount2, pivot_root, chroot, setns и новые вызовы монтирования (Landlock запрещает их сам)
NRD = ([101, 310, 311, 304, 165, 166, 155, 161, 308] if X86 else [117, 270, 271, 265, 40, 39, 41, 51, 268]) + [438, 428, 429, 430, 432, 433, 442, 467]
SYS_SECCOMP, SYS_PIDFD_OPEN, SYS_PIDFD_GETFD, SYS_SENDTO, SYS_SENDMSG, SYS_SENDMMSG, SYS_FCNTL, SYS_GETSOCKOPT, SYS_SETSOCKOPT = (317, 434, 438, 44, 46, 307, 72, 55, 54) if X86 else (277, 434, 438, 206, 211, 269, 25, 209, 208)
O_PATH = os.O_PATH; AT_FDCWD = -100

def notify_filter(android, nosock=False):
    P = [bpf(LD_W_ABS, 0, 0, 4), bpf(JEQ_K, 1, 0, AUDIT_ARCH), bpf(RET_K, 0, 0, EPERM), bpf(LD_W_ABS, 0, 0, 0)]
    if X86: P += [bpf(JSET_K, 0, 1, 0x40000000), bpf(RET_K, 0, 0, EPERM)]
    for n in [NR['io_uring_setup']] + NRD: P += [bpf(JEQ_K, 0, 1, n), bpf(RET_K, 0, 0, EPERM)]
    P += [bpf(JEQ_K, 0, 1, NRN['openat2']), bpf(RET_K, 0, 0, 0x00050000 | 38)]                 # ENOSYS: программа возьмёт openat
    for n, L in ((NR['ioctl'], (0x5412, 0x8901, 0x8902)), (SYS_FCNTL, (8, 10, 15))):           # TIOCSTI; FIOSETOWN, SIOCSPGRP, F_SETOWN, F_SETSIG, F_SETOWN_EX — сигнал чужому процессу через файл
        P += [bpf(JEQ_K, 0, 2 + 2 * len(L), n), bpf(LD_W_ABS, 0, 0, 24)] + [x for v in L for x in (bpf(JEQ_K, 0, 1, v), bpf(RET_K, 0, 0, EPERM))] + [bpf(LD_W_ABS, 0, 0, 0)]
    for n, v in ((SYS_GETSOCKOPT, 77), (SYS_SETSOCKOPT, 76)):                                  # SO_PEERPIDFD, SO_PASSPIDFD — номер помощника на другом конце stdin
        P += [bpf(JEQ_K, 0, 4, n), bpf(LD_W_ABS, 0, 0, 32), bpf(JEQ_K, 0, 1, v), bpf(RET_K, 0, 0, EPERM), bpf(LD_W_ABS, 0, 0, 0)]
    for n, off in ((SYS_SENDTO, 40), (SYS_SENDMSG, 32), (SYS_SENDMMSG, 40)):                                       # MSG_FASTOPEN — соединение в обход connect
        P += [bpf(JEQ_K, 0, 4, n), bpf(LD_W_ABS, 0, 0, off), bpf(JSET_K, 0, 1, 0x20000000), bpf(RET_K, 0, 0, EPERM), bpf(LD_W_ABS, 0, 0, 0)]
    if nosock: P += [bpf(JEQ_K, 0, 1, NR['socket']), bpf(RET_K, 0, 0, EPERM), bpf(JEQ_K, 0, 1, NR['socketpair']), bpf(RET_K, 0, 0, EPERM)]
    elif not android: P += [bpf(JEQ_K, 0, 3, NR['socket']), bpf(LD_W_ABS, 0, 0, 16), bpf(JEQ_K, 0, 1, 1), bpf(RET_K, 0, 0, EPERM), bpf(LD_W_ABS, 0, 0, 0)]
    # openat с O_PATH — как у Landlock, без проверки: содержимого он не открывает
    P += [bpf(JEQ_K, 0, 4, NRN['openat']), bpf(LD_W_ABS, 0, 0, 32), bpf(JSET_K, 0, 1, O_PATH), bpf(RET_K, 0, 0, ALLOW), bpf(RET_K, 0, 0, NOTIF)]
    for k, n in NRN.items():
        if k not in ('openat', 'openat2'): P += [bpf(JEQ_K, 0, 1, n), bpf(RET_K, 0, 0, NOTIF)]
    P += [bpf(RET_K, 0, 0, ALLOW)]
    prog = b''.join(P); arr = ctypes.create_string_buffer(prog, len(prog))
    fb = ctypes.create_string_buffer(struct.pack('<HxxxxxxQ', len(P), ctypes.addressof(arr)), 16)
    if libc.prctl(38, 1, 0, 0, 0) != 0: die('no_new_privs')
    fd = libc.syscall(SYS_SECCOMP, ctypes.c_uint(1), ctypes.c_uint(8 | 32), fb)                # SET_MODE_FILTER, NEW_LISTENER, WAIT_KILLABLE_RECV (5.19+): сигнал не обрывает начатый вызов
    if fd < 0: fd = libc.syscall(SYS_SECCOMP, ctypes.c_uint(1), ctypes.c_uint(8), fb)
    if fd < 0:
        if nosock: sys.stderr.write('sbx: фильтр сокетов не встал: ' + os.strerror(ctypes.get_errno()) + '\n'); sys.stderr.flush(); os._exit(124)
        die('seccomp: ' + os.strerror(ctypes.get_errno()))
    return fd

def ioc(fd, req, buf):                                                  # через ctypes: fcntl.ioctl не отпускает другие потоки, пока ждёт
    b = ctypes.create_string_buffer(bytes(buf), len(buf)); r = libc.ioctl(ctypes.c_int(fd), ctypes.c_ulong(req), b)
    if r < 0: raise OSError(ctypes.get_errno(), '')
    return r, b.raw

class Sup:
    # надзиратель: lf — канал уведомлений ядра
    def __init__(self, lf, ro, rw, files, deny):
        import threading
        def r(L):                                                        # папка — настоящим путём, каким его называет ядро; на Android та же папка приложения видна и как /data/data, и как /data/user/0
            o = set()
            for p in L:
                if not os.path.exists(p): continue
                fd, k = self.openp(p); os.close(fd)
                for q in {os.path.realpath(p), k}:
                    o.add(q)
                    for x, y in (('/data/user/0/', '/data/data/'), ('/data/data/', '/data/user/0/')):
                        if q.startswith(x) and os.path.exists(y + q[len(x):]) and os.path.samefile(q, y + q[len(x):]): o.add(y + q[len(x):])
            return [q.rstrip('/') + '/' for q in o]
        self.lf, self.me, self.memo, self.snd = lf, os.getpid(), {}, True; self.tl = threading.local(); self.busy, self.cv = set(), threading.Condition(); self.rw = tuple(r(rw)); self.ro = tuple(r(ro)) + self.rw; self.files = set(os.path.realpath(f) for f in files); self.deny = set(int(x) for x in deny)
        self.proc = any(p == '/proc/' or p == '/' for p in self.ro)
    # что можно: права на настоящий путь
    def can(self, real, w):
        q = real + '/'
        if real.startswith('/proc/') and self.rw_no_proc(real, w) is not None: return self.rw_no_proc(real, w)
        return real in self.files or q.startswith(self.rw if w else self.ro)
    def rw_no_proc(self, real, w):
        if not self.proc: return False
        s = real.split('/')
        if not s[2].isdigit(): return None if not w else False
        if self.mine(int(s[2])): return (not w) or s[-1] in ('comm', 'oom_score_adj', 'oom_adj', 'coredump_filter')
        return not w and (len(s) > 3 and s[3] in ('stat', 'status', 'cmdline', 'comm', 'statm'))
    def mine(self, pid):                                                 # процесс — из этой песочницы: среди предков — надзиратель
        n = 0
        while pid > 1 and n < 200:
            pp = self.st(pid, 'PPid')
            if pp == self.me: return True
            pid = pp; n += 1
        return False
    @staticmethod
    def st(pid, key, base=10):
        try:
            with open('/proc/%d/status' % pid, 'rb') as f:
                for ln in f:
                    if ln.startswith(key.encode() + b':'): return int(ln.split()[1], base)
        except (OSError, ValueError): pass
        return 0
    def valid(self, i):
        try: ioc(self.lf, 0x40082102, struct.pack('<Q', i)); return True
        except OSError: return False
    def still(self):
        if not self.valid(self.tl.i): raise OSError(4, '')
    @staticmethod
    def addr(a):                                                         # адрес из вызова: старший байт ядро ARM не учитывает, Android хранит в нём метку памяти (запрос 69, решение 14)
        if ARM: a &= (1 << 56) - 1
        if not a or a >> 63: raise OSError(14, '')
        return a
    def mem(self, pid, a, n):
        a = self.addr(a); fd = os.open('/proc/%d/mem' % pid, os.O_RDONLY | os.O_CLOEXEC)
        try: b = os.pread(fd, n, a)
        finally: os.close(fd)
        self.still(); self.tl.seen.append(b); return b
    def path(self, pid, a):                                              # путь из памяти программы; вызов ещё ждёт — номер процесса не занял другой
        a = self.addr(a); out = b''; fd = os.open('/proc/%d/mem' % pid, os.O_RDONLY | os.O_CLOEXEC)
        try:
            while len(out) < 4096:
                b = os.pread(fd, min(256, 4096 - (a & 4095)), a)
                if not b: raise OSError(14, '')
                i = b.find(b'\0')
                if i >= 0: out += b[:i]; break
                out += b; a += len(b)
            else: raise OSError(36, '')
        finally: os.close(fd)
        self.still(); self.tl.seen.append(out); return os.fsdecode(out)
    # ядро без WAIT_KILLABLE_RECV (до 5.19): сигнал оборвал ожидание, а дело уже сделано, и ядро повторило вызов — тот же поток, вызов, адреса и содержимое путей → тот же ответ
    def again(self):
        m = self.tl.prev
        if m and m[1] == self.tl.seen: self.tl.prev = None; self.tl.new = True; return m[2]
        return None
    # путь программы: от её папки или открытой ею папки; /proc/self и /dev/fd — её, а не надзирателя
    def full(self, pid, dfd, p):
        if not p: raise OSError(2, '')
        tg = self.st(pid, 'Tgid') or pid; tail = '/' if p.endswith('/') and p.strip('/') else ''
        if not p.startswith('/'):
            b = os.readlink('/proc/%d/cwd' % pid if dfd == AT_FDCWD else '/proc/%d/fd/%d' % (pid, dfd))
            if not b.startswith('/'): raise OSError(20, '')
            if b.endswith(' (deleted)'): raise OSError(2, '')
            p = b.rstrip('/') + '/' + p
        for a, b in (('/dev/stdin', '/proc/self/fd/0'), ('/dev/stdout', '/proc/self/fd/1'), ('/dev/stderr', '/proc/self/fd/2')):
            if p == a: p = b
        if p == '/dev/fd' or p.startswith('/dev/fd/'): p = '/proc/self/fd' + p[7:]
        c = p.replace('//', '/')
        if c == '/proc/self' or c.startswith('/proc/self/'): p = '/proc/%d' % tg + c[10:]
        elif c == '/proc/thread-self' or c.startswith('/proc/thread-self/'): p = '/proc/%d/task/%d' % (tg, pid) + c[17:]
        elif c in ('/proc/mounts', '/proc/net') or c.startswith('/proc/net/'): p = '/proc/%d' % tg + c[5:]
        return p if p.endswith('/') or not tail else p + tail
    def openp(self, p, nofollow=False):                                  # файл без права чтения: по нему — настоящий путь
        fd = os.open(p, O_PATH | os.O_CLOEXEC | (os.O_NOFOLLOW if nofollow else 0)); return fd, os.readlink('/proc/self/fd/%d' % fd)
    def prog(self, p):                                                   # запускаемый файл: ядро Samsung не даёт открыть /system/bin/sh и без чтения, а запустить даёт — тогда путь собирается из папки и имени (запрос 69, решение 14)
        import stat
        for _ in range(40):
            try: fd, real = self.openp(p); os.close(fd); return real
            except PermissionError: pf, pr, n = self.parent(p)
            try:
                if not stat.S_ISLNK(os.stat(n, dir_fd=pf, follow_symlinks=False).st_mode): return pr.rstrip('/') + '/' + n
                t = os.readlink(n, dir_fd=pf); p = t if t.startswith('/') else pr.rstrip('/') + '/' + t
            finally: os.close(pf)
        raise OSError(40, '')
    def parent(self, p):                                                 # папка, где создают или удаляют, и имя
        q = p.rstrip('/'); d, n = os.path.split(q)
        if n in ('', '.', '..'): raise OSError(16 if n == '' else 22, '')
        fd, real = self.openp(d or '/'); return fd, real, n
    def openat(self, pid, dfd, a, fl, mode):
        q = self.path(pid, a); g = self.again() if fl & os.O_CREAT else None
        if g is not None: return g
        p = self.full(pid, dfd, q); acc = fl & 3; w = acc != 0 or bool(fl & os.O_TRUNC); r = acc != 1; tmp = (fl & os.O_TMPFILE) == os.O_TMPFILE
        for _ in range(40):
            try: fd, real = self.openp(p, bool(fl & os.O_NOFOLLOW))
            except FileNotFoundError:
                if not fl & os.O_CREAT or p.endswith('/'): raise
                pf, pr, n = self.parent(p)
                try:
                    if not self.can(pr + '/' + n, True): raise OSError(13, '')
                    self.tl.new = True
                    try: return os.open(n, fl | os.O_NOFOLLOW | os.O_CLOEXEC, mode & ~self.st(pid, 'Umask', 8), dir_fd=pf)
                    except OSError as e:
                        if e.errno != 40 or fl & os.O_NOFOLLOW: raise
                    t = os.readlink(n, dir_fd=pf); p = t if t.startswith('/') else pr + '/' + t; continue       # ссылка на файл, которого ещё нет
                finally: os.close(pf)
            break
        else: raise OSError(40, '')
        try:
            if fl & os.O_CREAT and fl & os.O_EXCL and not tmp: raise OSError(17, '')
            if not real.startswith('/'):                                  # труба самой программы (/proc/<свой>/fd/N): открывается то, что проверено
                pf, pr, n = self.parent(p)
                try:
                    q = pr.split('/')
                    if not (len(q) > 3 and q[1] == 'proc' and q[2].isdigit() and q[-1] == 'fd' and self.mine(int(q[2]))): raise OSError(13, '')
                    os.close(fd); fd = -1; fd = os.open(n, O_PATH | os.O_CLOEXEC, dir_fd=pf); real = os.readlink('/proc/self/fd/%d' % fd)
                finally: os.close(pf)
                if not real.startswith('/'):
                    if not real.startswith('pipe:'): raise OSError(6, '')
                    return os.open('/proc/self/fd/%d' % fd, (fl & ~(os.O_CREAT | os.O_NOFOLLOW)) | os.O_CLOEXEC)
            if real.startswith('/proc/%d/' % self.me): raise OSError(13, '')
            if (r and not self.can(real, False)) or ((w or tmp) and not self.can(real, True)): raise OSError(13, '')
            return os.open('/proc/self/fd/%d' % fd, (fl & ~(os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW)) | os.O_CLOEXEC | os.O_NOCTTY, mode & ~self.st(pid, 'Umask', 8) if tmp else 0)
        finally:
            if fd >= 0: os.close(fd)
    def make(self, pid, dfd, a, fn, new=True):                           # создать или удалить имя в папке
        q = self.path(pid, a)
        if self.again() is not None: return 0
        fd, real, n = self.parent(self.full(pid, dfd, q))
        try:
            if new and os.path.lexists('/proc/self/fd/%d/%s' % (fd, n)): raise OSError(17, '')
            if not new: os.stat(n, dir_fd=fd, follow_symlinks=False)
            if not self.can(real + '/' + n, True) or not self.can(real, True): raise OSError(13, '')
            fn(fd, n); self.tl.new = True; return 0
        finally: os.close(fd)
    def two(self, pid, d1, a1, d2, a2, fn, new=False):
        p, q = self.path(pid, a1), self.path(pid, a2)
        if self.again() is not None: return 0
        p, q = self.full(pid, d1, p), self.full(pid, d2, q); f1, r1, n1 = self.parent(p)
        try:
            f2, r2, n2 = self.parent(q)
            try:
                os.stat(n1, dir_fd=f1, follow_symlinks=False)
                if not self.can(r1, True) or not self.can(r2, True): raise OSError(13, '')
                fn(f1, n1, f2, n2); self.tl.new = True; return 0
            finally: os.close(f2)
        finally: os.close(f1)
    def sock(self, pid, s, a, n, connect):                               # соединение: адрес — из копии, сокет — программы
        if n > 128 or n < 2: raise OSError(22, '')
        b = self.mem(pid, a, n)
        if not connect and self.again() is not None: return 0
        fam = struct.unpack('<H', b[:2])[0]
        if fam in (0, 2, 10) and len(b) >= 4 and struct.unpack('>H', b[2:4])[0] in self.deny: raise OSError(13, '')
        tail = b[2:].split(b'\0')[0] if fam == 1 and b[2:3] not in (b'', b'\0') else b''; dfd = -1
        if tail:                                                          # сокет UNIX с путём: от папки программы; новый — только в папках записи
            q = self.full(pid, AT_FDCWD, os.fsdecode(tail)); dfd, real, nm = self.parent(q)
            if not connect and not self.can(real, True): os.close(dfd); raise OSError(13, '')
            b = struct.pack('<H', 1) + os.fsencode('/proc/self/fd/%d/%s' % (dfd, nm)) + b'\0'
        try: return self.sock2(pid, s, b, connect)
        finally:
            if dfd >= 0: os.close(dfd)
    def sock2(self, pid, s, b, connect):
        pf = libc.syscall(SYS_PIDFD_OPEN, ctypes.c_int(self.st(pid, 'Tgid') or pid), ctypes.c_uint(0))
        if pf < 0: raise OSError(ctypes.get_errno(), '')
        try: fd = libc.syscall(SYS_PIDFD_GETFD, ctypes.c_int(pf), ctypes.c_int(s), ctypes.c_uint(0)); e = ctypes.get_errno()
        finally: os.close(pf)
        if fd < 0: raise OSError(e, '')
        try:
            if (libc.connect if connect else libc.bind)(ctypes.c_int(fd), ctypes.create_string_buffer(b, len(b)), ctypes.c_uint(len(b))) != 0: raise OSError(ctypes.get_errno(), '')
            self.tl.new = not connect; return 0
        finally: os.close(fd)
    def sig(self, me, pid, sg):                                          # сигнал — только своим процессам
        if pid == 0: return None
        if pid == -1: raise OSError(1, '')
        if not self.mine(abs(pid)):
            if self.st(abs(pid), 'Pid'): raise OSError(1, '')
            if pid < 0: raise OSError(1, '')
        return None
    def mknod(self, m, dev):
        import stat
        if stat.S_IFMT(m) not in (0, stat.S_IFREG, stat.S_IFIFO, stat.S_IFSOCK): raise OSError(1, '')
        return lambda f, n: os.mknod(n, m, dev, dir_fd=f)
    def do(self, k, pid, a):                                             # → число — ответ; ('fd', файл, закрывать при exec) ; None — пусть выполнит ядро
        i = lambda x: ctypes.c_int(x & 0xffffffff).value
        um = lambda m: m & ~self.st(pid, 'Umask', 8)
        if k in ('open', 'openat', 'creat'):
            d, p, fl, m = (AT_FDCWD, a[0], a[1], a[2]) if k == 'open' else (AT_FDCWD, a[0], os.O_CREAT | os.O_WRONLY | os.O_TRUNC, a[1]) if k == 'creat' else (i(a[0]), a[1], a[2], a[3])
            fl &= 0xffffffff
            if fl & O_PATH: return None
            return ('fd', self.openat(pid, d, p, fl, m & 0o7777), bool(fl & os.O_CLOEXEC))
        if k == 'truncate':
            fd = self.openat(pid, AT_FDCWD, a[0], os.O_WRONLY, 0)
            try: os.ftruncate(fd, ctypes.c_int64(a[1]).value); return 0
            finally: os.close(fd)
        if k in ('unlink', 'rmdir', 'unlinkat'):
            d, p, fl = (AT_FDCWD, a[0], 0x200 if k == 'rmdir' else 0) if k != 'unlinkat' else (i(a[0]), a[1], a[2])
            return self.make(pid, d, p, (lambda f, n: os.rmdir(n, dir_fd=f)) if fl & 0x200 else (lambda f, n: os.unlink(n, dir_fd=f)), False)
        if k in ('mkdir', 'mkdirat'):
            d, p, m = (AT_FDCWD, a[0], a[1]) if k == 'mkdir' else (i(a[0]), a[1], a[2]); return self.make(pid, d, p, lambda f, n: os.mkdir(n, um(m & 0o7777), dir_fd=f))
        if k in ('mknod', 'mknodat'):
            d, p, m, v = (AT_FDCWD, a[0], a[1], a[2]) if k == 'mknod' else (i(a[0]), a[1], a[2], a[3]); return self.make(pid, d, p, self.mknod(um(m & 0xffff), v))
        if k in ('rename', 'renameat', 'renameat2'):
            d, p, e, q, fl = (AT_FDCWD, a[0], AT_FDCWD, a[1], 0) if k == 'rename' else (i(a[0]), a[1], i(a[2]), a[3], a[4] if k == 'renameat2' else 0)
            def rn(f, n, g, m):
                if not fl: return os.rename(n, m, src_dir_fd=f, dst_dir_fd=g)
                if libc.syscall(NRN['renameat2'], ctypes.c_int(f), os.fsencode(n), ctypes.c_int(g), os.fsencode(m), ctypes.c_uint(fl & 3)) != 0: raise OSError(ctypes.get_errno(), '')
            return self.two(pid, d, p, e, q, rn)
        if k in ('link', 'linkat'):
            d, p, e, q = (AT_FDCWD, a[0], AT_FDCWD, a[1]) if k == 'link' else (i(a[0]), a[1], i(a[2]), a[3]); return self.two(pid, d, p, e, q, lambda f, n, g, m: os.link(n, m, src_dir_fd=f, dst_dir_fd=g, follow_symlinks=False))
        if k in ('symlink', 'symlinkat'):
            t = self.path(pid, a[0]); d, p = (AT_FDCWD, a[1]) if k == 'symlink' else (i(a[1]), a[2]); return self.make(pid, d, p, lambda f, n: os.symlink(t, n, dir_fd=f))
        if k in ('execve', 'execveat'):                                  # путь проверяется, запускает ядро
            d, p, fl = (AT_FDCWD, a[0], 0) if k == 'execve' else (i(a[0]), a[1], a[4]); t = self.path(pid, p)
            if not t and fl & 0x1000: real = os.readlink('/proc/%d/fd/%d' % (pid, d))
            else: real = self.prog(self.full(pid, d, t))
            if not real.startswith('/memfd:') and not self.can(real, False): raise OSError(13, '')
            return None
        if k in ('connect', 'bind'): return self.sock(pid, i(a[0]), a[1], a[2] & 0xffffffff, k == 'connect')
        if k in ('kill', 'tkill', 'tgkill', 'rt_sigqueueinfo', 'rt_tgsigqueueinfo', 'pidfd_open'): return self.sig(pid, i(a[0]), 0)
        raise OSError(1, '')
    def one(self, b):
        import time
        i, pid, _, nr, _, _ = struct.unpack('<QIIiIQ', b[:32]); a = struct.unpack('<6Q', b[32:80]); k = NAMES.get(nr, ''); key = b[16:20] + b[32:80]
        chg = k not in ('connect', 'execve', 'execveat', 'kill', 'tkill', 'tgkill', 'pidfd_open') and not (k in ('open', 'openat') and not a[1 if k == 'open' else 2] & os.O_CREAT)
        with self.cv:                                                    # вызов меняет файлы: прошлый вызов этого потока сначала должен закончиться
            if chg:
                self.cv.wait_for(lambda: pid not in self.busy, 5)
            if not self.valid(i): return                                 # этот вызов уже оборван, повтор придёт отдельно
            if chg: self.busy.add(pid)
            m = self.memo.pop(pid, None) if chg else None
        T = self.tl; T.i, T.seen, T.new, T.prev = i, [], False, m if m and m[0] == key and time.monotonic() - m[3] < 1 else None; r, err, fl, keep = 0, 0, 0, False
        if m and T.prev is None and m[2]: os.close(m[2])
        try:
            try: r = self.do(k, pid, a)
            except OSError as e: err = -(e.errno or 13)
            except Exception: err = -13
            if isinstance(r, tuple):
                cl = os.O_CLOEXEC if r[2] else 0
                if self.snd:                                             # ADDFD_FLAG_SEND (5.14+): файл и ответ — сразу
                    try: ioc(self.lf, 0x40182103, struct.pack('<QIIII', i, 2, r[1], 0, cl)); return
                    except OSError as e:
                        if e.errno != 22: raise
                    self.snd = False
                v = ioc(self.lf, 0x40182103, struct.pack('<QIIII', i, 0, r[1], 0, cl))[0]
                ioc(self.lf, 0xC0182101, struct.pack('<QqiI', i, v, 0, 0)); return
            if r is None and not err: fl = 1; r = 0                      # SECCOMP_USER_NOTIF_FLAG_CONTINUE
            ioc(self.lf, 0xC0182101, struct.pack('<QqiI', i, 0 if err else r, err, fl))
        except OSError as e:
            if e.errno == 2 and T.new and not err:                       # сделано, но ответ никто не ждёт
                self.memo[pid] = (key, T.seen, r[1] if isinstance(r, tuple) else 0, time.monotonic()); keep = True
            elif e.errno == 2 and T.prev: self.memo[pid] = T.prev; T.prev = None      # оборвали и повтор — ответ пригодится следующему
            elif isinstance(r, tuple) and e.errno in (9, 24):            # у программы кончились номера файлов
                try: ioc(self.lf, 0xC0182101, struct.pack('<QqiI', i, 0, -24, 0))
                except OSError: pass
        finally:
            if isinstance(r, tuple) and not keep: os.close(r[1])
            if T.prev and T.prev[2]: os.close(T.prev[2])                 # прошлый ответ не пригодился
            if chg:
                with self.cv: self.busy.discard(pid); self.cv.notify_all()
            if len(self.memo) > 64:
                for q in [q for q in list(self.memo) if not os.path.exists('/proc/%d' % q)]:
                    x = self.memo.pop(q, None)
                    if x and x[2]: os.close(x[2])
    def loop(self):
        import threading
        idle = [0]; lk = threading.Lock()
        def run():
            while True:
                with lk: idle[0] += 1
                try: b = ioc(self.lf, 0xC0502100, bytes(80))[1]
                except OSError as e:
                    with lk: idle[0] -= 1
                    if e.errno in (2, 4): continue
                    return
                with lk: idle[0] -= 1; need = idle[0] < 1
                if need: threading.Thread(target=run, daemon=True).start()   # вызов может ждать (FIFO, соединение) — всегда есть свободный поток
                self.one(b)
        threading.Thread(target=run, daemon=True).start()
NAMES = {v: k for k, v in NRN.items()}

def probe_sup():                                                         # отдельным процессом: фильтр Android может завершить его сигналом
    if A32 or not (X86 or ARM): return False
    pid = os.fork()
    if pid == 0:
        try:
            pf = libc.syscall(SYS_PIDFD_OPEN, ctypes.c_int(os.getpid()), ctypes.c_uint(0)); f = libc.syscall(SYS_PIDFD_GETFD, ctypes.c_int(pf), ctypes.c_int(pf), ctypes.c_uint(0))
            if f < 0: os._exit(3)
            lf = notify_filter(True); r = 0
            try: ioc(lf, 0x40182103, bytes(24))                          # нет такого вызова (ENOENT) — ADDFD в ядре есть; EINVAL — нет
            except OSError as e: r = e.errno
            os._exit(0 if r == 2 else 3)
        except BaseException: os._exit(3)
    _, st = os.waitpid(pid, 0); return os.WIFEXITED(st) and os.WEXITSTATUS(st) == 0

def supervise(S, ro, rw):
    # запускатель (ждёт, передаёт сигналы остановки и код выхода) → надзиратель → программа, каждый — своя группа процессов. Надзиратель остаётся, пока жив хоть один процесс песочницы
    import array, signal, socket, threading, time                       # array нужен send_fds: после фильтра файлы программе открывает только надзиратель
    try: os.setsid()
    except OSError: pass
    er, ew = os.pipe(); sp = os.fork()
    if sp:
        os.close(ew); b = os.read(er, 4); pid = struct.unpack('<i', b)[0] if len(b) == 4 else 0
        def fwd(n, f):
            try: os.killpg(pid, n)
            except OSError: pass
        if pid:
            for n in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP): signal.signal(n, fwd)
        b = os.read(er, 1)
        os._exit(b[0] if len(b) == 1 else 125)
    os.close(er); os.setsid(); up = os.getppid(); libc.prctl(36, 1, 0, 0, 0)                      # PR_SET_CHILD_SUBREAPER
    a, c = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM); pid = os.fork()
    if pid == 0:
        os.setsid(); os.close(ew); a.close(); lf = notify_filter(bool(S.get('android')), bool(S.get('nosock'))); socket.send_fds(c, [b'x'], [lf]); os.close(lf)
        if c.recv(1) != b'x': os._exit(125)
        c.close(); return
    c.close(); fds = socket.recv_fds(a, 1, 1)[1]
    if not fds:                                                          # фильтр не встал: причина — в stderr программы
        _, st = os.waitpid(pid, 0); os.write(ew, struct.pack('<iB', 0, os.WEXITSTATUS(st) if os.WIFEXITED(st) else 125)); os._exit(0)
    n = os.open('/dev/null', os.O_RDWR)
    for f in (0, 1, 2): os.dup2(n, f)
    os.umask(0); Sup(fds[0], ro, rw, list(S.get('files') or []), S.get('deny_ports') or []).loop(); os.write(ew, struct.pack('<i', pid)); a.send(b'x'); a.close(); done = []
    def watch():                                                        # запускателя убили раньше программы — убить и её
        while not done:
            if os.getppid() != up:
                try: os.killpg(pid, signal.SIGKILL)
                except OSError: pass
                return
            time.sleep(0.2)
    threading.Thread(target=watch, daemon=True).start()
    while True:
        try: p, st = os.waitpid(-1, 0)
        except InterruptedError: continue
        except ChildProcessError: os._exit(0)
        if p == pid:
            done.append(1)
            try: os.write(ew, bytes([os.WEXITSTATUS(st) if os.WIFEXITED(st) else 128 + os.WTERMSIG(st)]))
            except OSError: pass
            os.close(ew)


def main():
    if len(sys.argv) > 1 and sys.argv[1] == '--probe':
        print(json.dumps({'landlock': probe_ll(), 'seccomp': X86 or ARM, 'arch': MACH, 'pidns': probe_pidns(), 'sup': probe_sup(), 'kernel': platform.release()})); return
    try: S = json.loads(sys.argv[1])
    except Exception: die('нет описания запуска')
    own_proc = bool(S.get('pidns')) and pidns()
    if not S.get('nolandlock'):                                         # внутри bubblewrap — только фильтр seccomp (папки закрыл bubblewrap)
        abi = 0 if S.get('sup') else ll_abi()
        if S.get('sup'):
            supervise(S, list(S.get('ro') or []) + sys_dirs(S.get('home_real') or ''), list(S.get('rw') or [])); return run(S)
        if not abi: die('Landlock нет')
        ro = list(S.get('ro') or []) + sys_dirs(S.get('home_real') or '')
        landlock(abi, ro, list(S.get('rw') or []), list(S.get('files') or []), S.get('deny_ports') or [], bool(S.get('nosock')))
    elif libc.prctl(38, 1, 0, 0, 0) != 0: die('no_new_privs')
    if S.get('nosock') and not (X86 or ARM): sys.stderr.write('sbx: фильтр сокетов не ставится на ' + MACH + '\n'); sys.stderr.flush(); os._exit(124)
    seccomp(bool(S.get('android')), bool(S.get('nosock')))
    if not own_proc:
        try: os.setsid()
        except OSError: pass
    run(S)

def run(S):
    cwd = S.get('cwd')
    if cwd:
        try: os.chdir(cwd)
        except OSError as e: die('папка ' + cwd + ': ' + str(e))
    cmd = S.get('cmd') or []
    if not cmd: die('нет команды')
    try: os.execvpe(cmd[0], cmd, dict(S.get('env') or {}))
    except OSError as e:
        sys.stderr.write('sbx: ' + cmd[0] + ': ' + str(e) + '\n'); os._exit(127)

main()
