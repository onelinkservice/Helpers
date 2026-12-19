# DMM Helper

Помощник программы DMM: даёт странице DMM доступ к устройству — команды, файлы, браузер, приложения, нейросети по подписке на этом устройстве.

Последняя версия всегда здесь: [Releases → Latest](https://github.com/onelinkservice/Helpers/releases/latest).

| Система | Файл |
|---|---|
| Windows | `agents-helper-windows-amd64.zip` (или `-arm64`) — распакуйте и откройте `agents-helper.exe` |
| macOS | `DMM-Helper-macos.zip` — распакуйте и откройте DMM Helper (первый раз — правой кнопкой → «Открыть») |
| Linux | `agents-helper-linux-amd64.zip` (или `-arm64`) — распакуйте и запустите `./agents-helper` |
| Android | `agents-helper.apk` — установите и откройте DMM Helper |
| Вручную | `agents-helper.mjs` — `node agents-helper.mjs --origin '*'` (Node.js 22+) |

Установленный помощник сам берёт отсюда новую версию: проверяет при запуске и каждые 6 часов, обновляется, когда на нём нет работы. Без обновления — параметр `--no-update`.
