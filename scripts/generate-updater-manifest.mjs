#!/usr/bin/env node
/**
 * Generates a Tauri v2 compatible `latest.json` updater manifest for Linux AppImage releases.
 */
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${token}`);
    }
    const key = token.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for --${key}`);
    }
    args[key] = value;
    i += 1;
  }
  return args;
}

function required(args, key) {
  const value = args[key]?.trim();
  if (!value) {
    throw new Error(`Missing required option: --${key}`);
  }
  return value;
}

const args = parseArgs(process.argv.slice(2));
const rawVersion = required(args, 'version');
const version = rawVersion.startsWith('v') ? rawVersion.slice(1) : rawVersion;
const tag = required(args, 'tag');
const repo = required(args, 'repo');
const appImagePath = required(args, 'appimage');
const sigPath = required(args, 'sig');
const outputPath = required(args, 'output');
const notes = args.notes ?? '';

if (!fs.existsSync(appImagePath)) {
  throw new Error(`AppImage file not found: ${appImagePath}`);
}
if (!fs.existsSync(sigPath)) {
  throw new Error(`Signature file not found: ${sigPath}`);
}

const signature = fs.readFileSync(sigPath, 'utf8').trim();
if (!signature) {
  throw new Error(`Signature file is empty: ${sigPath}`);
}

const filename = path.basename(appImagePath);
const downloadUrl = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`;

const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'linux-x86_64': {
      signature,
      url: downloadUrl,
    },
  },
};

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`wrote updater manifest: ${outputPath}`);
