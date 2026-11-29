/**
 * Starts the built images against throwaway Postgres and Redis containers, and checks
 * that each service really runs on this architecture. Everything it makes is removed.
 * Keys are made for the run and never printed.
 *
 *   node scripts/smoke-images.mjs <tag> [platform]
 *
 * for images named hookline-{api,worker,web,tools}:<tag>.
 */
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';

const [tag, platform] = process.argv.slice(2);
if (!tag) throw new Error('Usage: node scripts/smoke-images.mjs <tag> [platform]');

const name = `hookline-smoke-${randomBytes(4).toString('hex')}`;
const containers = [];
const secrets = [];
const secret = (value) => {
  secrets.push(value);
  return value;
};
const clean = (text) => secrets.reduce((out, value) => out.replaceAll(value, '[secret]'), text);

function docker(args, options = {}) {
  try {
    return execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe', ...options });
  } catch (error) {
    // No cause: the original error holds the command's output unfiltered, and secrets.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(clean(`docker ${args[0]} failed: ${error.stderr ?? error.message}`));
  }
}

/** The values go through this process's environment, not onto the command line. */
function container(role, image, env, args = [], command = []) {
  const id = `${name}-${role}`;
  containers.push(id);
  docker(
    [
      'run',
      '--detach',
      '--name',
      id,
      '--network',
      name,
      '--network-alias',
      role,
      ...(platform && image.startsWith('hookline-') ? ['--platform', platform] : []),
      ...Object.keys(env).flatMap((key) => ['--env', key]),
      ...args,
      image,
      ...command,
    ],
    { env: { ...process.env, ...env } },
  );
  return id;
}

const logs = (id) => clean(docker(['logs', id]));
const running = (id) => docker(['inspect', '-f', '{{.State.Running}}', id]).trim() === 'true';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check, id, ms = 180_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await check()) return;
    } catch {
      // Not ready yet.
    }
    if (id && !running(id)) break;
    await sleep(1000);
  }
  throw new Error(`${what} did not happen.${id ? `\n${logs(id).slice(-3000)}` : ''}`);
}

/**
 * Walks /app in an image and reports what must not be there: an .env file, or a
 * development tool installed as a package. A folder of that name inside another
 * package, such as Next.js's own `dist/server/typescript`, is not a package.
 */
const INSPECT = `const fs=require('fs'),path=require('path');const bad=[];let seen=0;
  const TOOL=/^(esbuild|drizzle-kit|typescript|vitest)$/;
  const isTool=(dir,entry)=>{const parent=path.basename(dir),name=entry.name;
    if(parent==='.pnpm')return /^((esbuild|drizzle-kit|typescript|vitest)@|@esbuild\\+)/.test(name);
    if(parent==='node_modules')return TOOL.test(name)||name==='@esbuild';return false};
  const walk=(d)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);
    if(/^\\.env(\\..*)?$/.test(e.name)&&e.name!=='.env.example')bad.push(p);
    if(isTool(d,e))bad.push(p);
    if(e.isDirectory())walk(p);else seen++}};walk(process.argv[1]||'/app');
  console.log(JSON.stringify({arch:process.arch,uid:process.getuid(),seen,bad:bad.slice(0,12)}))`;

/** An HTTP status, asked from inside the container, so that no port is published. */
function status(id, url, method = 'GET') {
  const code = `fetch(${JSON.stringify(url)},{method:${JSON.stringify(method)},redirect:'manual'}).then(r=>console.log(r.status),()=>process.exit(1))`;
  return Number(docker(['exec', id, 'node', '-e', code]).trim());
}

const inImage = (image, code) =>
  docker([
    'run',
    '--rm',
    ...(platform ? ['--platform', platform] : []),
    '--entrypoint',
    'node',
    image,
    '-e',
    code,
  ]).trim();

