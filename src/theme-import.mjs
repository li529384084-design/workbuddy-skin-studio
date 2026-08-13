// theme-import.mjs — ZIP 主题包导入
// 仿 Codex-Dream-Skin 的安全校验：大小上限、条目上限、路径穿越防护、schema 校验
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

import { validateThemeManifest } from "./theme-schema.mjs";

const execFileAsync = promisify(execFile);

export const IMPORT_LIMITS = {
  maxZipBytes: 32 * 1024 * 1024, // 32 MiB
  maxEntries: 64,
  maxExtractedBytes: 64 * 1024 * 1024, // 64 MiB
  maxImageBytes: 32 * 1024 * 1024, // 单张 hero 32 MiB
};

function parseUnzipListing(stdout) {
  // unzip -l 输出行:  Length      Date    Time    Name
  // Date 可能是 MM-DD-YYYY（macOS）或 YYYY-MM-DD（Info-ZIP 新版）
  const lines = stdout.split("\n");
  const entries = [];
  for (const line of lines) {
    const match = line.match(/^\s*(\d+)\s+\d{2}-\d{2}-\d{4}\s+\d{2}:\d{2}\s+(.+)$|^\s*(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(.+)$/);
    if (match) entries.push({ size: Number(match[1] ?? match[3]), name: match[2] ?? match[4] });
  }
  return entries;
}

function isSafeEntry(name) {
  if (!name || name.endsWith("/")) return true; // 目录条目
  const parts = name.split(/[\\/]+/);
  if (parts.some((p) => p === ".." || p === "" || p === ".")) return false;
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  return true;
}

async function detectUnzip() {
  try {
    const { stdout } = await execFileAsync("unzip", ["-v"]);
    if (/UnZip/.test(stdout)) return "unzip";
  } catch {
    /* fall through */
  }
  // Windows 下 tar 能解 zip（bsdtar）
  try {
    const { stdout } = await execFileAsync("tar", ["--version"]);
    if (/bsdtar/.test(stdout)) return "tar";
  } catch {
    /* fall through */
  }
  throw new Error("找不到可用的解压工具（unzip / bsdtar）");
}

export async function inspectZip(zipPath) {
  const info = await stat(zipPath);
  if (!info.isFile() || info.size === 0) throw new Error("ZIP 文件不存在或为空");
  if (info.size > IMPORT_LIMITS.maxZipBytes) {
    throw new Error(`ZIP 超过大小上限 ${IMPORT_LIMITS.maxZipBytes / 1024 / 1024} MiB`);
  }

  const tool = await detectUnzip();
  const { stdout } =
    tool === "unzip"
      ? await execFileAsync("unzip", ["-l", zipPath])
      : await execFileAsync("tar", ["-tvf", zipPath]);

  let entries;
  if (tool === "unzip") {
    entries = parseUnzipListing(stdout);
  } else {
    entries = stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/\s+/);
        const size = Number(parts[3] ?? "0");
        const name = parts.slice(4).join(" ").replace(/^\.\//, "");
        return { size: Number.isFinite(size) ? size : 0, name };
      });
  }

  const realEntries = entries.filter((e) => !e.name.endsWith("/"));
  if (realEntries.length === 0) throw new Error("ZIP 中没有文件");
  if (realEntries.length > IMPORT_LIMITS.maxEntries) {
    throw new Error(`ZIP 条目超过上限 ${IMPORT_LIMITS.maxEntries}`);
  }
  const total = realEntries.reduce((sum, e) => sum + e.size, 0);
  if (total > IMPORT_LIMITS.maxExtractedBytes) {
    throw new Error(`ZIP 解压后超过大小上限 ${IMPORT_LIMITS.maxExtractedBytes / 1024 / 1024} MiB`);
  }
  for (const e of realEntries) {
    if (!isSafeEntry(e.name)) throw new Error(`ZIP 包含不安全的路径条目: ${e.name}`);
  }
  return { tool, entries: realEntries, totalBytes: total };
}

export async function extractZip(zipPath, destDir, tool) {
  await mkdir(destDir, { recursive: true });
  if (tool === "unzip") {
    await execFileAsync("unzip", ["-q", "-o", zipPath, "-d", destDir]);
  } else {
    await execFileAsync("tar", ["-xf", zipPath, "-C", destDir]);
  }
  // 二次校验：解压后逐个检查真实路径，防符号链接逃逸
  const realDest = resolve(destDir);
  const walk = async (dir) => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isSymbolicLink()) throw new Error(`ZIP 包含符号链接，已拒绝: ${full}`);
      else if (!resolve(full).startsWith(realDest + sep)) {
        throw new Error(`ZIP 条目逃逸目标目录: ${full}`);
      }
    }
  };
  await walk(realDest);
}

export async function importThemeZip({ zipPath, storeRoot, force = false }) {
  const { tool, entries } = await inspectZip(zipPath);
  if (!entries.some((e) => e.name === "theme.json")) {
    throw new Error("ZIP 中未找到 theme.json，不是合法的主题包");
  }

  const tmpRoot = join(dirname(storeRoot), `.import-${process.pid}-${Date.now()}`);
  await rm(tmpRoot, { recursive: true, force: true });
  await mkdir(tmpRoot, { recursive: true });

  try {
    await extractZip(zipPath, tmpRoot, tool);
    const manifestRaw = JSON.parse(await readFile(join(tmpRoot, "theme.json"), "utf8"));
    const manifest = validateThemeManifest(manifestRaw);

    // hero 必须存在且是普通文件
    const heroPath = resolve(tmpRoot, manifest.hero);
    const heroStat = await stat(heroPath);
    if (!heroStat.isFile() || heroStat.size === 0) throw new Error("主题 hero 图片缺失或为空");
    if (heroStat.size > IMPORT_LIMITS.maxImageBytes) {
      throw new Error("主题 hero 图片超过大小上限 32 MiB");
    }

    const dest = join(storeRoot, manifest.id);
    const exists = await stat(dest).then(() => true).catch(() => false);
    if (exists && !force) {
      throw new Error(`主题 "${manifest.id}" 已存在，使用 --force 覆盖`);
    }
    if (exists) await rm(dest, { recursive: true, force: true });
    await mkdir(storeRoot, { recursive: true });
    await rename(tmpRoot, dest);

    return { id: manifest.id, name: manifest.name, path: dest, manifest };
  } finally {
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

export async function exportThemeZip({ themeDir, outPath }) {
  const manifest = JSON.parse(await readFile(join(themeDir, "theme.json"), "utf8"));
  const safeId = String(manifest.id).replace(/[^a-z0-9-]/gi, "_");
  const target = outPath ?? join(process.cwd(), `${safeId}.zip`);
  await execFileAsync("zip", ["-q", "-r", target, "."], { cwd: themeDir });
  const info = await stat(target);
  return { outPath: target, bytes: info.size };
}
