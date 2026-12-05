#!/usr/bin/env node
/* Builds the build-369 evidence ZIP in Downloads. Deterministic: sorted entry names, fixed mtimes,
   stored (uncompressed) so the archive is reproducible byte-for-byte from the same inputs. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { join, relative, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';

const root = process.cwd();
const out = join(homedir(), 'Downloads', 'MM11-P0-build369-20261205.zip');
const manifest = [];
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\n').filter(Boolean).filter(f => !f.startsWith('.claude/') && !f.endsWith('.zip'));

const MANIFEST_REL = 'work/p0-integration/evidence/MANIFEST.json';
const wanted = files.filter(f =>
  f.startsWith('release/collector-budget/COLLECTOR-INDEX-') ||
  f.startsWith('release/fixture-delivery/RECONCILE-') ||
  (f.startsWith('work/p0-integration/')
    && !/evidence\/[a-z0-9-]+\.log$/.test(f.replace('work/p0-integration/',''))
    && !/evidence\/triage-369\//.test(f) ) ||
  f === 'test/mm369-public-repairs.test.mjs' ||
  f === 'index.html');
/* Every archive member except the manifest itself is in its hash inventory, so the manifest is
   written from the member list and then added to the archive: it can never be an unlisted member
   or list itself. */
const members = wanted.filter(f => f !== MANIFEST_REL);

const crcTable = (() => { const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = buf => { let c = -1; for (const b of buf) c = crcTable[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ -1) >>> 0; };

const DOS_TIME = 0, DOS_DATE = 0x5929; // 2026-12-05, fixed
const chunks = [], central = []; let offset = 0;
for (const rel of members) {
  const data = readFileSync(join(root, rel));
  const name = Buffer.from(rel, 'utf8');
  const crc = crc32(data), deflated = deflateRawSync(data, { level: 9 });
  const useDeflate = deflated.length < data.length;
  const body = useDeflate ? deflated : data, method = useDeflate ? 8 : 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(method, 8); local.writeUInt16LE(DOS_TIME, 10); local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
  chunks.push(local, name, body);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
  cen.writeUInt16LE(method, 10); cen.writeUInt16LE(DOS_TIME, 12); cen.writeUInt16LE(DOS_DATE, 14);
  cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
  central.push(cen, name);
  offset += local.length + name.length + body.length;
  manifest.push({ path: rel, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
}

/* Add the manifest itself as the final member, after its inventory content is fixed. */
const manifestJson = JSON.stringify({
  zip: basename(out),
  zipDate: '2026-12-05',
  entries: manifest.length,
  note: 'Every archive member except this manifest is listed here, with its byte length and SHA-256.',
  manifest,
}, null, 2) + '\n';
{
  const data = Buffer.from(manifestJson, 'utf8');
  const name = Buffer.from(MANIFEST_REL, 'utf8');
  const crc = crc32(data), deflated = deflateRawSync(data, { level: 9 });
  const useDeflate = deflated.length < data.length;
  const body = useDeflate ? deflated : data, method = useDeflate ? 8 : 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(method, 8); local.writeUInt16LE(DOS_TIME, 10); local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
  chunks.push(local, name, body);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
  cen.writeUInt16LE(method, 10); cen.writeUInt16LE(DOS_TIME, 12); cen.writeUInt16LE(DOS_DATE, 14);
  cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
  central.push(cen, name);
  offset += local.length + name.length + body.length;
}

const cenBuf = Buffer.concat(central);
const total = members.length + 1;
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(total, 8); end.writeUInt16LE(total, 10);
end.writeUInt32LE(cenBuf.length, 12); end.writeUInt32LE(offset, 16);
writeFileSync(out, Buffer.concat([...chunks, cenBuf, end]));
mkdirSync(join(root, 'work/p0-integration/evidence'), { recursive: true });
writeFileSync(join(root, MANIFEST_REL), manifestJson);
console.log(JSON.stringify({ zip: out, members: total, inventory: manifest.length, bytes: readFileSync(out).length }));
