import { EventEmitter } from "node:events";

const mockSpawn = jest.fn();

jest.mock("node:child_process", () => ({
  ...jest.requireActual("node:child_process"),
  spawn: (...args: unknown[]) => mockSpawn(...args),
}));

import {
  __resetDependencyCacheForTest,
  checkDependencies,
  compareVersions,
  installOrUpdateDependency,
} from "@/lib/ytdlp";

function createFakeProcess(options: {
  stdout?: string;
  stderr?: string;
  code?: number;
  error?: NodeJS.ErrnoException;
}) {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter & { setEncoding: jest.Mock };
    stderr: EventEmitter & { setEncoding: jest.Mock };
  };
  child.stdout = Object.assign(new EventEmitter(), { setEncoding: jest.fn() });
  child.stderr = Object.assign(new EventEmitter(), { setEncoding: jest.fn() });

  process.nextTick(() => {
    if (options.error) {
      child.emit("error", options.error);
      return;
    }
    if (options.stdout) child.stdout.emit("data", options.stdout);
    if (options.stderr) child.stderr.emit("data", options.stderr);
    child.emit("close", options.code ?? 0);
  });

  return child;
}

describe("dependencies check and install/update", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockSpawn.mockReset();
    __resetDependencyCacheForTest();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  test("compareVersions 正确比较点分版本号", () => {
    expect(compareVersions("2026.10.26", "2026.11.23")).toBe(-1);
    expect(compareVersions("2026.11.23", "2026.11.23")).toBe(0);
    expect(compareVersions("2026.12.01", "2026.11.23")).toBe(1);
    expect(compareVersions("v2026.10.26", "2026.11.01")).toBe(-1);
  });

  test("yt-dlp 和 ffmpeg 均已就绪且存在新版本时返回 hasUpdate=true", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ tag_name: "2026.11.23" }),
    }) as unknown as typeof fetch;

    mockSpawn.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === "yt-dlp" && args[0] === "--version") {
        return createFakeProcess({ stdout: "2026.10.26\n" });
      }
      if ((cmd === "which" || cmd === "where") && args[0] === "yt-dlp") {
        return createFakeProcess({ stdout: "/opt/homebrew/bin/yt-dlp\n" });
      }
      if (cmd === "ffmpeg" && args[0] === "-version") {
        return createFakeProcess({ stdout: "ffmpeg version 7.1 Copyright (c) 2000-2024\n" });
      }
      if (cmd === "ffmpeg" && args.includes("-decoders")) {
        return createFakeProcess({
          stdout: " V....D h264                 H.264 / AVC / MPEG-4 AVC\n",
        });
      }
      return createFakeProcess({ code: 1 });
    });

    const status = await checkDependencies({ force: true });
    expect(status.ready).toBe(true);
    expect(status.ytdlp).toMatchObject({
      installed: true,
      version: "2026.10.26",
      latestVersion: "2026.11.23",
      hasUpdate: true,
      installMethod: "homebrew",
    });
    expect(status.ffmpeg).toMatchObject({
      installed: true,
      version: "7.1",
      hasH264: true,
    });
  });

  test("缺少 ffmpeg 或缺少 H.264 解码器时返回 ready=false", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ tag_name: "2026.11.23" }),
    }) as unknown as typeof fetch;

    const enoent = Object.assign(new Error("spawn ffmpeg ENOENT"), { code: "ENOENT" });
    mockSpawn.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === "yt-dlp" && args[0] === "--version") {
        return createFakeProcess({ stdout: "2026.11.23\n" });
      }
      if ((cmd === "which" || cmd === "where") && args[0] === "yt-dlp") {
        return createFakeProcess({ stdout: "/usr/local/bin/yt-dlp\n" });
      }
      if (cmd === "ffmpeg") {
        return createFakeProcess({ error: enoent });
      }
      return createFakeProcess({ code: 1 });
    });

    const status = await checkDependencies({ force: true });
    expect(status.ready).toBe(false);
    expect(status.ytdlp.installed).toBe(true);
    expect(status.ytdlp.hasUpdate).toBe(false);
    expect(status.ffmpeg.installed).toBe(false);
    expect(status.ffmpeg.hasH264).toBe(false);
  });

  test("macOS 下缺少 ffmpeg 且 yt-dlp 需更新时会调用 brew install 和 brew upgrade", async () => {
    if (process.platform !== "darwin") {
      return;
    }

    let installedFfmpeg = false;
    let ytdlpVersion = "2026.10.26";
    const brewCalls: string[][] = [];

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ tag_name: "2026.11.23" }),
    }) as unknown as typeof fetch;

    const enoent = Object.assign(new Error("spawn ffmpeg ENOENT"), { code: "ENOENT" });
    mockSpawn.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === "yt-dlp" && args[0] === "--version") {
        return createFakeProcess({ stdout: `${ytdlpVersion}\n` });
      }
      if ((cmd === "which" || cmd === "where") && args[0] === "yt-dlp") {
        return createFakeProcess({ stdout: "/opt/homebrew/bin/yt-dlp\n" });
      }
      if (cmd === "ffmpeg") {
        if (!installedFfmpeg) {
          return createFakeProcess({ error: enoent });
        }
        if (args[0] === "-version") {
          return createFakeProcess({ stdout: "ffmpeg version 7.1\n" });
        }
        return createFakeProcess({
          stdout: " V....D h264                 H.264 / AVC\n",
        });
      }
      if (cmd === "brew") {
        brewCalls.push(args);
        if (args[0] === "install" && args.includes("ffmpeg")) {
          installedFfmpeg = true;
        }
        if (args[0] === "upgrade" && args.includes("yt-dlp")) {
          ytdlpVersion = "2026.11.23";
        }
        return createFakeProcess({ stdout: "ok\n" });
      }
      return createFakeProcess({ code: 1 });
    });

    const status = await installOrUpdateDependency("all");
    expect(brewCalls).toEqual([
      ["install", "ffmpeg"],
      ["upgrade", "yt-dlp"],
    ]);
    expect(status.ready).toBe(true);
    expect(status.ytdlp.version).toBe("2026.11.23");
    expect(status.ytdlp.hasUpdate).toBe(false);
    expect(status.ffmpeg.installed).toBe(true);
  });
});
