/**
 * The Compose files, read as text. They cannot show what Docker does with them, but they
 * can show what must never be in them: a port that is not on loopback, a local-only
 * setting in the strict base, a service that holds another's secrets.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (name: string) => readFileSync(`${root}${name}`, 'utf8');

interface Service {
  image?: string;
  command?: unknown;
  ports?: (string | { host_ip?: string; published?: string | number })[];
  environment?: Record<string, string>;
  env_file?: ({ path: string } | string)[];
  volumes?: string[];
  network_mode?: string;
  privileged?: boolean;
  cap_add?: string[];
  depends_on?: Record<string, { condition: string }>;
}
interface Project {
  services: Record<string, Service>;
}

const base = parse(read('compose.yaml')) as Project;
const override = parse(read('compose.override.yaml')) as Project;
const both = [
  ['compose.yaml', base],
  ['compose.override.yaml', override],
] as const;

const LOOPBACK_PORT = /^(?:127\.0\.0\.1|\[::1\]):[0-9$\-{}:A-Z_a-z]+:\d+(?:\/tcp)?$/;

/** The host side of each published port: `ip:port:container`. */
function published(service: Service): string[] {
  return (service.ports ?? []).map((port) =>
    typeof port === 'string' ? port : `${port.host_ip ?? ''}:${String(port.published)}:0`,
  );
}

describe.each(both)('%s', (_name, project) => {
  const services = Object.entries(project.services);

  it.each(services)('%s publishes every port on loopback only', (_service, service) => {
    for (const port of published(service)) {
      expect(port).toMatch(LOOPBACK_PORT);
    }
    for (const port of service.ports ?? []) {
      if (typeof port === 'object') expect(['127.0.0.1', '::1']).toContain(port.host_ip);
    }
  });

  it.each(services)('%s takes nothing from the host or the network stack', (_service, service) => {
    expect(service.network_mode).toBeUndefined();
    expect(service.privileged).toBeUndefined();
    expect(service.cap_add).toBeUndefined();
    expect((service.volumes ?? []).join(' ')).not.toMatch(/docker\.sock|^\/|^\.\.?\//m);
  });
});

describe('the ports', () => {
  const all = [...Object.entries(base.services), ...Object.entries(override.services)].flatMap(
    ([name, service]) => published(service).map((port) => `${name} ${port}`),
  );

  it('are the five that the README and the checks expect, and no more', () => {
    expect(all.sort()).toEqual([
      'api 127.0.0.1:3000:3000',
      'postgres 127.0.0.1:${POSTGRES_PORT:-5432}:5432',
      'redis 127.0.0.1:${REDIS_PORT:-6379}:6379',
      'sink 127.0.0.1:4001:4001',
      'web 127.0.0.1:3001:3001',
    ]);
  });

  it("leave the sink's delivery port unpublished", () => {
    expect(all.join('\n')).not.toMatch(/:4000\b/);
  });
});

describe('the strict base', () => {
  it('has no local-only setting, no NODE_ENV and no sink', () => {
    const text = read('compose.yaml');
    expect(text).not.toContain('LOCAL_ONLY_');
    expect(text).not.toContain('NODE_ENV');
    expect(base.services).not.toHaveProperty('sink');
    expect(base.services).not.toHaveProperty('seed-dev-user');
  });

  it('runs Postgres 18 and Redis 8, and Redis never evicts and keeps an append-only file', () => {
    expect(base.services['postgres']?.image).toMatch(/^postgres:18\./);
    expect(base.services['redis']?.image).toMatch(/^redis:8(?:[.-]|$)/);
    const command = (base.services['redis']?.command as string[]).join(' ');
    expect(command).toContain('--maxmemory-policy noeviction');
    expect(command).toContain('--appendonly yes');
  });
});

describe('the local override', () => {
  const settings = (name: string) => override.services[name]?.environment ?? {};

  it('holds the three local-only settings, and nothing else holds them', () => {
    expect(settings('api')).toEqual({ LOCAL_ONLY_DELIVERY_HOSTS: 'sink:4000' });
    expect(settings('worker')).toEqual({ LOCAL_ONLY_DELIVERY_HOSTS: 'sink:4000' });
    expect(settings('web')).toEqual({
      LOCAL_ONLY_HTTP_API_HOSTS: 'api:3000',
      LOCAL_ONLY_DEV_LOGIN: 'enabled',
    });
    expect(settings('seed-dev-user')).toEqual({ LOCAL_ONLY_DEV_LOGIN: 'enabled' });
    // The demo seed sends an API key to SEED_API_URL: it must stay inside the network.
    expect(settings('seed-demo')).toEqual({
      LOCAL_ONLY_DEV_LOGIN: 'enabled',
      SEED_API_URL: 'http://api:3000',
      SEED_SINK_URL: 'http://sink:4000',
    });
  });

  it('allows delivery to the sink only, and not to a service that holds data', () => {
    const text = read('compose.override.yaml');
    for (const name of ['postgres', 'redis', 'api', 'web', 'worker']) {
      expect(text).not.toMatch(new RegExp(`LOCAL_ONLY_DELIVERY_HOSTS: .*\\b${name}:`));
    }
  });
});

describe('the secrets', () => {
  const files = (name: string) =>
    (base.services[name]?.env_file ?? override.services[name]?.env_file ?? []).map((entry) =>
      typeof entry === 'string' ? entry : entry.path,
    );

  it('come from one file per service, in the folder that Git and Docker ignore', () => {
    expect(files('api')).toEqual(['.local/api.env']);
    expect(files('worker')).toEqual(['.local/worker.env']);
    expect(files('web')).toEqual(['.local/web.env']);
    for (const name of ['migrate', 'auth-login', 'seed-dev-user', 'seed-demo']) {
      expect(files(name)).toEqual(['.local/tools.env']);
    }
    expect(read('.gitignore')).toMatch(/^\.local\/$/m);
    expect(read('.dockerignore')).toMatch(/^\.local$/m);
  });

  it('are written into the Compose files nowhere', () => {
    for (const [, project] of both) {
      const text = JSON.stringify(project);
      expect(text).not.toMatch(
        /SECRET_ENCRYPTION_KEY|PRIVATE_KEY|BETTER_AUTH_SECRET|hookline_auth_app/,
      );
    }
  });
});
