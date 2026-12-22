#!/usr/bin/env node
/**
 * Alinha a versão do Nova em todos os manifestos.
 *
 * Uso:
 *   node scripts/set-version.mjs 0.2.1
 *   node scripts/set-version.mjs --check
 *   node scripts/set-version.mjs --check-tag v0.2.1
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const jsonFiles = [
  "package.json",
  "apps/desktop/package.json",
  "apps/desktop/src-tauri/tauri.conf.json",
];
const cargoFile = "apps/desktop/src-tauri/Cargo.toml";
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

function readJson(path) {
  return JSON.parse(readFileSync(join(root, path), "utf8"));
}

function cargoVersion() {
  const cargo = readFileSync(join(root, cargoFile), "utf8");
  const packageSection = cargo.match(/\[package\]([\s\S]*?)(?:\n\[|$)/)?.[1] ?? "";
  return packageSection.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
}

function versions() {
  return [
    ...jsonFiles.map((path) => [path, readJson(path).version]),
    [cargoFile, cargoVersion()],
  ];
}

function check(expected) {
  const found = versions();
  const unique = [...new Set(found.map(([, version]) => version))];
  if (unique.length !== 1 || !unique[0] || !semver.test(unique[0])) {
    console.error("Versões desalinhadas ou inválidas:");
    for (const [path, version] of found) console.error(`  ${path}: ${version ?? "(ausente)"}`);
    process.exit(1);
  }
  if (expected && unique[0] !== expected) {
    console.error(`Versão dos arquivos (${unique[0]}) diferente da esperada (${expected}).`);
    process.exit(1);
  }
  console.log(unique[0]);
  return unique[0];
}

const [arg, value] = process.argv.slice(2);
if (arg === "--check") {
  check();
} else if (arg === "--check-tag") {
  if (!value?.startsWith("v")) {
    console.error("Uso: node scripts/set-version.mjs --check-tag vX.Y.Z");
    process.exit(1);
  }
  check(value.slice(1));
} else if (arg && semver.test(arg)) {
  for (const path of jsonFiles) {
    const full = join(root, path);
    const data = JSON.parse(readFileSync(full, "utf8"));
    data.version = arg;
    writeFileSync(full, `${JSON.stringify(data, null, 2)}\n`);
  }
  const cargoPath = join(root, cargoFile);
  const cargo = readFileSync(cargoPath, "utf8");
  const updated = cargo.replace(
    /(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m,
    `$1${arg}$2`,
  );
  if (updated === cargo && cargoVersion() !== arg) {
    console.error(`Não foi possível atualizar ${cargoFile}.`);
    process.exit(1);
  }
  writeFileSync(cargoPath, updated);
  check(arg);
} else {
  console.error("Uso: node scripts/set-version.mjs X.Y.Z | --check | --check-tag vX.Y.Z");
  process.exit(1);
}
