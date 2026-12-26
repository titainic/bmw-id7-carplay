#!/bin/bash
# BMW iDrive 7 融合版仪表一键部署脚本 (Cockpit+ 0.10.11 基于 v0.10.5 + CarPlay-Cards-Pro 1.5.5 基于 v1.5.0 Plan B+)
set -e

BASE="$(cd "$(dirname "$0")" && pwd)"
ART="$BASE/artifacts"
KEY="${BMW_SSH_KEY:-$1}"
CAR_IP="${BMW_CAR_IP:-169.254.59.100}"

if [ -z "$KEY" ] || [ ! -f "$KEY" ]; then
  echo "用法: BMW_SSH_KEY=/path/to/id_rsa ./deploy-20261217.sh"
  echo "  或: ./deploy-20261217.sh /path/to/id_rsa"
  exit 1
fi

LOCAL_IP=$(ifconfig | awk '/inet 169\.254\./{print $2; exit}')
if [ -z "$LOCAL_IP" ]; then
  echo "❌ 未检测到 Mac ENET 链路本地地址 (169.254.x.x)，请先插好 ENET 网线。"
  exit 1
fi
echo "✅ 检测到本机 ENET 地址: $LOCAL_IP -> 连接车机 $CAR_IP"

SSH_OPTS=(-b "$LOCAL_IP" -i "$KEY" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=8)
SCP_OPTS=(-o BindAddress="$LOCAL_IP" -i "$KEY" -o BatchMode=yes -o StrictHostKeyChecking=no)

echo "=== 1. 上传 5 个融合版安装包到车机 /var/opt/mgu-staging-20261225 ==="
ssh "${SSH_OPTS[@]}" "root@$CAR_IP" 'rm -rf /var/opt/mgu-staging-20261225 && mkdir -p /var/opt/mgu-staging-20261225'
scp "${SCP_OPTS[@]}" \
  "$ART/cluster-render@2.9.12.tgz" \
  "$ART/waze-on-cluster@2.9.15.tgz" \
  "$ART/cockpit-fullview@1.2.24.tgz" \
  "$ART/carplay-cards-pro@1.5.5.tgz" \
  "$ART/id7_cockpit_plus@0.10.11.tgz" \
  "root@$CAR_IP:/var/opt/mgu-staging-20261225/"

echo "=== 2. mgu-deploy 只读预检 ==="
ssh "${SSH_OPTS[@]}" "root@$CAR_IP" '
/var/opt/mgu-deploy/mgu-deploy.sh check \
  --artifact /var/opt/mgu-staging-20261225/cluster-render@2.9.12.tgz \
  --artifact /var/opt/mgu-staging-20261225/waze-on-cluster@2.9.15.tgz \
  --artifact /var/opt/mgu-staging-20261225/cockpit-fullview@1.2.24.tgz \
  --artifact /var/opt/mgu-staging-20261225/carplay-cards-pro@1.5.5.tgz \
  --artifact /var/opt/mgu-staging-20261225/id7_cockpit_plus@0.10.11.tgz
'

echo "=== 3. 安装前同步配置、清理旧冲突服务与 /dev/shm 权限，随后执行 mgu-deploy 安装 ==="
ssh "${SSH_OPTS[@]}" "root@$CAR_IP" '
set -e

OAP_UID=$(/usr/bin/node -e '\''
var fs = require("fs"), uid = 12222;
try {
  var st = JSON.parse(fs.readFileSync("/var/opt/mgu-deploy/state.json", "utf8"));
  if (st && st.apps && st.apps.id7_cockpit_plus && st.apps.id7_cockpit_plus.uid) uid = st.apps.id7_cockpit_plus.uid;
} catch (e) {}
process.stdout.write(String(uid));
'\'')
echo "检测到 id7_cockpit_plus UID=$OAP_UID"

