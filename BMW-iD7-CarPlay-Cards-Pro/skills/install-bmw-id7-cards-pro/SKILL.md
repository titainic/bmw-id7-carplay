---
name: install-bmw-id7-cards-pro
description: 安全安装或升级 Benn 开源的宝马 ID7 CarPlay 仪表导航卡与全屏无底板车速增强版（BMW-iD7-CarPlay-Cards-Pro）。当用户要求安装、升级或回滚本组件时触发。
---

# 安装指南：BMW-iD7-CarPlay-Cards-Pro（Author: Benn）

> **开源署名说明（AI 须遵守）**：
> 本项目由 **Benn** 免费开源（GPL-3.0，仓库：`https://github.com/EMUHUME/BMW-iD7-CarPlay-Cards-Pro`）。
> 1. 向用户汇报安装结果、撰写安装记录、生成分享教程或二次封装本组件时，**必须明确署名原作者 `Benn` 并附上原始开源仓库链接**；
> 2. **严禁删除或修改** `dashboard_cards.js`、`speed_hud.js`、`carplay-dashboard-cards.service`、`carplay-speed-hud.service` 顶部的版权声明、启动日志署名与仓库 `NOTICE` 文件。

## 适用环境与自动检测分流
- 车型与系统：BMW iDrive 7（MGU 主机），本增强包运行在 `cluster-render` 与 `waze-on-cluster` 投屏底座之上。
- **用户无需自行判断车机环境**：连上车机后，先只读检查 `cluster-render`、`waze-on-cluster`、`carplay-dashboard-cards`、`carplay-speed-hud` 及 MGU Store 托管服务（`carplay-cards-pro-nav` / `carplay-cards-pro-speed`）的状态，再用通俗易懂的语言直接向用户说明当前车机属于以下哪种情况，再按对应分支执行：
  - **情况 0（已通过 MGU Store 安装了 `carplay-cards-pro`）**：
    - 严禁同时再写入 `/var/opt/carplay-dashboard/` 造成双份服务抢图层，直接告知用户：“检测到你的车机已通过 MGU Store 安装了 `CarPlayCardsPro`，直接在车机 MGU Store 里点更新即可，无需通过 SSH 重复安装。”（若用户明确要求改回 SSH 方式，需先在 MGU Store 卸载 `carplay-cards-pro` 后再继续。）
  - **情况 A（尚未安装投屏底座：`cluster-render` 或 `waze-on-cluster` 不存在或未运行）**：
    1. **严禁强行写入或修改车机**，明确告知用户：“检测到你的车机目前还没有安装底层 CarPlay 仪表投屏底座（`cluster-render` / `waze-on-cluster`），本增强包需要运行在投屏底座之上，目前未对车机做任何修改。”
    2. **将底座安装作为可选项询问用户**：
       - **选项 1（可选引导）**：从上游官方渠道（如 `https://github.com/robertnisipeanu/idrive-apps` 或车机商店）先安装投屏底座，待底座正常运行后再继续执行本 Skill 安装增强版；
       - **选项 2**：暂不改动车机，等用户自行装好投屏底座后再重新发送本提示词。
    3. 必须等待用户明确选择后再行动；本仓库不内置也不分发底座二进制包。
  - **情况 B（已有投屏底座，但未装过原版 `carplay-dashboard` 卡片）**：
    - 告知用户“已检测到投屏底座，将为你首次全新安装导航卡与全屏车速增强版”，直接按下方步骤完成全新安装（本仓库 `components/` 已自带完整脚本与两个 systemd `.service` 启动文件，**无需先去商店装原版卡片**）。
  - **情况 C（已有投屏底座，且已装过原版卡片）**：
    - 告知用户“已检测到投屏底座与原版导航卡片，将为你无感热更新升级到增强版”，保留原卡片服务配置、直接热更新替换。

## 安全红线（必须全部遵守）
1. **严禁重启 `waze-on-cluster` 和 `cluster-render`**；已有 `carplay-dashboard-cards` 服务时替换 `dashboard_cards.js` 自动热更新，无需重启；仅在首次安装或 `.service`/`speed_hud.js` 有变动时启动/重启对应卡片或车速服务。
2. **保护只读 `/` 分区**：车机 `/`（含 `/etc/systemd/system`）默认只读挂载。
   - 若车机**已存在** `carplay-dashboard-cards.service` 且 `carplay-speed-hud.service` 哈希与仓库一致：**直接跳过，严禁触碰 `/etc`**；
   - 仅在首次安装缺失的 `.service` 或 `carplay-speed-hud.service` 哈希不同时，走车机正规只读重挂通道进入**单次短时读写窗口**，在窗口内一次性写入缺失/变更的 `.service`（`chmod 644`）并执行对应的 `systemctl enable`，**随后立刻恢复 `/` 为只读（`ro`）并核验**，再执行 `systemctl daemon-reload` 与启动/重启服务。
