// watch.mjs — 常驻守护：CDP 活着但皮肤丢了就自动重注入
// 不做激进操作：WorkBuddy 以正常模式重启（CDP 断）时不自动重启应用，等用户用换肤入口启动
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { applySkin, skinStatus } from "./injector.mjs";
import { fetchRendererTargets } from "./cdp-client.mjs";
import { loadTheme } from "./theme-schema.mjs";
import { listThemes } from "./theme-store.mjs";

const sourceRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function readActiveTheme(statePath) {
  try {
    const state = JSON.parse(await readFile(statePath, "utf8"));
    return typeof state.activeThemeId === "string" ? state.activeThemeId : null;
  } catch {
    return null;
  }
}

export async function writeActiveTheme(statePath, themeId) {
  await writeFile(
    statePath,
    `${JSON.stringify({ activeThemeId: themeId, updatedAt: new Date().toISOString() }, null, 2)}\n`,
  );
}

async function tryApply(port, themeId, paths, log) {
  const roots = [join(sourceRoot, "themes"), paths.userThemesRoot];
  const themes = await listThemes({ roots });
  const selected = themes.find((t) => t.id === themeId);
  if (!selected) throw new Error(`找不到主题：${themeId}`);
  const loadedTheme = await loadTheme(selected.path);
  const result = await applySkin({ loadedTheme, themes, port });
  await writeActiveTheme(paths.statePath, themeId);
  log?.(`[watch] 重新注入成功: ${themeId} (${result.applied} target)`);
  return result;
}

export async function runWatch({ port, intervalMs = 5000, once = false, deps = {} }) {
  const paths = deps.paths ?? (await import("./constants.mjs")).resolveStudioPaths();
  const log = deps.log ?? (() => {});
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  while (true) {
    const themeId = await readActiveTheme(paths.statePath);
    if (!themeId) {
      log("[watch] 无活跃主题状态，跳过");
      if (once) return { status: "idle", reason: "no-active-theme" };
      await sleep(intervalMs);
      continue;
    }

    let targets = [];
    try {
      targets = await fetchRendererTargets(port);
    } catch (error) {
      log(`[watch] CDP 不可达: ${error.message}`);
      if (once) return { status: "unreachable" };
      await sleep(intervalMs);
      continue;
    }

    if (targets.length === 0) {
      log("[watch] CDP 在线但无 renderer 目标");
      if (once) return { status: "no-renderer" };
      await sleep(intervalMs);
      continue;
    }

    const states = await skinStatus({ port });
    const injected = states.some((s) => s.installed);
    if (!injected) {
      try {
        await tryApply(port, themeId, paths, log);
      } catch (error) {
        log(`[watch] 重注入失败: ${error.message}`);
      }
    }
    if (once) return { status: injected ? "healthy" : "reinjected" };
    await sleep(intervalMs);
  }
}
