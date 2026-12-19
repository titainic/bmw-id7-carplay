#!/bin/bash
# BMW iDrive 7 融合版仪表一键部署脚本 (v0.9.42: 高德2D/3D实景路口图 + 原厂3D车道条 + 省10MB内存字库 + 浮标瞬时油耗 + M性能监控 + iOS26高德贴图)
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

echo "=== 1. 上传 5 个融合版安装包到车机 /var/opt/mgu-staging-20261217 ==="
ssh "${SSH_OPTS[@]}" "root@$CAR_IP" 'mkdir -p /var/opt/mgu-staging-20261217'
scp "${SCP_OPTS[@]}" \
  "$ART/cluster-render@2.9.12.tgz" \
  "$ART/waze-on-cluster@2.9.12.tgz" \
  "$ART/cockpit-fullview@1.2.11.tgz" \
  "$ART/carplay-cards-pro@1.4.1.tgz" \
  "$ART/id7_cockpit_plus@0.9.45.tgz" \
  "root@$CAR_IP:/var/opt/mgu-staging-20261217/"

echo "=== 2. mgu-deploy 只读预检 ==="
ssh "${SSH_OPTS[@]}" "root@$CAR_IP" '
/var/opt/mgu-deploy/mgu-deploy.sh check \
  --artifact /var/opt/mgu-staging-20261217/cluster-render@2.9.12.tgz \
  --artifact /var/opt/mgu-staging-20261217/waze-on-cluster@2.9.12.tgz \
  --artifact /var/opt/mgu-staging-20261217/cockpit-fullview@1.2.11.tgz \
  --artifact /var/opt/mgu-staging-20261217/carplay-cards-pro@1.4.1.tgz \
  --artifact /var/opt/mgu-staging-20261217/id7_cockpit_plus@0.9.45.tgz
'

echo "=== 3. mgu-deploy 正式安装与配置同步 ==="
ssh "${SSH_OPTS[@]}" "root@$CAR_IP" '
set -e
/var/opt/mgu-deploy/mgu-deploy.sh install --yes \
  --artifact /var/opt/mgu-staging-20261217/cluster-render@2.9.12.tgz \
  --artifact /var/opt/mgu-staging-20261217/waze-on-cluster@2.9.12.tgz \
  --artifact /var/opt/mgu-staging-20261217/cockpit-fullview@1.2.11.tgz \
  --artifact /var/opt/mgu-staging-20261217/carplay-cards-pro@1.4.1.tgz \
  --artifact /var/opt/mgu-staging-20261217/id7_cockpit_plus@0.9.45.tgz

/usr/bin/node --check /var/opt/public/oap/oap_12222/source/javascript/overlay_renderer.js
/usr/bin/node --check /var/opt/public/oap/oap_12222/source/javascript/media_tracker.js
/usr/bin/node --check /var/opt/carplay-cards-pro/current/dashboard_cards.js

/usr/bin/node -e '\''
var fs = require("fs");
var p = "/var/opt/public/oap/oap_12222/data/settings.json";
var s = JSON.parse(fs.readFileSync(p, "utf8"));
s.displayTarget = "cluster";
s.uiLanguage = "zh-CN";
s.mapHostMode = "fullview_dials";
s.widgetNavCards = true;
s.instFuelBar = true;
s.widgetMVitals = true;
s.cidJunctionCluster = true;
fs.writeFileSync(p + ".tmp", JSON.stringify(s, null, 1) + "\n", "utf8");
fs.renameSync(p + ".tmp", p);
'\''
chown 12222:12222 /var/opt/public/oap/oap_12222/data/settings.json
chmod 660 /var/opt/public/oap/oap_12222/data/settings.json

echo "=== 4. 服务状态校验 ==="
for u in cluster-render.service waze-on-cluster.service carplay-cards-pro-nav.service; do
  printf "%-34s active=%s\n" "$u" "$(systemctl is-active "$u" 2>/dev/null || echo inactive)"
done
echo "root mount: $(grep " / " /proc/mounts | head -n 1)"
echo "✅ 全部部署完成！请长按中控音量旋钮约 30 秒重启一次车机，让 waze-on-cluster 2.9.11 与 cockpit-fullview 1.2.8 完全生效。"
'
