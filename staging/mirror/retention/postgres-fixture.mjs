import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const digest = 'sha256:557fea37a744d5f4c8faab304b0a90858b53ab119735a88c131fd19dab802f36';
const image = 'postgres@' + digest;
const docker = args => execFileSync('docker', args, {
  encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe']
}).trim();

export function postgresFixture() {
  const ticket = randomUUID();
  const label = 'matchmind.run=' + ticket;
  const name = 'mm-stage-retention-' + ticket;
  let id, created, closing = false;
  function identity() {
    const proof = docker(['inspect', '--format',
      '{{.Id}}|{{.Created}}|{{.Name}}|{{index .Config.Labels "matchmind.run"}}|{{.Image}}', id]).split('|');
    assert.equal(proof[0], id);
    assert.ok(proof[1]);
    assert.deepEqual(proof.slice(2), ['/' + name, ticket, digest]);
    return proof[1];
  }
  return {
    async start() {
      assert.equal(id, undefined);
      assert.equal(docker(['image', 'inspect', '--format', '{{.Id}}', image]), digest);
      id = docker(['create', '--pull=never', '--name', name, '--label', label, '--network', 'none',
        '--user', '999:999', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--memory', '512m', '--memory-swap', '512m', '--cpus', '1', '--pids-limit', '128', '--read-only',
        '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,nodev,size=256m,uid=999,gid=999,mode=0700',
        '--tmpfs', '/var/run/postgresql:rw,noexec,nosuid,nodev,uid=999,gid=999,mode=0770',
        '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777',
        '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', image, 'timeout', '--signal=TERM', '--kill-after=5',
        '360', 'docker-entrypoint.sh', 'postgres', '-c', 'listen_addresses=', '-c', 'statement_timeout=30000']);
      assert.match(id, /^[a-f0-9]{64}$/);
      created = identity();
      docker(['start', id]);
      const deadline = Date.now() + 35000;
      while (Date.now() < deadline) {
        if (docker(['logs', id]).includes('PostgreSQL init process complete')) {
          try {
            if (docker(['exec', id, 'psql', '-XAt', '-U', 'postgres', '-c', 'select 1']) === '1') return id;
          } catch { /* The final postmaster can still be starting. */ }
        }
        await delay(250);
      }
      throw Error('Disposable PostgreSQL startup deadline exceeded');
    },
    close() {
      if (id === undefined) return;
      assert.ok(!closing && created, 'Container ownership or prior teardown requires review');
      closing = true;
      assert.equal(identity(), created);
      docker(['stop', '--signal', 'SIGTERM', '-t', '6', id]);
      assert.equal(identity(), created);
      const state = docker(['inspect', '--format', '{{.State.Status}}|{{.State.ExitCode}}|{{.State.OOMKilled}}', id]);
      docker(['rm', id]);
      assert.equal(docker(['ps', '-aq', '--filter', 'label=' + label]), '');
      id = undefined;
      assert.equal(state, 'exited|0|false');
    }
  };
}