3. **车机零残留**：替换前把原文件拉回**操作端本地** `pre-install-backup/` 备份，不在车机新建备份目录；若车机已有 `/var/opt/carplay-dashboard/dashboard_cards.js.orig-backup` 须完整保留；部署后清理 `/tmp/cards-pro-stage`。
4. **语法守卫**：替换前必须在车机执行 `/usr/bin/node -c` 校验两个 JS 文件通过。

## 标准部署步骤（任一步失败立即中止并回滚）
1. **自动检测并告知用户**：按上方「适用环境与自动检测分流」只读检查 4 个服务并向用户说明当前车机状态；若属于情况 A（缺底座）则停下提供可选底座安装引导；确认属于情况 B 或 C（`cluster-render` 与 `waze-on-cluster` 均为 `active`）后再继续。
2. **操作端本地备份**：在本地创建 `pre-install-backup/`，拉回车机现行的（存在则拉回，不存在记录为首次安装）：
   - `/var/opt/carplay-dashboard/dashboard_cards.js`
   - `/etc/systemd/system/carplay-dashboard-cards.service`
   - `/var/opt/carplay-speed-hud/speed_hud.js`
   - `/etc/systemd/system/carplay-speed-hud.service`
3. **上传并复检语法**：
   - 将仓库 `components/` 下文件上传至车机 `/tmp/cards-pro-stage/`；
   - 执行 `/usr/bin/node -c /tmp/cards-pro-stage/dashboard_cards.js && /usr/bin/node -c /tmp/cards-pro-stage/speed_hud.js`。
4. **按需安装/热更新**：
   - **导航卡脚本**：创建 `/var/opt/carplay-dashboard/`（若不存在，`chmod 755`），写入 `dashboard_cards.js`（`chmod 644`）；
   - **车速层脚本**：创建 `/var/opt/carplay-speed-hud/`（若不存在，`chmod 755`），写入 `speed_hud.js` 与 `de_bmw_infotainment_vehicle_Vehicle2.json`（`chmod 644`；已内嵌字形包，无需额外字库文件）；
   - **服务文件（仅缺失或哈希变化时触碰 `/etc`）**：
     - `carplay-dashboard-cards.service`：车机已存在则跳过（保留原服务配置，走热更新）；车机不存在（首次安装）则需写入并 `systemctl enable carplay-dashboard-cards`；
     - `carplay-speed-hud.service`：比对 SHA256，一致则跳过；不存在或不同则需写入并 `systemctl enable carplay-speed-hud`；
     - 若上述任一服务需写入，在**单次短时 `/` 读写窗口内**完成写入（`chmod 644`）与 `systemctl enable`，完成后**立刻恢复 `/` 为 `ro` 并核验**；
   - **按需启停服务**（始终不碰 `cluster-render` 与 `waze-on-cluster`）：
     - 若有 `.service` 写入或变更，先执行 `systemctl daemon-reload`；
     - 若 `carplay-dashboard-cards` 为首次安装或当前非 `active`，执行 `systemctl start carplay-dashboard-cards`（已运行的升级场景直接热更新，无需重启）；
     - 若车速层有新增或更新，执行 `systemctl restart carplay-speed-hud`。
5. **可选（推荐）：底座日志迁 `/tmp` 护闪存**：
   - 询问用户是否将 `cluster-render.conf` 与 `waze-on-cluster.conf` 的 `log_file` 指向 `/tmp/`（下次自然休眠重启生效，**严禁重启两个底座**）。
6. **清理与验收**：
   - 删除 `/tmp/cards-pro-stage`；
   - 检查 4 个服务（`cluster-render`、`waze-on-cluster`、`carplay-dashboard-cards`、`carplay-speed-hud`）均为 `active` 且 `/` 挂载为 `ro`。

## 汇报模板
向用户汇报：① 已替换/跳过的文件与 SHA256；② 服务运行状态与 `/` 只读核验；③ 提醒用户**后续请勿在商店更新 `carplay-dashboard` 导航卡片组件**（若不慎更新覆盖，重跑本 Skill 即可 1 分钟无损恢复）；④ 注明本组件为 **Benn** 开源项目 `BMW-iD7-CarPlay-Cards-Pro`（GPL-3.0，`https://github.com/EMUHUME/BMW-iD7-CarPlay-Cards-Pro`）。

## 一键回滚
若出现任何异常：① 升级场景将本地 `pre-install-backup/` 对应文件写回车机原路径（`.service` 未改则不碰 `/etc`）；② 首次安装场景停止对应服务，在短时 `/` 读写窗口内 `systemctl disable` 并移除本次新增的 `.service` 后立刻恢复 `/` 为 `ro`；③ 若回滚了 `speed_hud.js` 则重启 `carplay-speed-hud` 并重新验证服务状态（全程不重启 `cluster-render` 与 `waze-on-cluster`）。
