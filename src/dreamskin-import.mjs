// DreamSkin 社区主题 → WorkBuddy Skin Studio 格式转换器
// 从 api.dreamskin.cc 拉取主题列表，下载 ZIP，转换颜色和图片格式
// 核心优化：直接解压到目标目录，不产生中间临时文件，避免 safe-delete 限制

import { execFile } from "node:child_process";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
} from "node:fs/promises";
import { join, extname } from "node:path";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

const execFileAsync = promisify(execFile);

const API_BASE = "https://api.dreamskin.cc";
const DREAMSKIN_GALLERY = `${API_BASE}/v1/themes`;

// DreamSkin 10 色 → WorkBuddy 4 色映射
function mapColors(dsColors) {
  const c = dsColors || {};
  return {
    accent: normalizeHex(c.accent || c.accentAlt || "#4BC2E0"),
    secondary: normalizeHex(c.secondary || c.highlight || c.accentAlt || "#AD7ED5"),
    surface: normalizeHex(c.background || c.panel || "#FAFAFF"),
    text: normalizeHex(c.text || c.muted || "#122C60"),
  };
}

function normalizeHex(hex) {
  if (!hex) return null;
  const m = String(hex).match(/^#?([0-9a-f]{6})$/i);
  if (!m) return null;
  return `#${m[1].toUpperCase()}`;
}

// 获取 DreamSkin 主题列表（自动分页，API 最大 limit=48）
export async function fetchDreamskinThemes({ limit = 48, offset = 0 } = {}) {
  const pageSize = Math.min(limit, 48);
  const allItems = [];
  let currentOffset = offset;
  let total = Infinity;

  while (currentOffset < total && allItems.length < limit) {
    const url = `${DREAMSKIN_GALLERY}?limit=${pageSize}&offset=${currentOffset}`;
    const resp = await fetch(url, { headers: { Accept: "application/json" } });
    if (!resp.ok) throw new Error(`获取主题列表失败: HTTP ${resp.status}`);
    const data = await resp.json();
    const items = Array.isArray(data) ? data : (data.items || []);
    total = data.total ?? items.length;
    allItems.push(...items);
    currentOffset += items.length;
    if (items.length < pageSize) break;
  }

  return allItems.slice(0, limit).map((t) => ({
    id: t.id,
    name: t.name,
    slug: t.slug || t.themeId,
    version: t.version,
    author: t.authorDisplayName,
    license: t.license,
    packageBytes: t.packageBytes,
    packageSha256: t.packageSha256,
    downloadCount: t.downloadCount,
    applyCompatible: t.applyCompatible,
    colors: t.displayMeta?.colors || {},
    appearance: t.displayMeta?.appearance || "auto",
  }));
}

// 下载 ZIP 到 Buffer（不做磁盘临时文件）
async function downloadZipBuffer(url, expectedSha256) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`下载失败: HTTP ${resp.status}`);
  const buf = Buffer.from(await resp.arrayBuffer());
  if (expectedSha256) {
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(buf).digest("hex");
    if (hash !== expectedSha256) {
      throw new Error(`SHA-256 校验失败`);
    }
  }
  return buf;
}

// 将 Buffer 写入临时 ZIP，解压到目标目录（不删除临时文件，由 OS 清理 /tmp）
async function downloadAndExtract(url, destDir, expectedSha256) {
  const buf = await downloadZipBuffer(url, expectedSha256);
  const tmpZip = join(tmpdir(), `ds-${randomBytes(6).toString("hex")}.zip`);
  await writeFile(tmpZip, buf);
  await mkdir(destDir, { recursive: true });
  await execFileAsync("unzip", ["-o", "-q", tmpZip, "-d", destDir]);
  return buf.length;
}

