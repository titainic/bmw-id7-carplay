# BMW iDrive 7 CarPlay 全屏仪表融合版

基于以下两个 GPL-3.0 开源项目深度融合与实车调优（纯液晶仪表、无 HUD、简体中文）：

- 上游底座：[Hyperionism/idrive7-cockpit-plus-test](https://github.com/Hyperionism/idrive7-cockpit-plus-test)（`v0.9.44` + `cockpit-fullview 1.2.11` + `waze-on-cluster 2.9.12`，保留稳定磁盘字库）
- 上游卡片：[EMUHUME/BMW-iD7-CarPlay-Cards-Pro](https://github.com/EMUHUME/BMW-iD7-CarPlay-Cards-Pro)（`v1.4.0`）

## 核心特性

1. **全屏 CarPlay 地图（KOMBI4 SDF 透明羽化）**：锁定全屏地图模式（`fullview_dials`），已移除中央小地图模式；无 HUD（`displayTarget: "cluster"`）。
2. **高德 2D/3D 实景路口图 + 宝马原厂 3D 车道条 + 省 10MB+ 内存字库**：
   - 继承 `v0.9.41` 磁盘按需读取中文字库（Disk-Backed TTF）与 CarPlay 侧边栏防误识别守卫；
   - 遇到匝道/复杂路口时，右侧自动弹出无边框 2D/3D 实景路口放大图并自动让位 `CarPlay-Cards-Pro`（零重叠），过完路口或单按 `BC` 自动恢复；
   - 底部原厂 3D 车道条防闪烁保活，胶囊车道条上移至 `y=492` 避让 `y=558` ETA 胶囊。
3. **单按 `BC` 键 6 页轮播**：
   1. **高德/百度右侧贴图（曜石黑液态金属边框 + iOS 26 液态玻璃宽卡适配） + 26px 斜切浮标跟随瞬时油耗 + 右侧百公里平均油耗**
   2. **透明 1:1 `M 性能监控`（涡轮增压 `bar` / 实时功率 `kW` / 实时扭矩 `Nm`，已避让转速 5 与表圈）**
   3. **媒体播放**
   4. **行程数据**
   5. **透明 1:1 `M Vitals` 四轮胎压**
   6. **关闭右侧**
4. **顶部居中简略导航联动**：切到第 2~6 页时，只要正在导航即 0 延迟在顶部居中显示简略转向卡 + 底部 ETA。

## 目录说明

- `idrive7-cockpit-plus/`：融合版 Cockpit+ 源码（`0.9.45`）
- `BMW-iD7-CarPlay-Cards-Pro/`：融合版导航贴图源码（`1.4.1`，已适配 iOS 26、自动路由 `panel`、禁用冲突测速服务）
- `artifacts/`：已通过 Node 8.16.2 语法校验的 5 个 `mgu-deploy` 安装包
- `deploy-20261217.sh`：ENET 一键预检、自动备份与部署脚本

## 一键部署（需已安装 `idryve7-8-ssh-root`、`mgu-store`、`mgu-deploy`）

```bash
./deploy-20261217.sh /path/to/your/id_rsa
```

部署完成后长按中控音量旋钮约 30 秒重启一次车机生效。

## 开源协议

本项目遵循 **GPL-3.0-only / GPL-3.0-or-later** 开源协议，保留全部上游作者版权与许可证声明。
