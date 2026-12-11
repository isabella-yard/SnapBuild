# 秒筑（SnapBuild）

面向 **SketchUp 2027 Pro** 的纯本地 **0 Token** CAD 参数化户型建模插件。上传 `.dxf` / `.dwg` 平面图，内置离线 Three.js 实时预览并自动测算建筑面积与套内面积，支持全局参数调整、单体门窗覆盖、普通窗 / 落地窗 / 飘窗三窗型混搭、黑线框跟鼠落位与选中组件原地回溯修改。

## 核心特性

- **纯本地 0 Token · 断网可用**：内置离线 `three.min.js`，几何拓扑识别与三维建模 100% 本地确定性计算，零 API 账单。
- **双格式免第三方依赖**：原生直读 `.dxf`（兼容 GBK / UTF-8 图层与图块），`.dwg` 借道 SketchUp 原生导入器在临时事务无痕提取二维线段后回滚，无需安装 AutoCAD 或 ODA 转换器。
- **一体无缝流形整墙**：直接追踪闭合墙体二维多边形，通过 SketchUp Pro 原生 `Solid Union / Subtract` 实心合体并掏洞，彻底消除转角交叉、丁字细缝与门窗上下竖向分界线。
- **精准门窗定向**：平开门采用「铰链 H 剔除门扇打开位 L 得到关门框位 S」矢量定律，配合墙垛实测墙厚对齐，杜绝门洞歪贴旁墙。
- **家装三窗型同户型混搭**：点击预览中任意一扇窗即可一键切换 **普通窗 / 落地窗 / 飘窗**（支持飘窗深、朝向翻转、25mm 让槽无重面石材台板）。
- **选中回溯原地编辑**：自动创建 `墙体 / 地面 / 天花 / 门 / 窗` 5 个语义标记，写入组件属性字典，在 SketchUp 中重新选中户型即可原地修改参数且位置零偏移。

## 目录结构

```text
src/
├── snapbuild.rb              # SketchUp Extension 注册入口 (v0.3.1)
└── snapbuild/
    ├── main.rb               # 工具栏、菜单、开发热重载与选中监听
    ├── dialog.rb             # UI::HtmlDialog 与 JS/Ruby 双向 RPC
    ├── cad_bridge.rb         # DXF Base64 读取与 DWG 原生借道提取
    ├── builder.rb            # 实心并集掏洞整墙、三窗型与 5 标记生成
    ├── place_tool.rb         # 自定义黑线框跟鼠放置 Tool
    ├── assets/               # 工具栏矢量图标与内置标准测试户型
    └── ui/                   # 极简双栏面板、CAD 拓扑引擎与离线 Three.js 预览
samples/
└── test_house.dxf            # 标准三居室测试样图（可直接用于体验与验收）
scripts/
├── gen_sample_dxf.js         # 标准测试户型生成器
└── pack_rbz.ps1              # 一键打包为 SketchUp 标准 .rbz 安装包
tests/
└── test_topology.js          # 自动化拓扑与面积精度回归单测
```

## 快速安装与使用

1. **安装插件**：从 Releases 下载最新 `SnapBuild_v0.3.1.rbz`（或在本地运行 `powershell -ExecutionPolicy Bypass -File scripts/pack_rbz.ps1` 自行打包），在 SketchUp 2027 中打开 `窗口 → 扩展程序管理器 → 安装扩展程序`。
2. **打开面板**：点击工具栏上的 **「秒筑 · 参数建模」** 图标（或菜单 `扩展程序 → 秒筑 SnapBuild`）。
3. **上传并调参**：点「加载内置测试户型快速体验」或上传自己的 `.dxf / .dwg`，拖动左侧 5 项滑块实时调高，点击三维预览中的门窗可单独改高度或切换普通窗 / 落地窗 / 飘窗。
4. **载入与回溯**：按 `Ctrl+Enter` 或点「载入」，在 SU 模型中左键落位；隐藏 `天花` 标记即可俯视室内；再次单击选中户型组件即可回溯修改并原地更新。

## 开发与测试

```powershell
# 运行拓扑识别与面积测算回归测试
node tests/test_topology.js

# 打包 .rbz 安装包
powershell -ExecutionPolicy Bypass -File scripts/pack_rbz.ps1
```

## License

MIT License