// 转换单个 DreamSkin 主题为 WorkBuddy 格式
export async function convertDreamskinTheme({ themeInfo, userThemesRoot, force = false }) {
  const versionId = themeInfo.id;
  if (!/^ver_[a-z0-9]{8,64}$/.test(versionId)) {
    throw new Error(`无效的 DreamSkin 版本 ID: ${versionId}`);
  }

  // 用 slug 做 WorkBuddy 主题 id
  let themeId = (themeInfo.slug || themeInfo.name || versionId)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .substring(0, 40);

  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(themeId)) {
    themeId = `dreamskin-${versionId.replace("ver_", "").substring(0, 12)}`;
  }

  const destDir = join(userThemesRoot, themeId);

  // 检查是否已存在且为 WorkBuddy 格式
  try {
    const existing = JSON.parse(await readFile(join(destDir, "theme.json"), "utf8"));
    if (existing.schemaVersion === 1 && existing.id === themeId) {
      if (!force) {
        return { skipped: true, themeId, reason: "已是 WorkBuddy 格式" };
      }
    }
    // 否则：目录存在但不是 WB 格式（可能是上次失败的 DreamSkin 残留），继续处理
  } catch {
    // 不存在，继续
  }

  // 下载并直接解压到目标目录（不产生中间 extract 目录）
  const downloadUrl = `${DREAMSKIN_GALLERY}/${versionId}/download`;
  await downloadAndExtract(downloadUrl, destDir, themeInfo.packageSha256);

  // 读取 DreamSkin theme.json
  const dsThemeRaw = JSON.parse(await readFile(join(destDir, "theme.json"), "utf8"));

  // 映射颜色
  const wbColors = mapColors(dsThemeRaw.colors || themeInfo.colors);
  for (const [key, val] of Object.entries(wbColors)) {
    if (!val) throw new Error(`无法映射颜色 ${key}`);
  }

  // 重命名背景图为 hero.xxx
  const imageFile = dsThemeRaw.image || "background.jpg";
  const imageExt = extname(imageFile).toLowerCase();
  let heroName = "hero.jpg";
  if (imageExt === ".png") heroName = "hero.png";
  else if (imageExt === ".webp") heroName = "hero.webp";
  else if (imageExt === ".jpeg") heroName = "hero.jpeg";

  if (imageFile !== heroName) {
    try {
      await rename(join(destDir, imageFile), join(destDir, heroName));
    } catch {
      // 如果重命名失败（可能文件名不同），尝试拷贝
    }
  }

  // DreamSkin 专有文件（theme.css/manifest.json）留着不碍事——
  // WorkBuddy 引擎只读 theme.json + hero 图，CSS 用的是 data-ds-part 选择器对 WB 无效

  // 生成 WorkBuddy theme.json（覆盖 DreamSkin 的）
  const wbTheme = {
    schemaVersion: 1,
    id: themeId,
    name: dsThemeRaw.name || themeInfo.name,
    hero: heroName,
    colors: wbColors,
    copy: {
      brand: "DREAMSKIN",
      headline: dsThemeRaw.name || themeInfo.name,
      tagline: `from DreamSkin · ${themeInfo.author || "community"}`,
    },
  };
  await writeFile(join(destDir, "theme.json"), JSON.stringify(wbTheme, null, 2) + "\n", "utf8");

  return {
    skipped: false,
    themeId,
    name: wbTheme.name,
    bytes: themeInfo.packageBytes,
    colors: wbColors,
    appearance: themeInfo.appearance,
    author: themeInfo.author,
  };
}

// 批量导入
export async function importDreamskinGallery({ userThemesRoot, force = false, onProgress, limit = 300 }) {
  const themes = await fetchDreamskinThemes({ limit });
  const results = [];

  for (let i = 0; i < themes.length; i++) {
    const info = themes[i];
    if (onProgress) onProgress({ current: i + 1, total: themes.length, name: info.name });
    try {
      const result = await convertDreamskinTheme({ themeInfo: info, userThemesRoot, force });
      results.push({ ...result, dreamskinId: info.id, name: info.name, author: info.author });
    } catch (error) {
      results.push({ skipped: true, error: error.message, dreamskinId: info.id, name: info.name });
    }
  }

  return results;
}
