// Builds the site into dist/: one script, one stylesheet, no server needed.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
rmSync('dist', { recursive: true, force: true }); mkdirSync('dist');
const r = await build({ entryPoints: ['src/app.js'], bundle: true, minify: true, format: 'esm', target: ['es2021', 'safari15'], legalComments: 'none', write: false, banner: { js: '/* Live liquidations. Charts: TradingView Lightweight Charts (Apache-2.0), see LICENSES.txt */' } });
const js = r.outputFiles[0].text, css = readFileSync('src/style.css', 'utf8'), v = createHash('sha256').update(js + css).digest('hex').slice(0, 10);
writeFileSync('dist/app.js', js); writeFileSync('dist/style.css', css); writeFileSync('dist/index.html', readFileSync('src/index.html', 'utf8').replaceAll('__V__', v)); writeFileSync('dist/.nojekyll', '');
for (const s of [180, 192, 512]) copyFileSync(`icons/icon-${s}.png`, `dist/icon-${s}.png`);
copyFileSync('src/manifest.webmanifest', 'dist/manifest.webmanifest');
const lc = 'node_modules/lightweight-charts', ver = JSON.parse(readFileSync(lc + '/package.json')).version;
writeFileSync('dist/LICENSES.txt', `TradingView Lightweight Charts(TM) ${ver}\nCopyright (c) 2025 TradingView, Inc. https://www.tradingview.com/\n\n${readFileSync(lc + '/LICENSE', 'utf8')}\n\nfancy-canvas ${JSON.parse(readFileSync('node_modules/fancy-canvas/package.json')).version} (MIT License)\nCopyright (c) ${JSON.parse(readFileSync('node_modules/fancy-canvas/package.json')).author}\n\n${MIT}`);
console.log(`dist ready, version ${v}, script ${(js.length / 1024).toFixed(0)} KB`);
