#!/usr/bin/env node
import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { DEFAULT_CDP_PORT, DEFAULT_THEME_ID, EXPECTED_BUNDLE_ID, RENDERER_URL_HINT, resolveStudioPaths } from "./constants.mjs";
import { applySkin, removeSkin, skinStatus } from "./injector.mjs";
import { loadTheme } from "./theme-schema.mjs";
import { createSingleImageTheme, listThemes } from "./theme-store.mjs";
import { importThemeZip, exportThemeZip } from "./theme-import.mjs";
import { importDreamskinGallery, fetchDreamskinThemes } from "./dreamskin-import.mjs";
import { readActiveTheme, runWatch, writeActiveTheme } from "./watch.mjs";

const sourceRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// 无值 flag：出现即视为 true，不消费下一个参数
const FLAG_KEYS = new Set(["force", "once", "quiet", "list"]);

function options(argv) {
  const result = {};
  for (let index = 1; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) throw new Error(`无法识别的参数：${key}`);
    const name = key.slice(2);
    if (FLAG_KEYS.has(name)) {
      result[name] = true;
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${key} 缺少值`);
    result[name] = value;
    index += 1;
  }
  return result;
}

function portFrom(value) {
  const port = value === undefined ? DEFAULT_CDP_PORT : Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("--port 必须是 1024 到 65535 的整数");
  return port;
}

function defaults(overrides) {
  const paths = resolveStudioPaths();
  return {
    bundledThemesRoot: join(sourceRoot, "themes"),
    userThemesRoot: paths.userThemesRoot,
    statePath: paths.statePath,
    loadTheme,
    listThemes,
    createSingleImageTheme,
    applySkin,
    removeSkin,
    skinStatus,
    ...overrides,
  };
}

export async function runCli(argv, overrides = {}) {
  const command = argv[0] ?? "help";
  const args = options(argv);
  const deps = defaults(overrides);
  const roots = [deps.bundledThemesRoot, deps.userThemesRoot];

  if (command === "help") {
    return {
      commands: [
        "list",
        "create --image PATH --name NAME",
        "apply [--theme ID] [--port 9223]",
        "pause",
        "status",
        "doctor",
        "import --zip PATH [--force]",
        "export --theme ID [--out PATH]",
        "dreamskin [--force] [--list]",
        "current",
        "watch [--interval 5] [--once]",
      ],
    };
  }
  if (command === "list") return deps.listThemes({ roots });
  if (command === "create") {
    if (!args.image) throw new Error("create 需要 --image");
    if (!args.name) throw new Error("create 需要 --name");
    return deps.createSingleImageTheme({ imagePath: args.image, name: args.name, storeRoot: deps.userThemesRoot });
  }
  if (command === "import") {
    if (!args.zip) throw new Error("import 需要 --zip PATH");
    return importThemeZip({ zipPath: args.zip, storeRoot: deps.userThemesRoot, force: Boolean(args.force) });
  }
  if (command === "export") {
    if (!args.theme) throw new Error("export 需要 --theme ID");
    const themes = await deps.listThemes({ roots });
    const selected = themes.find((theme) => theme.id === args.theme);
    if (!selected) throw new Error(`找不到主题：${args.theme}`);
    return exportThemeZip({ themeDir: selected.path, outPath: args.out });
  }
  if (command === "current") {
    return { activeThemeId: await readActiveTheme(deps.statePath) };
  }
  if (command === "dreamskin") {
    if (args.list) {
      const themes = await fetchDreamskinThemes({ limit: 300 });
      return {
        total: themes.length,
        themes: themes.map((t) => ({
          id: t.id,
          name: t.name,
          author: t.author,
          downloads: t.downloadCount,
          appearance: t.appearance,
          slug: t.slug,
        })),
      };
    }
    const results = await importDreamskinGallery({
      userThemesRoot: deps.userThemesRoot,
      force: Boolean(args.force),
      onProgress: ({ current, total, name }) => {
        if (!args.quiet) process.stderr.write(`[${current}/${total}] ${name}...\n`);
      },
    });
    const imported = results.filter((r) => !r.skipped);
    const skipped = results.filter((r) => r.skipped && !r.error);
    const failed = results.filter((r) => r.error);
    return {
      total: results.length,
      imported: imported.length,
      skipped: skipped.length,
      failed: failed.length,
      details: results,
    };
  }
  if (command === "watch") {
    const interval = Number(args.interval ?? 5) * 1000;
    if (!Number.isFinite(interval) || interval < 1000) throw new Error("--interval 必须是不小于 1 的秒数");
    const result = await runWatch({ port: portFrom(args.port), intervalMs: interval, once: Boolean(args.once) });
    if (args.once) return result;
    return { status: "running" };
  }
  if (command === "apply") {
    const themeId = args.theme ?? DEFAULT_THEME_ID;
    const themes = await deps.listThemes({ roots });
    const selected = themes.find((theme) => theme.id === themeId);
    if (!selected) throw new Error(`找不到主题：${themeId}`);
    const loadedTheme = await deps.loadTheme(selected.path);
    const result = await deps.applySkin({ loadedTheme, themes, port: portFrom(args.port) });
    await writeActiveTheme(deps.statePath, themeId);
    return result;
  }
  if (command === "pause" || command === "restore") {
    const result = await deps.removeSkin({ port: portFrom(args.port) });
    const { rm } = await import("node:fs/promises");
    await rm(deps.statePath, { force: true }).catch(() => {});
    return result;
  }
  if (command === "status") return deps.skinStatus({ port: portFrom(args.port) });
  if (command === "doctor") {
    const exists = async (path) => access(path).then(() => true, () => false);
    if (process.platform === "win32") {
      const candidates = [
        process.env.WORKBUDDY_EXE,
        process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "workbuddy", "WorkBuddy.exe"),
        process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs", "workbuddy", "WorkBuddy.exe"),
        process.env.ProgramFiles && join(process.env.ProgramFiles, "WorkBuddy", "WorkBuddy.exe"),
        process.env["ProgramFiles(x86)"] && join(process.env["ProgramFiles(x86)"], "WorkBuddy", "WorkBuddy.exe"),
      ].filter(Boolean);
      let app = null;
      for (const c of candidates) {
        if (await exists(c)) { app = c; break; }
      }
      return {
        platform: "win32",
        app,
        appFound: !!app,
        candidates,
        cdpPort: DEFAULT_CDP_PORT,
        rendererHint: RENDERER_URL_HINT,
        installRoot: resolveStudioPaths().installRoot,
      };
    }
    const app = "/Applications/WorkBuddy.app";
    return {
      platform: "darwin",
      app,
      appFound: await exists(app),
      bundleId: EXPECTED_BUNDLE_ID,
      cdpPort: DEFAULT_CDP_PORT,
      rendererHint: RENDERER_URL_HINT,
      installRoot: resolveStudioPaths().installRoot,
    };
  }
  throw new Error(`未知命令：${command}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runCli(process.argv.slice(2))
    .then((result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`))
    .catch((error) => {
      process.stderr.write(`WorkBuddy Skin Studio：${error.message}\n`);
      process.exitCode = 1;
    });
}
