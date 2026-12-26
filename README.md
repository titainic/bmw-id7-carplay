# BMW iDrive 7 CarPlay 全屏仪表融合版

基于以下两个 GPL-3.0 开源项目深度融合与实车调优（纯液晶仪表、无 HUD、简体中文）：

- 上游底座：[Hyperionism/idrive7-cockpit-plus-test](https://github.com/Hyperionism/idrive7-cockpit-plus-test)（`v0.10.5` + `cockpit-fullview 1.2.24` + `waze-on-cluster 2.9.15` + `cluster-render 2.9.12`）
- 上游卡片：[EMUHUME/BMW-iD7-CarPlay-Cards-Pro](https://github.com/EMUHUME/BMW-iD7-CarPlay-Cards-Pro)（`v1.5.0`）

## 核心特性

1. **全屏 CarPlay 地图（KOMBI4 SDF 透明羽化）**：锁定全屏地图模式（`fullview_dials`），已移除中央小地图模式；无 HUD（`displayTarget: "cluster"`）。
2. **方案 B+ 高清大路口图（2D/3D/实景）+ 底部透明车道条 + 省 10MB+ 内存字库**：
   - 继承磁盘按需读取中文字库（Disk-Backed TTF）与 CarPlay 侧边栏防误识别守卫；
   - **方案 B+ 高清大路口卡（`CarPlay-Cards-Pro 1.5.5`）**：在「导航卡 + 瞬时油耗」BC 页遇到高速分叉/复杂路口时，右侧自动无缝展开为 **`360×262`** 高清一体化大路口卡（顶部转向文字 + 中间圆角 2D/3D/实景路口图 + 底部内嵌车道条，兼容 iOS 26/27 液态玻璃宽卡、亮蓝进度条顶栏、深海蓝顶栏、浅底顶栏及顶部控制栏下移态），底边距下方 `y=486` 瞬时油耗条保留 `20px` 安全空隙，**瞬时油耗全程不隐藏**；过完路口自动缩回常规转向卡；
   - 底部居中透明车道条（`312x72`，`y=506`）在所有 BC 页常驻，避让 `y=586` ETA 胶囊；如需体验 `Cockpit+` 原版全 BC 页弹出路口图，亦可在车机菜单随时重新开启 `cidJunctionCluster`。
3. **单按 `BC` 键 6 页轮播**：
   1. **高德/百度右侧贴图（曜石黑液态金属边框 + iOS 26/27 宽卡与方案 B+ 大路口图适配 + 宝马深色原生菜单防误判） + 25FPS 线性临界阻尼 26px 斜切浮标跟随瞬时油耗 + 右侧百公里平均油耗**
   2. **透明 1:1 `M 性能监控`（默认标定 2022 款 320Li 原厂运动仪表上限 `1.0 bar / 160 kW / 320 Nm`，车机菜单支持切换 `1.0 bar / 120 kW / 250 Nm` 满格档及 `325Li / 330Li` 档）**
   3. **媒体播放**
   4. **行程数据**
   5. **透明 1:1 `M Vitals` 四轮胎压**
   6. **关闭右侧**
4. **顶部居中简略导航联动**：切到第 2~6 页时，只要正在导航即 0 延迟在顶部居中显示简略转向卡 + 底部对齐 ETA（`y=586`）。

## 目录说明

- `idrive7-cockpit-plus/`：融合版 Cockpit+ 源码（`0.10.11`，基于上游 `v0.10.5`）
- `BMW-iD7-CarPlay-Cards-Pro/`：融合版导航贴图源码（`1.5.5`，基于上游 `v1.5.0`，新增方案 B+ iOS 26/27 全屏高清大路口图、亮蓝进度条顶栏兼容、顶部控制栏下移态、原生菜单防误判、低 CPU 抓屏、静止帧心跳保活、优雅退出防 `ERROR_RESET`、禁用冲突测速服务）
- `artifacts/`：已通过车机原机 Node 8.16.2 语法校验的 5 个 `mgu-deploy` 安装包（`id7_cockpit_plus@0.10.11`、`carplay-cards-pro@1.5.5`、`cockpit-fullview@1.2.24`、`waze-on-cluster@2.9.15`、`cluster-render@2.9.12`）
- `deploy-20261217.sh`：ENET 一键预检、自动备份与部署脚本

## 一键部署（需已安装 `idryve7-8-ssh-root`、`mgu-store`、`mgu-deploy`）

```bash
./deploy-20261217.sh /path/to/your/id_rsa
```

部署完成后长按中控音量旋钮约 30 秒重启一次车机生效。

## 开源协议

本项目遵循 **GPL-3.0-only / GPL-3.0-or-later** 开源协议，保留全部上游作者版权与许可证声明。
