# Сторонние файлы

Эти файлы — не часть программы «Агенты», у них свои лицензии (тексты — в `licenses/`). Лицензия PolyForm Strict из корня репозитория на них не распространяется.

| Файл | Что это | Лицензия |
|---|---|---|
| `fonts/ibm-plex-sans-*.woff2`, `fonts/ibm-plex-mono-*.woff2` | шрифты IBM Plex Sans и IBM Plex Mono (из @fontsource 5.3.0) | SIL Open Font License 1.1 — `licenses/IBM-Plex-OFL.txt` |
| `pdf.min.js`, `pdf.worker.min.js` | PDF.js 3.11.174 — чтение PDF | Apache 2.0 — `licenses/pdf.js-Apache-2.0.txt` |
| `mammoth.browser.min.js` | Mammoth 1.6.0 — чтение docx | BSD 2-Clause — `licenses/mammoth-BSD-2-Clause.txt` |
| `xlsx.mini.min.js` | SheetJS 0.18.5 (сборка mini) — чтение xlsx | Apache 2.0 — `licenses/SheetJS-Apache-2.0.txt` |
| `html2canvas.min.js` | html2canvas 1.4.1 — PDF из HTML | MIT — `licenses/html2canvas-MIT.txt` |
| `jspdf.umd.min.js` | jsPDF 2.5.1 — PDF из HTML | MIT — `licenses/jsPDF-MIT.txt` |

Изменение: в `jspdf.umd.min.js`, `mammoth.browser.min.js`, `pdf.worker.min.js` и `xlsx.mini.min.js` управляющие символы внутри строк записаны escape-последовательностями `\uXXXX` (для JavaScript это те же символы). Больше ничего не менялось.
