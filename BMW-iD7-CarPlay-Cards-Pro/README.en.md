# BMW-iD7-CarPlay-Cards-Pro

**BMW iDrive 7 CarPlay Cluster Lane Guidance & Adaptive Frosted Navigation Cards**

[中文 README](./README.md) · [🚀 Quick Install](#-quick-install-choose-either-track) · [⚠️ Before You Install](#-before-you-install) · [📝 Changelog](./CHANGELOG.md) · [📜 Attribution Notice](./NOTICE)

> **Free & Open Source · GPL-3.0 · Author: Benn**
> Refined across **31 iterations** and **58 real-road vehicle test cases** on BMW iDrive 7 (MGU). Built as a drop-in overlay enhancement on top of `cluster-render` + `waze-on-cluster`, with deep support for **Amap (高德)** and **Baidu Maps (百度地图)** alongside obsidian liquid-metal rim day/night aesthetics.

---

## 💡 Why This Enhanced Edition?

- Upstream protocol turn cards rely on Apple's CarPlay route guidance metadata, which **Amap and Baidu Maps do not broadcast** on BMW iDrive 7;
- Standard screen-capture card scripts struggle with Chinese map apps (missing or flickering cards on Baidu Maps), muddy daytime glass, black-boxed green highway exit badges, inconsistent lane-card heights, false subcards triggered by music lyrics, transition flicker, and Node 8 memory growth.

Navigation-card status parsing supports upstream `robertnisipeanu/idrive-apps` (`cluster`, written only on state changes) and bases with a `dm_navigation` heartbeat. Vehicle validation is still required for each environment.

This repository intentionally **does not bundle base projection binaries** (`cluster-render` / `waze-on-cluster`). It runs as a clean, drop-in overlay on top of your existing base and installs or upgrades in under a minute.

---

## ✨ Key Improvements vs. Upstream / Stock

| Area | Upstream / Stock | `BMW-iD7-CarPlay-Cards-Pro` (v31) |
|---|---|---|
| **Navigation Apps** | Protocol card blank on Amap/Baidu; stock capture misses Baidu | **Full Amap + Baidu Maps support** (split / fullscreen / 2D / 3D / top toolbar / **Amap split-screen real-view street junction photos**, plus full-theme idle-card suppression) |
| **Seamless Day/Night Adaptation** | Color inversion or muddy cards on theme/map switches | **Auto-adapts across Dark/Light HMI × Day/Night Map × Split/Fullscreen (8 combos)** — seamless switching through tunnels & dusk/dawn |
| **Glass Aesthetics** | Flat dark or muddy gray backing | **Obsidian Liquid-Metal Rim**: deep obsidian black + dual specular liquid-metal rim (night) & pearl-white porcelain + titanium-silver outer bezel & inner highlight (day) |
| **Green Exit Badges** | Black-boxed or left-clipped | **Emerald green rounded pills** with centered 3×3 supersampled crisp white text |
| **Multi-Lane Subcards** | Inconsistent scale, lyric false positives | Unified `50px` visual height, Catmull-Rom AA, gray fork branches preserved, **vertically centered main+subcard duo in fullscreen**, **zero lyric false triggers** |
| **ETA Bar** | Soft/faint gray text & uneven margins | Unified glyph height (`≤ 1px` variance), per-segment contrast boost, balanced margins |
| **Fullscreen Speed Overlay** | Stacked layout with mask/border, always polling | **Horizontal BMW M heavy sport bold-italic `58 km/h`** (crisp dark rim + subtle shadow, borderless, embedded glyph pack with zero external file deps), zero bus polling when hidden/sleeping |
| **Transition Stability** | Flicker during maneuver animations | 2-frame structural debounce + visual-jump guard (`0ms` delay on distance countdowns) |
| **Fluency & Low Overhead** | Fixed high-rate capture, redundant static redraws, GC creep | **3-tier adaptive capture** (`260ms` active / `550ms` static / `1000ms` idle) + **`0.003ms` ROI fingerprint skip** + `fs.watch` zero-poll sleep + `Nice=10` HMI priority yield + `200MB` watchdog |

---

## 📸 Visual Showcase

> **Rendering Disclaimer**:
> - Every preview explicitly distinguishes **Central Map Mode (中央模式)** and **Fullscreen Panel Mode (全屏模式)**;
> - **The map background shape/contour in these previews is for layout illustration only (actual map framing follows your vehicle's live cluster)**;
> - **All navigation main cards, multi-lane subcards, junction views, ETA pills, and the borderless fullscreen speed digits are genuine pixel-accurate renders from this component**;
> - **Note**: This release is verified on the digital instrument cluster (Central & Fullscreen modes). **The author has not tested BMW Head-Up Display (HUD) output**—feedback from HUD-equipped vehicles is welcome.

### 🛣️ 1. Lane-Level Guidance & 3D Junction Diagrams (Central vs. Fullscreen Mode)
![Multi-Lane Subcards](./docs/images/03-multilane-subcard.png)

### 🌗 2. Adaptive Obsidian Liquid-Metal Rim (Central Map Mode: Night Obsidian vs. Day Pearl White)
![Day and Night Frosted Glass](./docs/images/01-day-night-glass.png)

### 🪧 3. Emerald Green Highway Exit Badges & Fork Arrows (Central Map Mode)
![Green Exit Badges](./docs/images/02-green-exit-badge.png)

### 🗺️ 4. Seamless Amap & Baidu Maps Support (Fullscreen Mode)
![Amap and Baidu Maps](./docs/images/04-amap-baidu-compat.png)

### 🚘 5. Real-Car Cluster Photos (Central vs. Fullscreen Mode)
![Real-Car Cluster Photos](./docs/images/05-real-car-photos.png)

---

## 🚀 Quick Install (Choose Either Track)

### 🛒 Option 1: MGU Store One-Tap Install (Recommended, No PC Needed)

For head units running **MGU Store** with `cluster-render` + `waze-on-cluster` already installed:

1. Connect the head unit to Wi-Fi / hotspot and open **MGU Store → Sources**;
2. Add a GitHub **Releases** source:
   ```text
   EMUHUME/BMW-iD7-CarPlay-Cards-Pro
   ```
3. Tap **Check now** to refresh, then open the **All** or **Tools / Head-unit tools** tab (⚠️ **not under Apps**), find **`CarPlayCardsPro`** (same name across all languages, author `EMUHUME`), and install it;
4. Reboot iDrive once when prompted (automatically yields legacy conflicting card services on install, restores them cleanly on uninstall, and stays isolated from stock `carplay-dashboard` updates);
5. **Not seeing it?** Check that you are under **All / Tools**, tapped **Check now**, and open **Settings → Sources** to verify this source has no network timeout errors reaching GitHub.

### 🤖 Option 2: AI One-Click Install (No MGU Store / Prefer SSH via PC)

Connect to your head unit, **copy the prompt below**, and send it directly to your AI agent (WorkBuddy / Codex / Claude, etc.) for automatic environment detection, backup & rollback:

> [!TIP]
> **AI One-Click Install Prompt (Copy & Send)**
>
> ```text
> Please install BMW-iD7-CarPlay-Cards-Pro from https://github.com/EMUHUME/BMW-iD7-CarPlay-Cards-Pro on my BMW iDrive 7 head unit.
> First read skills/install-bmw-id7-cards-pro/SKILL.md in that repository and strictly follow all prerequisites, local backup steps, Node 8 syntax checks, read-only rootfs protection, hot-reload deployment, optional RAM-disk log setup, and rollback rules. Never restart waze-on-cluster or cluster-render. Report the final verification status when done.
> ```

---

## ⚠️ Before You Install

- **Auto Environment Check**: Not sure what's on your head unit? Just send the prompt above—the AI runs a read-only check first and tells you what it finds (installs fresh or upgrades seamlessly if the base is present, no stock card needed; pauses with upstream base guidance if missing).
- **iOS Version Note**: Developed and verified on **iOS 27** CarPlay UI. Earlier iOS versions may differ in CarPlay card/ETA styling, so full compatibility on older iOS versions is not guaranteed—feedback is welcome.
- **Avoid Store Overwrites**: Do not update `carplay-dashboard` from the head-unit store after installing. If overwritten accidentally, re-send the prompt above to restore in under a minute (updating base services separately is unaffected).

---

## 📜 License & Attribution

- Licensed under **[GNU General Public License v3.0 (GPL-3.0)](./LICENSE)** — completely free and open source.
- **Author**: **Benn** (`https://github.com/EMUHUME/BMW-iD7-CarPlay-Cards-Pro`).
- Any redistribution, fork, derivative work, AI packaging, or commercial distribution **must preserve attribution to `Benn`**, keep source copyright headers and `NOTICE` intact, and release modifications under GPL-3.0.
- Built on the shoulders of `robertnisipeanu/idrive-apps` and `cauliflowermossgrape/idrive7-apps`.
