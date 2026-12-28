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

def main():
    if len(sys.argv) > 1 and sys.argv[1] == '--probe':
        print(json.dumps({'landlock': ll_abi(), 'seccomp': X86 or ARM, 'arch': MACH, 'pidns': probe_pidns()})); return
    try: S = json.loads(sys.argv[1])
    except Exception: die('нет описания запуска')
    own_proc = bool(S.get('pidns')) and pidns()
    if not S.get('nolandlock'):                                         # внутри bubblewrap — только фильтр seccomp (папки закрыл bubblewrap)
        abi = ll_abi()
        if not abi: die('Landlock нет')
        ro = list(S.get('ro') or []) + sys_dirs(S.get('home_real') or '')
        landlock(abi, ro, list(S.get('rw') or []), list(S.get('files') or []), S.get('deny_ports') or [], bool(S.get('nosock')))
    elif libc.prctl(38, 1, 0, 0, 0) != 0: die('no_new_privs')
    if S.get('nosock') and not (X86 or ARM): sys.stderr.write('sbx: фильтр сокетов не ставится на ' + MACH + '\n'); sys.stderr.flush(); os._exit(124)
    seccomp(bool(S.get('android')), bool(S.get('nosock')))
    if not own_proc:
        try: os.setsid()
        except OSError: pass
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