try {
  docker(['network', 'create', name]);
  const password = secret(randomBytes(24).toString('hex'));
  const postgres = container('postgres', 'postgres:18.7-alpine', {
    POSTGRES_USER: 'hookline',
    POSTGRES_PASSWORD: password,
    POSTGRES_DB: 'hookline',
  });
  const redis = container('redis', 'redis:8-alpine', {});
  await until(
    'Postgres starting',
    () => docker(['exec', postgres, 'pg_isready', '-h', '127.0.0.1', '-U', 'hookline']),
    postgres,
  );
  await until('Redis starting', () => docker(['exec', redis, 'redis-cli', 'ping']), redis);

  for (const service of ['api', 'worker', 'web', 'tools']) {
    const image = `hookline-${service}:${tag}`;
    const found = JSON.parse(inImage(image, INSPECT));
    // The default user of the image, not of this check.
    const user = docker(['image', 'inspect', '-f', '{{.Config.User}}', image]).trim();
    console.log(
      `${service}: ${found.arch}, user ${user}, ${String(found.seen)} files, unwanted: ${found.bad.join(' ') || 'none'}`,
    );
    if (user !== 'node') throw new Error(`${service} does not run as the node user`);
    const preset = docker(['image', 'inspect', '-f', '{{json .Config.Env}}', image]);
    if (preset.includes('LOCAL_ONLY_')) {
      throw new Error(`${service} comes with a local-only allowance set`);
    }
    if (found.bad.length > 0) throw new Error(`${service} holds files that it should not`);
  }

  const database = `postgres://hookline:${password}@postgres:5432/hookline`;
  const redisUrl = 'redis://redis:6379';
  const tools = container('tools', `hookline-tools:${tag}`, { DATABASE_URL: database });
  await until('Migrating', () => !running(tools), undefined, 300_000);
  if (docker(['inspect', '-f', '{{.State.ExitCode}}', tools]).trim() !== '0') {
    throw new Error(`The migrations failed:\n${logs(tools)}`);
  }
  console.log('tools: migrations applied');

  const authPassword = secret(randomBytes(24).toString('hex'));
  const authUrl = `postgres://hookline_auth_app:${authPassword}@postgres:5432/hookline`;
  const login = container(
    'login',
    `hookline-tools:${tag}`,
    { DATABASE_URL: database, AUTH_DATABASE_URL: authUrl },
    [],
    ['node', 'dist/auth-login-cli.js'],
  );
  await until('Making the auth login', () => !running(login));
  if (docker(['inspect', '-f', '{{.State.ExitCode}}', login]).trim() !== '0') {
    throw new Error(`The auth login failed:\n${logs(login)}`);
  }

  const keys = generateKeyPairSync('ed25519');
  const der = (key, type) => secret(key.export({ format: 'der', type }).toString('base64'));
  const shared = {
    DATABASE_URL: database,
    REDIS_URL: redisUrl,
    SECRET_ENCRYPTION_KEY: secret(randomBytes(32).toString('base64')),
    PUBLIC_BASE_URL: 'https://api.example.test',
  };

  const api = container('api', `hookline-api:${tag}`, {
    ...shared,
    DASHBOARD_TOKEN_PUBLIC_KEY: der(keys.publicKey, 'spki'),
  });
  await until('The API answering', () => status(api, 'http://127.0.0.1:3000/sources') === 401, api);
  const ingest = status(api, 'http://127.0.0.1:3000/i/unknown', 'POST');
  if (ingest !== 404) throw new Error(`Unknown ingest token answered ${String(ingest)}`);
  console.log('api: 401 without a credential, 404 for an unknown ingest token');

  const worker = container('worker', `hookline-worker:${tag}`, shared);
  await until('The worker starting', () => /dependencies initialized/.test(logs(worker)), worker);
  await sleep(8000);
  if (!running(worker) || /ERROR|Sweeper:|Queue:/.test(logs(worker))) {
    throw new Error(`The worker is not healthy:\n${logs(worker)}`);
  }
  console.log('worker: running, with no sweeper or queue error after 8 s');

  const web = container('web', `hookline-web:${tag}`, {
    AUTH_DATABASE_URL: authUrl,
    BETTER_AUTH_SECRET: secret(randomBytes(32).toString('base64url')),
    BETTER_AUTH_URL: 'https://app.example.test',
    GITHUB_CLIENT_ID: 'smoke-client',
    GITHUB_CLIENT_SECRET: secret(randomBytes(20).toString('hex')),
    ALLOWED_GITHUB_IDS: '1',
    DASHBOARD_TOKEN_PRIVATE_KEY: der(keys.privateKey, 'pkcs8'),
    // The login page calls no API.
    HOOKLINE_API_URL: 'https://api.example.test',
    REDIS_URL: redisUrl,
  });
  await until('The login page', () => status(web, 'http://127.0.0.1:3001/login') === 200, web);
  console.log('web: the login page answers 200');

  // The one native package that the API and worker can load.
  const native = inImage(
    `hookline-worker:${tag}`,
    `const {createRequire}=require('module');const r=createRequire('/app/package.json');
     const bull=createRequire(r.resolve('bullmq'));const pack=createRequire(bull.resolve('msgpackr'));
     try{pack('msgpackr-extract');console.log('loads')}catch(e){console.log('does not load: '+e.code)}`,
  );
  console.log(`worker: optional native msgpackr-extract ${native}`);
  console.log('SMOKE PASSED');
} finally {
  for (const id of containers) {
    try {
      docker(['rm', '--force', '--volumes', id]);
    } catch {
      // Already gone.
    }
  }
  try {
    docker(['network', 'rm', name]);
  } catch {
    // Never made.
  }
}
