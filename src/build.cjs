const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const readSource = file => fs.readFileSync(path.join(__dirname, file), 'utf8').replace(/\r\n?/g, '\n');
const template = readSource('image-to-pdf.html');
const engine = readSource('pdf-engine.js').trimEnd();
const mergePreview = readSource('merge-preview.js').trimEnd();
const mergePagePicker = readSource('merge-page-picker.js').trimEnd();
const previewZoom = readSource('preview-zoom.js').trimEnd();
const previewZoomStyles = readSource('preview-zoom.css').trimEnd();
const pdfLibrary = fs.readFileSync(path.join(root, 'third-party', 'pdf-lib', 'pdf-lib.min.js'), 'utf8');
const splitEngine = readSource('pdf-split-engine.js');
const splitUi = readSource('pdf-split-ui.js');
const splitStyles = readSource('pdf-split.css');
const splitPanel = readSource('pdf-split-panel.html');
const renderer = readSource('pdf-renderer.js');
const appIcon = 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'tuye-icon.png')).toString('base64');
const assetRoot = path.join(root, 'third-party', 'pdfjs');
const manifest = JSON.parse(fs.readFileSync(path.join(assetRoot, 'manifest.json'), 'utf8'));
if (manifest.version !== '6.5.438') throw new Error('Unexpected PDF renderer version.');
const rendererAssets = {};
for (const file of manifest.files) {
  if (typeof file !== 'string' || file.includes('..') || path.isAbsolute(file)) throw new Error('Invalid PDF renderer asset path.');
  const bytes = fs.readFileSync(path.join(assetRoot, file));
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== manifest.sha256[file]) throw new Error('PDF renderer asset checksum mismatch: ' + file);
  rendererAssets[file] = bytes.toString('base64');
}

function replaceOnce(page, from, to) {
  if (page.split(from).length !== 2) throw new Error(`Expected one insertion point: ${from}`);
  return page.replace(from, () => to);
}

function write(relativePath, content) {
  const destination = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, content);
}

let offline = replaceOnce(template, '/* PDF_ENGINE */', engine);
offline = replaceOnce(offline, '/* MERGE_PREVIEW */', mergePreview);
offline = replaceOnce(offline, '/* MERGE_PAGE_PICKER */', mergePagePicker);
offline = replaceOnce(offline, '/* PREVIEW_ZOOM */', previewZoom);
offline = replaceOnce(offline, '/* PREVIEW_ZOOM_STYLES */', previewZoomStyles);
offline = replaceOnce(offline, '<!-- APP_FAVICON -->', `<link rel="icon" type="image/png" href="${appIcon}">`);
offline = replaceOnce(offline, '<!-- APP_BRAND_ICON -->', `<img class="brand-mark" src="${appIcon}" width="36" height="36" alt="">`);
offline = replaceOnce(offline, '/* PDF_SPLIT_ENGINE */', splitEngine);
offline = replaceOnce(offline, '/* SPLIT_STYLES */', splitStyles);
offline = replaceOnce(offline, '<!-- SPLIT_PANEL -->', splitPanel);
offline = replaceOnce(offline, '/* PDF_SPLIT_UI */', splitUi);
offline = replaceOnce(offline, '<!-- PDF_LIBRARY -->', '<script>\n' + pdfLibrary + '\n</script>');
offline = replaceOnce(offline, '<!-- PDF_RENDERER -->', '<script>\nwindow.__TUYE_PDFJS_ASSETS__=' + JSON.stringify(rendererAssets) + ';\n' + renderer.replace(/<\/script/gi, '<\\/script') + '\n</script>');
write('dist/TuYePdf-offline.html', offline);

let web = replaceOnce(offline, '<title>多图转 PDF · 合并、拆分与图片导出</title>', `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob: data:; worker-src blob: data:; connect-src blob:; font-src blob: data:; style-src 'unsafe-inline'; img-src blob: data:; base-uri 'none'; form-action 'none'">
  <title>多图转 PDF · 合并、拆分与图片导出</title>`);
web = replaceOnce(web, '    .footer {', '    .footer a { color: inherit; text-underline-offset: 3px; }\n    .footer {');
web = replaceOnce(web, '双击本文件，即可在浏览器中离线使用。', '多图转 PDF · 网页版');
web = replaceOnce(web, '<!-- WEB_DOWNLOAD -->', '<a href="https://github.com/xhuozhong/tuye-pdf/releases/latest/download/TuYePdf-win-x64.zip">下载 Windows 版</a>');
write('docs/index.html', web);
