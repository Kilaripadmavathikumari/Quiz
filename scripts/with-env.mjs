import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const [envFileArg, command, ...args] = process.argv.slice(2);

if (!envFileArg || !command) {
  console.error("Usage: node scripts/with-env.mjs <env-file> <command> [...args]");
  process.exit(1);
}

const envFile = path.resolve(process.cwd(), envFileArg);

try {
  const content = readFileSync(envFile, "utf8");
  for (const line of content.split(/\r?\n/u)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    let value = trimmed.slice(separatorIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/u, "");
    }

    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
} catch (error) {
  console.error(`Failed to load env file: ${envFile}`);
  console.error(error);
  process.exit(1);
}

function getBinSearchPaths() {
  const searchPaths = [];
  let currentDir = process.cwd();

  while (true) {
    searchPaths.push(path.join(currentDir, "node_modules", ".bin"));
    const parentDir = path.dirname(currentDir);

    if (parentDir === currentDir) {
      break;
    }

    currentDir = parentDir;
  }

  const pathEntries = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  return [...searchPaths, ...pathEntries];
}

function resolveCommand(bin) {
  if (path.isAbsolute(bin) || bin.includes("/") || bin.includes("\\")) {
    return bin;
  }

  const extensions =
    process.platform === "win32" ? [".cmd", ".exe", ".bat", ""] : [""];

  for (const baseDir of getBinSearchPaths()) {
    for (const extension of extensions) {
      const candidate = path.join(baseDir, `${bin}${extension}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return bin;
}

function quoteForCmd(value) {
  if (!value.length) {
    return '""';
  }

  if (!/[\s"]/u.test(value)) {
    return value;
  }

  return `"${value.replace(/"/gu, '\\"')}"`;
}

const resolvedCommand = resolveCommand(command);
const isWindowsScript =
  process.platform === "win32" &&
  (resolvedCommand.endsWith(".cmd") || resolvedCommand.endsWith(".bat"));

const child = isWindowsScript
  ? spawn(process.env.ComSpec ?? "cmd.exe", [
      "/d",
      "/s",
      "/c",
      `${quoteForCmd(resolvedCommand)} ${args.map(quoteForCmd).join(" ")}`
    ], {
      cwd: process.cwd(),
      env: process.env,
      stdio: "inherit"
    })
  : spawn(resolvedCommand, args, {
      cwd: process.cwd(),
      env: process.env,
      stdio: "inherit"
    });

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }

  process.exit(code ?? 0);
});

child.on("error", (error) => {
  console.error(error);
  process.exit(1);
});
