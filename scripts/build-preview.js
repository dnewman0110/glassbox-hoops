// Builds one self-contained HTML file (demo data inlined) for previews and sharing.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const r = f => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
const formula = r('formula.js').replace(/^export /gm, '');
const shared = r('shared.js').replace(/^export /gm, '');
const app = r('app.js').replace(/^import .*(formula|shared)\.js';\n/gm, '');
let html = r('index.html')
  .replace('<link rel="stylesheet" href="./styles.css">', `<style>${r('styles.css')}</style>`)
  .replace('<script type="module" src="./app.js"></script>',
    `<script>window.__DATASET__=${r('demo-dataset.json').replace(/</g, '\\u003c')};</script>\n<script type="module">${formula}\n${shared}\n${app}</script>`)
  .replace(/<a href="\.\/formula\.js">formula\.js<\/a>/g, 'formula.js');
html = html.replace(/<a href=\\?"\.\/formula\.js\\?">formula\.js<\/a>/g, 'formula.js');
mkdirSync(new URL('../dist/', import.meta.url), { recursive: true });
writeFileSync(new URL('../dist/preview.html', import.meta.url), html);
console.log('dist/preview.html', (html.length / 1024).toFixed(0) + ' KB');
