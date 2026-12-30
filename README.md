# 分印 · FenYin

把一份 PDF 拆成黑白机和彩色机可以依次打印的文件。应用根据两台机器的进出纸方向和单双面能力安排页序，必要时加入空白占位页。用户按步骤整叠传纸，无需逐张调整顺序。

**直接体验**　用桌面 Chrome 打开 `docs/index.html`，点击“试用示例”。上线后也能从页面底部下载离线版。校准打印机和设置套印留白的方法见 [打印指南](PRINTING.md)。

- **原稿留在浏览器里**。PDF 解析、颜色检测和文件生成均在本机完成。站点不依赖 CDN、远程字体、后端服务或 Docker。
- **识别并复核**。可以查看黑白页、彩色页、套印页和空白页，手动修正分类，或单独提取某类原页。
- **整块套印**。默认净空为 6 mm。用互补裁切路径分区，保留原始文字、矢量和图像流。缺少安全留白时使用整页彩色。
- **逐页编辑套印框**。点击任意缩略图，在页面上拖出新框，拖动框内区域移动，拖动边角缩放。支持毫米输入、键盘微调、撤销和恢复自动分区。保存前会检查两遍印迹之间的最小留白。
- **按打印外观分配批注**。忽略无打印痕迹的链接和透明批注。可见批注跟随所在区域，只在一份套印文件中保留。调整框后会重新判断批注的归属。
- **按遍打印**。下载包包含按顺序编号的 PDF、装纸说明及 CSV 页序表。请关闭驱动的逆序和跳过空白页功能，先校准两台机器。

## 发布到 GitHub Pages

可将仓库命名为 `fenyin` 或其他名称。项目页不依赖固定域名、用户名或根路径。**两种发布方式任选其一。**

### 直接从分支发布

适合直接使用仓库内的成品页面。

1. 将本仓库推送到 GitHub，确认 `docs/index.html` 位于仓库内的对应路径。
2. 打开 **Settings → Pages → Build and deployment**，将 **Source** 设为 **Deploy from a branch**。
3. 选择 **main** 和 **/docs**，点击 **Save**。
4. 部署完成后从 **Settings → Pages → Visit site** 进入。常规项目地址形如 `https://你的用户名.github.io/仓库名/`。

仅通过网页上传时，可以直接把 `docs/index.html` 单独上传到一个空仓库的根目录，改选 **main / (root)**。这种做法只发布应用页面。保留源码和自动化流程时，请使用完整仓库。

### 使用 GitHub Actions 自动构建

适合持续修改源码。流程见 [pages.yml](.github/workflows/pages.yml)。

1. 将完整仓库推送到 GitHub，保留 `.github/workflows/pages.yml`。
2. 在 **Settings → Pages** 中将 **Source** 设为 **GitHub Actions**。
3. 打开 **Actions → FenYin Pages → Run workflow**，选择默认分支并运行一次。后续推送到默认分支 `main` 或 `master` 会自动构建发布。
4. 在成功的 `deploy` 任务中打开站点地址。若首次推送时尚未开启 Pages，构建会通过并跳过部署，启用后再手动运行即可。

工作流直接使用仓库中的离线依赖构建和测试，发布目录 `_site/` 仅含一份 HTML。拉取请求只做构建和测试。选择从分支发布时，工作流会跳过自定义部署，以免两个任务重复发布。无需提供个人访问令牌。

### 将本地仓库推送到 GitHub

先在 GitHub 创建空仓库，避免初始化 README 或其他文件。以下命令在本地仓库根目录执行，请将 `YOUR_NAME` 和 `fenyin` 替换为实际的用户名和仓库名。

```sh
git remote add origin https://github.com/YOUR_NAME/fenyin.git
git push -u origin main
```

如果使用的是不含 Git 历史的源码副本，请先在项目根目录执行以下命令，再添加远端并推送。

```sh
git init -b main
git add .github .gitattributes .gitignore README.md PRINTING.md THIRD_PARTY_LICENSES.txt build.cjs package.json src vendor tests docs
git commit -m "Add FenYin PDF print planner and GitHub Pages site"
```

GitHub Pages 上的站点可能公开可见。仓库和发布目录中都不要放待打印原稿、客户资料或访问凭据。可查阅 GitHub 官方的[发布来源设置](https://docs.github.com/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)和[自定义部署工作流](https://docs.github.com/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)。

## 开发与验证

建议使用 Node.js 24。编辑 `src/` 中的源码，`src/index.html` 是模板。构建脚本从 `vendor/dependencies.json` 读取 PDF.js、pdf-lib、WASM、字体、色彩配置及字符映射。

| 操作 | 命令 |
| --- | --- |
| 离线构建分支发布版及本地单文件 | `node build.cjs` |
| 构建工作流使用的纯静态目录 | `node build.cjs --pages` |
| 运行不依赖 npm 安装的核心测试 | `node --test tests/planner.test.cjs tests/regions.test.cjs tests/box-geometry.test.cjs tests/manual.test.cjs tests/site.test.cjs` |
| 安装开发和完整测试依赖 | `npm install` |
| 包含 PDF 输出在内的完整单元测试 | `npm test` |
| 离线文件浏览器测试 | `npm run browser` |
| 批注分区、原始外观及套印合成测试 | `npm run test:annotations` |
| 手动套印框、留白校验及输出合成测试 | `npm run test:manual` |
| 项目子路径及离线版下载测试 | `npm run test:pages` |
| 从指定版本的 npm 包重建依赖缓存 | `npm run repack` |

分支发布时，改动源码后应将重建的 `docs/index.html` 一起提交。Actions 会从源码独立生成站点，更新分支副本可使两种发布方式保持一致。测试脚本会在 `work/` 下生成临时文件，Git 已忽略该目录。

完整浏览器测试使用 Chrome。可选设置环境变量 `STRESS=1` 覆盖 72 MiB 图像文档。安装 Poppler 并将 `pdftoppm` 加入 PATH 后，可运行打印副本的独立像素对照测试。兼容受限网络环境的子路径测试在回环访问被系统拒绝时，通过 Playwright 模拟相同的 HTTP 路径响应。

批注测试会在内存中生成 16 页 PDF，覆盖透明外观、可见链接、静态表单、旋转和偏移裁切框等情形。装有 Poppler 时还会逐像素检查合成结果和两遍墨迹是否有交叠。设置环境变量 `HIRES=1` 可将该测试的分析和合成对照精度提高到 300 dpi。

手动编辑测试覆盖逐页增删、移动、缩放、撤销、换页、重新识别与导出，核对手动框位置、原始内容流和批注所在的打印副本。设置 `TOUCH=1` 可在手机尺寸视口用触控事件运行同一套测试。

[第三方许可](THIRD_PARTY_LICENSES.txt)也可从应用页脚查看。若替换 PDF.js 版本，请同步检查 `build.cjs` 的 Worker 入口、`src/neutral-ink.js` 的纯黑识别、`src/annotation-metadata.js` 的原始坐标和 `src/annotations.js` 的打印指令观察逻辑，并重新运行浏览器测试。