# 1) 在 mgu-deploy 重启 id7_cockpit_plus 之前先同步配置，确保新进程直接加载最新参数且不被旧内存覆盖
/usr/bin/node -e '\''
var fs = require("fs");
var uid = process.argv[1] || "12222";
var dataDir = "/var/opt/public/oap/oap_" + uid + "/data";
function applyCustomDefaults(obj) {
  if (!obj || typeof obj !== "object") return;
  obj.displayTarget = "cluster";
  obj.uiLanguage = "zh-CN";
  obj.mapHostMode = "fullview_dials";
  obj.mapBezelFeather = "standard";
  obj.mapBezelFeatherCustomPx = 52;
  obj.turnCardNudgeY = 0;
  obj.etaPillNudgeY = 0;
  obj.clusterCidLaneNudgeY = 0;
  obj.widgetNavCards = true;
  obj.instFuelBar = true;
  obj.widgetMVitals = true;
  if (!obj.mVitalsPreset) obj.mVitalsPreset = "320li_oem";
  obj.cidJunctionCluster = false;
}
var p = dataDir + "/settings.json";
if (fs.existsSync(p)) {
  var s = JSON.parse(fs.readFileSync(p, "utf8"));
  applyCustomDefaults(s);
  fs.writeFileSync(p + ".tmp", JSON.stringify(s, null, 1) + "\n", "utf8");
  fs.renameSync(p + ".tmp", p);
}
var dp = dataDir + "/driver_profiles.json";
if (fs.existsSync(dp)) {
  var d = JSON.parse(fs.readFileSync(dp, "utf8"));
  if (d && typeof d === "object") {
    if (d.shared) applyCustomDefaults(d.shared);
    if (d.profiles && typeof d.profiles === "object") {
      Object.keys(d.profiles).forEach(function (k) {
        if (d.profiles[k] && d.profiles[k].values) applyCustomDefaults(d.profiles[k].values);
      });
    }
    fs.writeFileSync(dp + ".tmp", JSON.stringify(d, null, 2) + "\n", "utf8");
    fs.renameSync(dp + ".tmp", dp);
  }
}
'\'' "$OAP_UID"
chown -R "${OAP_UID}:${OAP_UID}" "/var/opt/public/oap/oap_${OAP_UID}/data/settings.json" "/var/opt/public/oap/oap_${OAP_UID}/data/driver_profiles.json" 2>/dev/null || true
chmod 660 "/var/opt/public/oap/oap_${OAP_UID}/data/settings.json" "/var/opt/public/oap/oap_${OAP_UID}/data/driver_profiles.json" 2>/dev/null || true

# 2) 清理旧 /dev/shm 控制文件（防止 1777 sticky bit 下不同属主阻断 rename）与可能残留的冲突测速服务
rm -f /dev/shm/carplay-cards-pro-ctrl.json* /dev/shm/carplay-cards-pro.active* 2>/dev/null || true
systemctl stop carplay-cards-pro-speed.service 2>/dev/null || true
if systemctl is-enabled --quiet carplay-cards-pro-speed.service 2>/dev/null; then
  mount -o remount,rw /
  systemctl disable carplay-cards-pro-speed.service || true
  mount -o remount,ro /
fi

# 3) 正式通过 mgu-deploy 安装 5 个组件（会自动以新配置重启各服务）
/var/opt/mgu-deploy/mgu-deploy.sh install --yes \
  --artifact /var/opt/mgu-staging-20261225/cluster-render@2.9.12.tgz \
  --artifact /var/opt/mgu-staging-20261225/waze-on-cluster@2.9.15.tgz \
  --artifact /var/opt/mgu-staging-20261225/cockpit-fullview@1.2.24.tgz \
  --artifact /var/opt/mgu-staging-20261225/carplay-cards-pro@1.5.5.tgz \
  --artifact /var/opt/mgu-staging-20261225/id7_cockpit_plus@0.10.11.tgz

rm -rf /var/opt/mgu-staging-20261225

# 4) 重新读取安装后的最终 OAP_UID 并对全部核心 JS 做车机原机 Node 8.16.2 语法校验
OAP_UID=$(/usr/bin/node -e '\''
var fs = require("fs"), uid = 12222;
try {
  var st = JSON.parse(fs.readFileSync("/var/opt/mgu-deploy/state.json", "utf8"));
  if (st && st.apps && st.apps.id7_cockpit_plus && st.apps.id7_cockpit_plus.uid) uid = st.apps.id7_cockpit_plus.uid;
} catch (e) {}
process.stdout.write(String(uid));
'\'')
for jf in app.js overlay_renderer.js media_tracker.js cockpit_menu.js efficiency.js signals.js; do
  /usr/bin/node --check "/var/opt/public/oap/oap_${OAP_UID}/source/javascript/${jf}"
done
/usr/bin/node --check /var/opt/carplay-cards-pro/current/dashboard_cards.js

echo "=== 4. 服务状态与权限校验 ==="
for u in cluster-render.service waze-on-cluster.service cockpit-cid-vision.service carplay-cards-pro-nav.service carplay-cards-pro-speed.service; do
  printf "%-36s active=%s\n" "$u" "$(systemctl is-active "$u" 2>/dev/null || echo inactive)"
done
ls -l /dev/shm/carplay-cards-pro* 2>/dev/null || true
echo "root mount: $(grep " / " /proc/mounts | head -n 1)"
echo "✅ 全部部署完成！请长按中控音量旋钮约 30 秒重启一次车机，让 waze-on-cluster 2.9.15 与 cockpit-fullview 1.2.24 完全生效。"
'
