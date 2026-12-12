<div align="center">

<img alt="D-Link DWR-2000M" src="docs/images/dwr-2000m-a3.png" width="180">

# OpenWrt for the D-Link DWR-2000M · Fork

**A 5G home router with a simple interface, a VoIP gateway and selective VPN routing.**<br>
**5G-роутер для дома: простой интерфейс, VoIP-шлюз и выборочная маршрутизация через VPN.**

[![CI](https://github.com/roysbike/openwrt-mt6890/actions/workflows/ci.yml/badge.svg)](https://github.com/roysbike/openwrt-mt6890/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/roysbike/openwrt-mt6890?sort=semver&color=00c27a)](https://github.com/roysbike/openwrt-mt6890/releases/latest)
[![OpenWrt](https://img.shields.io/badge/OpenWrt-24.10.8-00B5E2?logo=openwrt&logoColor=white)](https://openwrt.org/releases/24.10/notes-24.10.8)
[![Base](https://img.shields.io/badge/base-Mr--JoE1%20v3.2.3-555)](https://github.com/Mr-JoE1/openwrt-mt6890)
[![License](https://img.shields.io/github/license/roysbike/openwrt-mt6890?color=blue)](LICENSE)

[English](#english) · [Русский](#русский) · [Install / Установка](#install) · [Changelog](CHANGELOG.md)

<img alt="Overview" src="docs/images/screenshots/overview.png" width="100%">

</div>

<a id="english"></a>
## English

D-Link DWR-2000M A3 (MediaTek MT6890, 5G SA/NSA) running OpenWrt 24.10.8. The stock kernel and modem
firmware stay; everything you see and use is new. This fork builds on the
[Mr-JoE1 port](https://github.com/Mr-JoE1/openwrt-mt6890), which did the hard part: 5G data, Wi‑Fi and A/B updates
on the vendor kernel.

> **Revision A3 only.** Revision B1 has eMMC flash, kernel 5.4 and a signed root file system; this image does not boot on it. See [docs/DWR-2000M-B1.md](docs/DWR-2000M-B1.md) (incl. how to turn on SSH on a stock B1).

### Features

| | |
|---|---|
| 🏠 **Simple interface** | Home, Overview and Network map; one page per task (Internet, Wi‑Fi, Home network, Port forwarding). Engineering pages stay behind **Advanced**. Light and dark, works on a phone. |
| 📶 **Internet** | 5G and cable WAN on one page with failover. 5G data plan: quota, renewal day, warn or block. Auto-recovery when the internet stops. |
| 👪 **Home network** | Every device with its name and address: rename, give a fixed address, block internet. Ad blocking in one switch. |
| 🌍 **VPN routing** | OpenVPN and VLESS (Remnawave subscription, sing-box, the fastest server per country group), each for its own services: Russian sites through a VPN in Russia, Telegram and WhatsApp calls through another. Or the other way round: everything through one VPN, chosen groups (all Russian networks) direct. Ready groups from public lists updated weekly (ipverse, itdoginfo, RIPEstat), your own ASNs, networks and domains, kill switch. A VPN that stops answering is bypassed until it works again. |
| 🔗 **Tailscale** | Reach the router and every device behind it from anywhere, or use it as an exit node. One page: enable, log in, devices of the tailnet. |
| ☎️ **VoIP gateway** | Asterisk 20: SIP trunks (Zadarma, Novofon, du, Etisalat), a main PBX (FreePBX, MikoPBX) behind the router, routing by number prefix, SIP phones, call statistics (ASR, ACD) and call-flow diagram. Calls on the SIM (VoLTE) ring the SIP phones and the analog phone in HD (16 kHz). Door stations (Dahua VTO and others) as SIP phones that ring a group. |
| 📞 **Analog phone** | A normal phone on the FXS port: ring, dial tone, caller ID with name and clock, voicemail with stutter dial tone. |
| 📊 **Traffic insights** | Which applications and devices use the internet (DPI), by category, today or 7 days. Traffic priority by class: voice first, downloads last. |
| 🔔 **Telegram** | SMS, missed calls, voicemail and a daily or weekly report from your own bot. |
| 💬 **SMS** | Read and send SMS from the web page. |
| 🛟 **Safe updates** | Two firmware slots: an update goes to the idle one and the router falls back if it does not boot. Settings, call history and VPN lists are kept. |

### Not included

- The analog phone and SMS sending use vendor programs that cannot be shipped. Copy them from **your own** stock
  firmware with [`scripts/import-stock.sh`](scripts/import-stock.sh) ([SMS](docs/SMS.md), [VoIP](docs/SIPGW.md)).
  They survive updates.
- Outgoing calls through the SIM (from the analog phone) are written but not tested yet.
- No WireGuard yet: the vendor kernel has no WireGuard module.

<a id="русский"></a>
## Русский

D-Link DWR-2000M A3 (MediaTek MT6890, 5G SA/NSA) на OpenWrt 24.10.8. Ядро и прошивка модема стоковые, всё, чем вы
пользуетесь, новое. Форк основан на [порте Mr-JoE1](https://github.com/Mr-JoE1/openwrt-mt6890), где решена самая
сложная часть: 5G, Wi‑Fi и обновления A/B на вендорском ядре.

> **Только ревизия A3.** У ревизии B1 память eMMC, ядро 5.4 и подписанная корневая ФС, этот образ на ней не загрузится. См. [docs/DWR-2000M-B1.md](docs/DWR-2000M-B1.md) (там же как включить SSH на стоковой B1).

### Возможности

| | |
|---|---|
| 🏠 **Простой интерфейс** | Главная, Обзор и Карта сети; на каждую задачу своя страница (Интернет, Wi‑Fi, Домашняя сеть, Проброс портов). Инженерные страницы спрятаны за кнопкой **Advanced**. Светлая и тёмная тема, работает с телефона. |
| 📶 **Интернет** | 5G и кабель на одной странице, с резервированием. Пакет трафика 5G: объём, день обновления, предупреждение или блокировка. Авто-восстановление, если интернет пропал. |
| 👪 **Домашняя сеть** | Все устройства с именем и адресом: переименовать, закрепить адрес, отключить интернет. Блокировка рекламы одним переключателем. |
| 🌍 **Маршрутизация через VPN** | OpenVPN и VLESS (подписка Remnawave, sing-box, самый быстрый сервер в группе стран), каждое подключение для своих сервисов: российские сайты через VPN в России, звонки Telegram и WhatsApp через другой. Или наоборот: всё через один VPN, а выбранные группы (все российские сети) напрямую. Готовые группы из открытых списков с еженедельным обновлением (ipverse, itdoginfo, RIPEstat), свои ASN, сети и домены, kill switch. Если VPN перестал отвечать, трафик идёт мимо него, пока он не заработает. |
| 🔗 **Tailscale** | Доступ к роутеру и всем устройствам за ним откуда угодно, или выход в интернет через роутер (exit node). Одна страница: включить, войти, устройства tailnet. |
| ☎️ **VoIP-шлюз** | Asterisk 20: SIP-транки (Zadarma, Novofon, du, Etisalat), основная АТС (FreePBX, MikoPBX) за роутером, маршрутизация по префиксу номера, SIP-телефоны, статистика звонков (ASR, ACD) и схема прохождения вызовов. Звонки на SIM (VoLTE) звонят на SIP-телефоны и аналоговую трубку в HD (16 кГц). Домофонные панели (Dahua VTO и другие) как SIP-телефоны, звонящие на группу. |
| 📞 **Аналоговый телефон** | Обычный телефон в порт FXS: звонок, гудок, номер и имя звонящего с часами, голосовая почта с прерывистым гудком. |
| 📊 **Анализ трафика** | Какие приложения и устройства расходуют интернет (DPI), по категориям, за сегодня или 7 дней. Приоритет по классу трафика: голос первым, загрузки последними. |
| 🔔 **Telegram** | SMS, пропущенные звонки, голосовая почта и ежедневный или еженедельный отчёт через ваш бот. |
| 💬 **SMS** | Чтение и отправка SMS с веб-страницы. |
| 🛟 **Безопасные обновления** | Два слота прошивки: обновление пишется в свободный, и если оно не загрузится, роутер вернётся на прежнее. Настройки, история звонков и списки VPN сохраняются. |

### Чего нет

- Аналоговый телефон и отправка SMS используют вендорские программы, которые нельзя распространять. Скопируйте их из
  **своей** стоковой прошивки скриптом [`scripts/import-stock.sh`](scripts/import-stock.sh)
  ([SMS](docs/SMS.md), [VoIP](docs/SIPGW.md)). При обновлениях они сохраняются.
- Исходящие звонки через SIM (с аналоговой трубки) написаны, но ещё не проверены.
- WireGuard пока нет: в вендорском ядре нет модуля WireGuard.

## Screenshots / Скриншоты

| | |
|---|---|
| <img src="docs/images/screenshots/home.png" alt="Home"><br><sub>Home · Главная</sub> | <img src="docs/images/screenshots/netmap.png" alt="Network map"><br><sub>Network map · Карта сети</sub> |
| <img src="docs/images/screenshots/voip.png" alt="VoIP"><br><sub>VoIP: call flow · Схема вызовов</sub> | <img src="docs/images/screenshots/voipstats.png" alt="VoIP statistics"><br><sub>Call statistics · Статистика звонков</sub> |
| <img src="docs/images/screenshots/vpnroute.png" alt="VPN routing"><br><sub>VPN routing · Маршрутизация через VPN</sub> | <img src="docs/images/screenshots/insights.png" alt="Traffic insights"><br><sub>Traffic insights · Анализ трафика</sub> |
| <img src="docs/images/screenshots/internet.png" alt="Internet"><br><sub>Internet and data plan · Интернет и пакет трафика</sub> | <img src="docs/images/screenshots/lan.png" alt="Home network"><br><sub>Home network · Домашняя сеть</sub> |
| <img src="docs/images/screenshots/trunks.png" alt="SIP trunks"><br><sub>SIP trunks · SIP-транки</sub> | <img src="docs/images/screenshots/qos.png" alt="Traffic priority"><br><sub>Traffic priority · Приоритет трафика</sub> |
| <img src="docs/images/screenshots/overview-dark.png" alt="Dark theme"><br><sub>Dark theme · Тёмная тема</sub> | <img src="docs/images/screenshots/mobile.png" alt="Phone" width="45%"><br><sub>On a phone · С телефона</sub> |

<a id="install"></a>
## Install / Установка

Files are on the [Releases](https://github.com/roysbike/openwrt-mt6890/releases/latest) page.
Файлы на странице [Releases](https://github.com/roysbike/openwrt-mt6890/releases/latest).

| You have / У вас | Do / Что делать |
|---|---|
| **This fork or the Mr-JoE1 port** · Этот форк или порт Mr-JoE1 | **System → Backup / Flash firmware → Flash image**, file `…-sysupgrade.bin`, keep settings. The update goes to the idle slot. · Файл `…-sysupgrade.bin`, с сохранением настроек. Пишется в свободный слот. |
| **Stock D-Link firmware** · Стоковая прошивка D-Link | From a PC on the router's LAN: · С компьютера в сети роутера: <br>`curl -fsSL https://raw.githubusercontent.com/roysbike/openwrt-mt6890/main/scripts/install.sh \| sh` <br>It turns on SSH on the stock firmware, checks the image and writes the idle slot; the stock firmware stays in the other one. · Включает SSH в стоке, проверяет образ и пишет свободный слот; сток остаётся во втором. |
| **Stock web UI** (experimental) · Стоковый веб-интерфейс (экспериментально) | **Local upgrade**, file `…-stock-webui.bin`. Stock 1.50 also checks the carrier variant in `vendor_info` (default `OPERATOR=ETISALAT`; other variants: rebuild with `STOCK_OPERATOR=…`, the value is in the unit's `/etc/vendor_info`). · Файл `…-stock-webui.bin`. Сток 1.50 сверяет вариант оператора (`OPERATOR=ETISALAT` по умолчанию, для других — пересборка с `STOCK_OPERATOR=…`). |

Back to stock: the other slot still has it ([Recovery](https://github.com/Mr-JoE1/openwrt-mt6890/wiki/Recovery)).
Вернуться на сток: он остаётся во втором слоте ([Recovery](https://github.com/Mr-JoE1/openwrt-mt6890/wiki/Recovery)).

## Build / Сборка

```sh
scripts/build-image.sh          # downloads the OpenWrt SDK and the base image, writes out/
python3 scripts/check-image.py out
```

The image is the upstream release image (pinned by sha256 in [`image/base.env`](image/base.env)) with the packages in
[`image/packages-remove.txt`](image/packages-remove.txt) removed, [`image/packages-add.txt`](image/packages-add.txt)
installed from the official OpenWrt feeds and this repository's files added. Nothing vendor-specific is added.

Образ собирается из релизного образа порта (sha256 в [`image/base.env`](image/base.env)): удаляются пакеты из
`packages-remove.txt`, ставятся пакеты из `packages-add.txt` с официальных фидов OpenWrt и добавляются файлы этого
репозитория.

**CI** ([`.github/workflows`](.github/workflows)): on every push: lint (shell, JavaScript, JSON, secrets), host
tests, image build and checks. A tag `vX.Y.Z` equal to [`VERSION`](VERSION) publishes a release.
На каждый push: проверки, тесты, сборка образа. Тег `vX.Y.Z`, совпадающий с `VERSION`, публикует релиз.

## Documentation / Документация

- [VoIP gateway](docs/SIPGW.md) · [VPN routing](docs/VPN-ROUTING.md) · [Tailscale](docs/TAILSCALE.md) · [SMS](docs/SMS.md)
- [Engineering notes](docs/README-engineering.md) · [Upstream README](docs/UPSTREAM-README.md) · [Security](SECURITY.md)

## Credits / Благодарности

The OpenWrt port for this router is the work of [Mr-JoE1](https://github.com/Mr-JoE1/openwrt-mt6890).
UI theme based on [UniWRT](https://github.com/ox1d3x3/uniwrt-luci). Lists: [ipverse/rir-ip](https://github.com/ipverse/rir-ip),
[itdoginfo/allow-domains](https://github.com/itdoginfo/allow-domains), RIPEstat. DPI: [Netify](https://www.netify.ai/).

Not affiliated with D-Link. · Не связан с D-Link. · [MIT](LICENSE)
