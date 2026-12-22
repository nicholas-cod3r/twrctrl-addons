// Local server for development: one command, one port.
//
//   npm run dev            (or: node tools/serve.mjs [port])
//
// It serves the same layout as the GitHub Pages of the add-ons, straight from the disk (every
// request reads the file again, nothing is cached):
//   http://127.0.0.1:8766/<name>.user.js   from dist/      (the dev build)
//   http://127.0.0.1:8766/airports/...     from airports/  (the data of the custom airports)
//
// The custom airports (src/early/custom-airports.js) read their files from the address in localStorage
// 'twrAddons:custom-airports:base'; for this server (run it once on twrctrl.com, in the console):
//   localStorage.setItem('twrAddons:custom-airports:base', 'http://127.0.0.1:8766/airports/')
//
// It makes the dev build (build.ps1) when it starts and after every change in src/. With the loader
// (http://127.0.0.1:8766/dev-loader.user.js) installed in Violentmonkey instead of the build itself,
// a change only takes saving the file and reloading the game.
import { execFile } from 'node:child_process';
import { watch } from 'node:fs';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] || process.env.PORT || 8766);
const host = '127.0.0.1';

// URL prefix -> folder (the longest prefix wins)
const mounts = [
  ['/airports/', join(root, 'airports')],
  ['/dev-loader.user.js', join(root, 'tools', 'dev-loader.user.js')],
  ['/', join(root, 'dist')]
];

const types = {
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.anav': 'application/json; charset=utf-8',
  '.aprt': 'application/json; charset=utf-8',
  '.atfc': 'application/json; charset=utf-8',
  '.aenv': 'application/json; charset=utf-8',
  '.awxr': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

// the page is on https://twrctrl.com and asks for http://127.0.0.1: CORS, and the preflight that
// Chrome sends for a request to the local network
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Private-Network': 'true',
  'Cache-Control': 'no-store'
};

const send = (res, status, body, type = 'text/plain; charset=utf-8') => {
  res.writeHead(status, { ...headers, 'Content-Type': type });
  res.end(body);
};

const fileOf = async pathname => {
  const [prefix, folder] = mounts.find(([p]) => pathname.startsWith(p));
  const relative = normalize(decodeURIComponent(pathname.slice(prefix.length)));
  const file = join(folder, relative);
  // nothing outside the folder (../), and a folder gets its index.html
  if (file !== folder && !file.startsWith(folder + sep)) return null;
  const info = await stat(file).catch(() => null);
  if (!info) return null;
  return info.isDirectory() ? join(file, 'index.html') : file;
};

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');
    const { pathname } = new URL(req.url, 'http://localhost');
    const file = await fileOf(pathname);
    const data = file && (await readFile(file).catch(() => null));
    if (!data) return send(res, 404, 'not found: ' + pathname);
    const type = types[extname(file).toLowerCase()] || 'application/octet-stream';
    console.log(new Date().toLocaleTimeString(), 'GET', pathname, data.length);
    send(res, 200, req.method === 'HEAD' ? '' : data, type);
  } catch (e) {
    console.error(e);
    send(res, 500, String(e));
  }
});

// ---- the dev build ----
const shell = process.platform === 'win32' ? 'powershell' : 'pwsh';
const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'build.ps1')];
const BUILD_DELAY_MS = 300; // an editor saves in more than one step

let building = false;
let again = false; // a change came in while building
const build = () => {
  if (building) {
    again = true;
    return;
  }
  building = true;
  execFile(shell, args, (error, stdout, stderr) => {
    building = false;
    if (error) console.error('build failed:', stderr || error.message);
    else console.log(new Date().toLocaleTimeString(), stdout.trim());
    if (again) {
      again = false;
      build();
    }
  });
};
let timer;
const buildSoon = () => {
  clearTimeout(timer);
  timer = setTimeout(build, BUILD_DELAY_MS);
};

server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `port ${port} is already in use` : e);
  process.exit(1);
});
server.listen(port, host, () => {
  console.log(`dev server: http://${host}:${port}/  (dist/ at /, airports/ at /airports/)`);
  console.log(`install once in Violentmonkey: http://${host}:${port}/dev-loader.user.js`);
  build();
  watch(join(root, 'src'), { recursive: true }, buildSoon);
});
