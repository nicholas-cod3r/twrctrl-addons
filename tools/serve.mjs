// Local server for development: one command, one port.
//
//   npm run dev                       (or: node tools/serve.mjs)
//   npm run dev -- [port] [--airports=<ids>]
//
// It serves dist/ (the dev build), straight from the disk (every request reads the file again,
// nothing is cached):
//   http://127.0.0.1:8766/<name>.user.js   from dist/
//   http://127.0.0.1:8766/airports.dev.js  the userscripts of the airports in one, for the loader
//
// --airports says which airports are in airports.dev.js:
//   (not given)              all of them
//   --airports=lhbp,lowi     these only
//   --airports=none          none
//
// It makes the dev build (build.ps1) when it starts and after every change in src/, airports/ or
// tools/airport-script.js. With the loader (http://127.0.0.1:8766/dev-loader.user.js) installed in
// Violentmonkey instead of the build itself, a change only takes saving the file and reloading the
// game.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, watch } from 'node:fs';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const host = '127.0.0.1';

const fail = message => {
  console.error(message);
  process.exit(1);
};

// ---- the arguments ----
const AIRPORTS_ARG = '--airports=';
const airportsDir = join(root, 'airports');
const known = readdirSync(airportsDir).filter(id =>
  existsSync(join(airportsDir, id, 'listing.json'))
);
let airports = known;
let portArg;
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith(AIRPORTS_ARG)) {
    const value = arg.slice(AIRPORTS_ARG.length).toLowerCase();
    airports = value === 'none' ? [] : value.split(',');
    const unknown = airports.filter(id => !known.includes(id));
    if (unknown.length) {
      fail(`unknown airport: "${unknown.join(',')}" (there is: ${known.join(', ')})`);
    }
  } else if (/^\d+$/.test(arg)) portArg = arg;
  else fail(`unknown argument: ${arg} (see the top of tools/serve.mjs)`);
}
const port = Number(portArg || process.env.PORT || 8766);

// URL prefix -> folder (the longest prefix wins)
const mounts = [
  ['/dev-loader.user.js', join(root, 'tools', 'dev-loader.user.js')],
  ['/', join(root, 'dist')]
];

const types = {
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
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

// the userscripts of the selected airports, one after the other (each is a closed block of its own)
const airportScripts = async () => {
  const scripts = await Promise.all(
    airports.map(id =>
      readFile(join(root, 'dist', `airport-${id}.user.js`), 'utf8').catch(() => {
        console.warn(`dist/airport-${id}.user.js is not there, did the build fail?`);
        return '';
      })
    )
  );
  return scripts.join('\n;\n');
};

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');
    const { pathname } = new URL(req.url, 'http://localhost');
    let data;
    let type = types['.js'];
    if (pathname === '/airports.dev.js') data = await airportScripts();
    else {
      const file = await fileOf(pathname);
      data = file && (await readFile(file).catch(() => null));
      if (!data) return send(res, 404, 'not found: ' + pathname);
      type = types[extname(file).toLowerCase()] || 'application/octet-stream';
    }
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
  console.log(`dev server: http://${host}:${port}/  (dist/ at /)`);
  console.log(`airports: ${airports.join(', ') || 'none'}`);
  console.log(`install once in Violentmonkey: http://${host}:${port}/dev-loader.user.js`);
  build();
  watch(join(root, 'src'), { recursive: true }, buildSoon);
  watch(airportsDir, { recursive: true }, buildSoon);
  // the folder, not the file: an editor may save by replacing the file
  watch(join(root, 'tools'), (event, name) => name === 'airport-script.js' && buildSoon());
});
