# 多图转 PDF

将 JPG、PNG、WebP、BMP 图片和已有 PDF 按列表顺序合成一份 PDF，也可将一份 PDF 按页拆分、分组提取，或导出为 PNG、JPG 图片。可以整理报销票据、扫描件和长截图。

- [使用网页版](https://xhuozhong.github.io/tuye-pdf/)
- [下载 Windows x64 ZIP](https://github.com/xhuozhong/tuye-pdf/releases/latest/download/TuYePdf-win-x64.zip)
- [下载离线 HTML](https://github.com/xhuozhong/tuye-pdf/releases/latest/download/TuYePdf-offline.html)

## 使用方法

1. 选择或拖入图片与 PDF，也可粘贴截图。通过文件名自然排序、拖动序号或上下箭头调整文件顺序。
2. 点击左侧文件，在右侧查看和放大预览。图片可裁剪和旋转；PDF 可展开「选择要合并的页」，勾选当前页或输入如 `4,2-3`，按指定顺序加入。默认加入全部页。
3. 可撤销添加、删除、清空、排序、图片编辑和选页。底部填写文件名，再点「核对并导出」。核对成品页序、总页数和实际体积后确认保存或下载；展开「更多设置」可调整图片页面规格、画质或长图分页。
4. 生成前会检查文件。无法读取的文件可移除，或由用户选择跳过后继续。生成过程中可以取消。
5. 网页版下载 PDF，Windows 版会弹出保存对话框。取消保存或保存失败后，可用生成好的结果再次下载或重新选择保存位置。

文件在本机处理，无需上传。图片提供「均衡」「保留原图清晰度」「更小文件」模式，透明区域以白底导出。已有 PDF 的文字、矢量内容和页面尺寸保留，页面规格、画质、裁剪和长图分页设置作用于图片。

PDF 表单会使用已有外观生成固定的页面内容。不支持的表单和 XFA 会在预检中提示，可选择跳过。需要验证数字签名时，请使用对应的原 PDF。

## PDF 拆分与图片导出

1. 切换到「PDF 拆分 / 转图片」，选择一个 PDF。可逐页查看或放大预览。
2. 输出 PDF 时，可选「每页一个 PDF」「按页码分组」或「按选页提取为一个 PDF」。例如 `1-3; 4-6` 输出两份文件，组内可用 `1,3-5` 选页，也可换行分组。
3. 提取 PDF 或输出 PNG、JPG 时，可点选缩略图或输入页码。图片每页导出一张，支持 72、150 或 300 DPI，以白底渲染。
4. 多个结果自动打包为一个 ZIP；只有一个结果时直接保存该文件。生成中可取消，完成后可重试保存已生成的结果。

拆分 PDF 保留原页面尺寸、文字和图形。预览与图片导出将页面转为像素，不保留可选中文字。拆分为 PDF 时，涉及表单或签名域需要确认生成页面副本；表单内容固定显示，数字签名无法沿用到副本，原 PDF 请另行保留。加密、损坏和不支持的文件会提示错误。

单张导出画布最多为 33,554,432 像素，任一边最多 16,384 像素；超过时需降低 DPI 或调整原页面尺寸。一次导出的结果与 ZIP 受 512 MiB 上限限制，过大时请减少页数分批导出。程序不会自动降低所选清晰度。

## Windows 桌面版

Windows 版使用完整的便携文件夹。将 ZIP 中的所有文件解压到同一文件夹，再打开其中的 `TuYePdf.exe`。请连同配套 DLL 和 `app.html` 一起保留。选页核对版 v1.4.0 的 Windows 文件版本为 `1.4.0.0`。

应用适用于 64 位 Windows 10 或 Windows 11，需要 .NET Framework 4.6.2 或更高版本和更新的 Microsoft Edge WebView2 Runtime。若系统提示缺少 WebView2，可从微软下载。合并、拆分和图片导出均可离线处理，首次运行会在 `%LOCALAPPDATA%\TuYePdf\WebView2` 创建缓存目录。 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)

发行文件未做代码签名，Windows 可能提示未知发布者。此前收到 360 对经微信接收的同名工具文件的隔离反馈，隔离文件与 v1.0.0 发布文件的哈希对应关系、厂商复核结论仍待确认。Windows 版从 v1.1.0 起采用常规文件夹分发方式，当前版本的 360 检测结果仍待复核。

可在 [发行页面](https://github.com/xhuozhong/tuye-pdf/releases) 核对 ZIP 的 SHA-256。解压后的 `SHA256SUMS.txt` 记录包内文件的哈希。使用 PowerShell 计算本地 ZIP 哈希。

```powershell
Get-FileHash .\TuYePdf-win-x64.zip -Algorithm SHA256
```

## 从源码构建

在仓库根目录运行以下命令。`src/` 保存共享页面和 PDF 生成代码，`docs/index.html` 是 GitHub Pages 使用的页面。

```powershell
node .\src\build.cjs
```

这会生成 `docs/index.html` 和 `dist/TuYePdf-offline.html`。离线 HTML 可在浏览器中直接打开。

Windows 构建需 64 位 Windows、PowerShell、Node.js 和系统自带的 .NET Framework C# 编译器。

```powershell
powershell -NoProfile -File .\desktop\build.ps1
```

脚本从 NuGet 获取固定版本的 WebView2 SDK 并校验文件哈希，生成 `dist/TuYePdf-win-x64/` 和 `dist/TuYePdf-win-x64.zip`。也可用 `-SdkDir` 指定已解包的同版本 SDK。`desktop/Program.cs` 是桌面窗口和保存对话框的源代码。

文件夹内包含主程序、WebView2 的两个托管程序集和本机加载器、`app.html`、第三方声明和校验清单。主程序从同一目录加载这些文件，仅将固定的内部页面地址响应为 `app.html`，不映射整个安装目录。离线 PDF.js 模块、解析工作线程、CMap、字体、ICC 配置和解码器全部包含在页面中，转换不依赖 CDN。

PDF 拆分、页码解析和 ZIP 的自动检查无需安装额外包：

```powershell
node .\tests\pdf-split.cjs
```

## 验证范围

Chrome 网页版和 Edge 离线版已验证画质预设、裁剪、长图分页、生成取消、图片与 PDF 混合合并，以及取消或失败后使用同一结果更改文件名并再次保存。已检查窄屏布局、图片粘贴的模拟响应和异步请求中过期响应的处理。

转换引擎检查覆盖符合直嵌条件的 JPEG 原数据保留、EXIF 方向与手动旋转组合、带 ICC 配置图片的颜色回退处理、先裁剪后旋转、长图分页连续性和各画质模式的尺寸。混合 PDF 验证了原有可选中文字、矢量资源和页面尺寸，以及表单已有外观的固定显示和不支持表单的报错。

Windows 包已通过源码编译、SDK 组件哈希和包内文件校验。原生剪贴板 JSON 协议通过 23 项合成数据测试，保存适配器测试覆盖取消和失败后重试、缓存释放及实际保存名称。系统剪贴板、原生选图和保存对话框仍待手动走查。

v1.3 的 Chrome 与 Edge 离线渲染检查覆盖标准字体、中文 CMap、JPEG 2000、ICC 和 CMYK 页面，确认本地工作线程执行、无 HTTP(S) 资源请求，并检查 PNG/JPG 的页序、旋转尺寸、白底、72/150/300 DPI 元数据、取消处理和过大页面报错。浏览器界面检查覆盖分组拆分、ZIP、单文件保存、预览翻页、坏文件处理和窄屏布局。Windows 新版内部页面加载与多格式保存已通过编译和静态检查，仍需实际窗口走查。

v1.3.1 的 Chrome 和 Edge 离线检查覆盖双栏文件排序、图片裁剪与旋转、实际 PDF 翻页、320/390 像素宽度的底部保存栏，以及混合合并、缩略图选页、分组拆分和 PNG/JPG 导出的回归验证。Windows 便携包通过编译、包内校验及保存接口模拟测试，原生窗口仍待实机验证。

v1.3.2 修复 HTTPS 页面预览和导出 PDF 时的内置资源读取。标准字体、中文 CMap、ICC/CMYK 和 JPEG 2000 的预览及 PNG 输出已与离线基准逐字节比对。

v1.4.0 在 Chrome 和 Edge 中用实际文件检查了混合合并选页、PDF 页面尺寸与旋转、撤销、确认后保存、高分辨率放大预览和拆分导出。Windows 合并核对与重试通过保存接口模拟测试，原生窗口仍待实机验证。

## 第三方组件

PDF 合并与拆分使用 pdf-lib 1.17.1，按 MIT 许可提供。PDF 预览与图片导出使用 PDF.js 6.5.438，按 Apache-2.0 许可提供；随附字体、CMap、ICC 和解码器保留各自许可。PDF.js 官方 npm 归档经 SHA-512 校验，原始组件文件及 SHA-256 记录在 `third-party/pdfjs/manifest.json`，源码构建会校验这些文件。每份文档使用独立的离线解析工作线程，关闭文档后释放；不启用 PDF 文档脚本。Windows 版随附 Microsoft WebView2 SDK 1.0.3912.50 的必要组件。

应用内「组件许可」和包内 `THIRD-PARTY-NOTICES.txt` 提供各组件的许可原文。 [pdf-lib 许可](third-party/pdf-lib/LICENSE.txt) · [pdf-lib 依赖声明](third-party/pdf-lib/THIRD-PARTY-NOTICES.txt) · [PDF.js 及资源许可](third-party/pdfjs/THIRD-PARTY-NOTICES.txt) · [WebView2 许可](third-party/webview2/LICENSE.txt) · [WebView2 第三方声明](third-party/webview2/NOTICE.txt)
