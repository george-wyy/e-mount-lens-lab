# E 卡口镜头实验室 · E-mount Lens Lab

**在线体验：<https://lens.hcigeorge.com>**

买镜头之前，规格表上的「24-70mm F2.8」到底意味着什么？这个网站把它变成能看、能拖的东西：
光线怎么穿过镜片、光圈开大背景会糊成什么样、换一台机身画面会裁掉多少。

> 非索尼官方项目，个人学习用。产品名称与商标归 Sony Group Corporation 所有。

![镜头库](docs/screens/catalog.png)

## 三个页面

- **镜头库**：66 支原厂 FE 镜头（含 4 件转换器）的规格和焦段分布图；18 台 E 卡口机身（ZV / α / Cinema Line），可设为当前机身。
- **光学台**：23 支有公开专利处方的镜头，三维镜片 + 逐面光线追迹（球面/非球面、色散、口径蚀）。
  默认「讲解模式」按焦距、光圈、对焦、虚化、镜片五个问题一步步看；「专业模式」开放全部参数。
- **拍摄棚**：真人模型 + 客厅布景，按当前机身的传感器取景。视角由焦距和传感器尺寸决定，虚化按薄透镜弥散圆逐像素计算；
  附七节小课（光圈、焦距、压缩感、距离、等效曝光、防抖裁切、换机身）。

右上角「机身」下拉框对三个页面同时生效。

![光学台](docs/screens/bench.png)
![拍摄棚](docs/screens/studio.png)

## 本地运行

```bash
npm install
npm run dev        # http://localhost:5199
npm run verify     # 用专利标称焦距/F 值校验光线追迹引擎
```

纯静态站点（Vite + Three.js），没有后端。

## 已知局限

- 专利实施例不等于量产镜头。70-200 GM 一代、20-70 G 长焦端等几支的非球面数据在全开光圈边缘不收敛，界面会提示。
- 变焦/对焦中间位置由专利给出的 2–3 个状态插值，不是真实凸轮曲线。
- 拍摄棚用薄透镜模型：不含呼吸效应、像差、运动模糊。噪点按传感器面积和像素大小估算，不是实测。
- 43 支镜头没有公开整理的处方，只能在拍摄棚按焦距/光圈仿真。

## 数据与致谢

| 内容 | 来源 |
|---|---|
| 镜头清单起点 | 小红书《索尼全画幅镜头全图鉴》，作者 @无恙ヾ |
| 镜头与机身规格（`research/*.json`） | 索尼官网规格页、Help Guide、Wikipedia E 卡口镜头列表；与原清单不符处见各条 `notes` |
| 光学处方（`src/data/prescriptions.json`） | 各镜头对应的公开专利实施例（每条记录写明专利号）。数值整理参考了 Bill Claff 的 [PhotonsToPhotos Optical Bench](https://www.photonstophotos.net/GeneralTopics/Lenses/OpticalBench/OpticalBenchHub.htm)，感谢他多年的整理工作 |
| 产品图 | 网页运行时直接引用索尼官网图片，本仓库不包含 |
| 人物模型 | [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox)，MIT |
| 家具、贴图、HDRI | [Poly Haven](https://polyhaven.com)，CC0 |

代码以 MIT 协议发布（见 `LICENSE`）；第三方素材和数据沿用各自的条款，见 `public/models/LICENSES.md`。

---

### English

An interactive explainer for Sony E-mount full-frame lenses: a spec catalog of 66 FE lenses and 18 bodies,
a 3D optical bench that ray-traces 23 lenses from their published patent examples, and a virtual studio that
simulates field of view, depth of field and background blur for any lens/body pair. Static site (Vite + Three.js).
Unofficial fan project, not affiliated with Sony. UI is in Chinese.
