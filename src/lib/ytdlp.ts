import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseAlibabaWithBrowser, isAlibabaUrl } from "./alibaba-browser";
import { isBbibiUrl, resolveBbibi } from "./bbibi";
import { parseDouyinWithBrowser, isDouyinUrl } from "./douyin-browser";
import type { BrowserMedia, DependencyStatus, DependencyTarget, VideoFormat, VideoInfo } from "./types";

type RunResult = {
  stdout: string;
  stderr: string;
};

type RawYtdlpFormat = {
  format_id?: string;
  format_note?: string;
  ext?: string;
  resolution?: string;
  height?: number;
  fps?: number;
  filesize?: number;
  filesize_approx?: number;
  vcodec?: string;
  acodec?: string;
};

type RawYtdlpInfo = {
  title?: string;
  thumbnail?: string;
  duration?: number;
  formats?: RawYtdlpFormat[];
};

export type DownloadProgress = {
  progress?: number;
  speed?: string;
  eta?: string;
};

export async function parseVideoInfo(url: string, signal?: AbortSignal): Promise<VideoInfo> {
  signal?.throwIfAborted();
  if (isAlibabaUrl(url)) {
    return parseAlibabaWithBrowser(url, signal);
  }

  // bbibi.cc 的播放地址写在页面 JS 变量里，先解析出 m3u8 再交给 yt-dlp。
  let targetUrl = url;
  let siteTitle: string | undefined;
  if (isBbibiUrl(url)) {
    const resolved = await resolveBbibi(url, signal);
    signal?.throwIfAborted();
    targetUrl = resolved.streamUrl;
    siteTitle = resolved.title;
  }

  let result: RunResult;
  try {
    result = await runYtdlp(withCookies(["-J", "--no-playlist", "--no-warnings", targetUrl]), signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (isDouyinUrl(url) && isDouyinBrowserFallbackError(error)) {
      return parseDouyinWithBrowser(url, signal);
    }
    throw error;
  }
  let raw: RawYtdlpInfo;
  try {
    raw = JSON.parse(result.stdout) as RawYtdlpInfo;
  } catch {
    throw new Error("yt-dlp 返回了无法解析的数据");
  }

  return {
    url: targetUrl,
    title: siteTitle || raw.title || "未命名视频",
    thumbnail: raw.thumbnail,
    duration: raw.duration,
    formats: mapFormats(raw.formats || []),
  };
}

export async function downloadVideo(options: {
  url: string;
  browserMedia?: BrowserMedia;
  formatId?: string;
  outputDir: string;
  fileBaseName: string;
  continueDownload?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
}): Promise<string> {
  options.signal?.throwIfAborted();
  if (options.browserMedia) {
    return downloadCapturedMedia({
      browserMedia: options.browserMedia,
      outputDir: options.outputDir,
      fileBaseName: options.fileBaseName,
      signal: options.signal,
      onProgress: options.onProgress,
    });
  }

  const outputTemplate = path.join(options.outputDir, `${options.fileBaseName}.%(ext)s`);
  const finalArgs = buildDownloadArgs({
    url: options.url,
    formatId: options.formatId,
    outputTemplate,
    continueDownload: options.continueDownload,
  });

  return new Promise((resolve, reject) => {
    const child = spawn("yt-dlp", finalArgs, { stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    cancelProcessOnAbort(child, options.signal);
    let stderr = "";
    let finalPath = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        const destination = parseDestination(line);
        if (destination) {
          finalPath = destination;
        }
        const progress = parseProgressLine(line);
        if (progress) {
          options.onProgress?.(progress);
        }
      }
    });

    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        reject(new Error("未找到 yt-dlp，请先运行 bash scripts/setup.sh"));
        return;
      }
      reject(error);
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolve(finalPath || path.join(options.outputDir, `${options.fileBaseName}.mp4`));
        return;
      }
      reject(new Error(normalizeYtdlpError(stderr.trim() || `yt-dlp 退出码 ${code}`)));
    });
  });
}

async function downloadCapturedMedia(options: {
  browserMedia: BrowserMedia;
  outputDir: string;
  fileBaseName: string;
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
}): Promise<string> {
  const outputPath = path.join(options.outputDir, `${options.fileBaseName}.mp4`);
  const freshInfo = await refreshCapturedMedia(options.browserMedia, options.signal);
  options.signal?.throwIfAborted();
  const freshMedia = freshInfo.browserMedia || options.browserMedia;
  const args = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    ...capturedMediaInputArgs(freshMedia, freshMedia.videoUrl),
  ];

  if (freshMedia.audioUrl) {
    args.push(...capturedMediaInputArgs(freshMedia, freshMedia.audioUrl), "-map", "0:v:0", "-map", "1:a:0");
  }

  args.push("-c", "copy", "-movflags", "+faststart", outputPath);
  options.onProgress?.({ progress: 5 });

  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"], detached: process.platform !== "win32" });
    cancelProcessOnAbort(child, options.signal);
    let stderr = "";

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        reject(new Error("未找到 ffmpeg，请先运行 bash scripts/setup.sh"));
        return;
      }
      reject(error);
    });
    child.on("close", (code) => {
      if (code === 0) {
        options.onProgress?.({ progress: 100 });
        resolve(outputPath);
        return;
      }
      reject(new Error(stderr.trim() || `ffmpeg 退出码 ${code}`));
    });
  });
}

async function refreshCapturedMedia(media: BrowserMedia, signal?: AbortSignal): Promise<VideoInfo> {
  signal?.throwIfAborted();
  if (isDouyinUrl(media.sourceUrl)) {
    return parseDouyinWithBrowser(media.sourceUrl, signal);
  }
  if (isAlibabaUrl(media.sourceUrl)) {
    return parseAlibabaWithBrowser(media.sourceUrl, signal).catch(() => {
      signal?.throwIfAborted();
      return { url: media.sourceUrl, title: "1688 商品视频", formats: [], browserMedia: media };
    });
  }
  return {
    url: media.sourceUrl,
    title: "浏览器捕获视频",
    formats: [],
    browserMedia: media,
  };
}

function capturedMediaInputArgs(media: BrowserMedia, url: string): string[] {
  const referer = media.referer || media.sourceUrl;
  const origin = media.origin || safeOrigin(referer);
  const headers = [`Referer: ${referer}`];
  if (origin) {
    headers.push(`Origin: ${origin}`);
  }

  return [
    "-user_agent",
    media.userAgent ||
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
    "-headers",
    `${headers.join("\r\n")}\r\n`,
    "-i",
    url,
  ];
}

function safeOrigin(input: string): string | undefined {
  try {
    return new URL(input).origin;
  } catch {
    return undefined;
  }
}

export function buildDownloadArgs(input: {
  url: string;
  formatId?: string;
  outputTemplate: string;
  continueDownload?: boolean;
}): string[] {
  const args = [
    "--no-playlist",
    "--newline",
    "--no-part",
    "--merge-output-format",
    "mp4",
    "-o",
    input.outputTemplate,
  ];
  if (input.continueDownload) {
    args.push("--continue");
  }
  args.push("-f", input.formatId || "bv*+ba/b");
  args.push(input.url);
  return withCookies(args);
}

export function getCookiesArgs(): string[] {
  const browser = process.env.YTDLP_COOKIES_FROM_BROWSER?.trim();
  const fileEnabled = process.env.YTDLP_COOKIES_ENABLED === "true";

  if (browser && fileEnabled) {
    throw new Error("cookies 文件模式和浏览器读取模式不能同时开启");
  }

  if (browser) {
    if (!/^[A-Za-z0-9_+-]+(?::[A-Za-z0-9_+./ -]+)?(?:::[A-Za-z0-9_+./ -]+)?$/.test(browser)) {
      throw new Error("YTDLP_COOKIES_FROM_BROWSER 配置不合法");
    }
    return ["--cookies-from-browser", browser];
  }

  if (!fileEnabled) {
    return [];
  }

  const cookiesPath = process.env.YTDLP_COOKIES_PATH?.trim();
  if (!cookiesPath) {
    throw new Error("已开启 cookies，但未配置 YTDLP_COOKIES_PATH");
  }

  const resolvedPath = path.resolve(process.cwd(), cookiesPath);
  const stat = safeStat(resolvedPath);
  if (!stat?.isFile()) {
    throw new Error("cookies 文件不存在或不可读");
  }

  return ["--cookies", resolvedPath];
}

export function parseProgressLine(line: string): DownloadProgress | null {
  const percent = line.match(/\[download]\s+(\d+(?:\.\d+)?)%/);
  if (!percent) {
    return null;
  }
  const speed = line.match(/\bat\s+([^\s]+)/);
  const eta = line.match(/\bETA\s+([^\s]+)/);

  return {
    progress: Number(percent[1]),
    speed: speed?.[1],
    eta: eta?.[1],
  };
}

function runYtdlp(args: string[], signal?: AbortSignal): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn("yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    cancelProcessOnAbort(child, signal);
    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        reject(new Error("未找到 yt-dlp，请先运行 bash scripts/setup.sh"));
        return;
      }
      reject(error);
    });
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(new Error(normalizeYtdlpError(stderr.trim() || `yt-dlp 退出码 ${code}`)));
    });
  });
}

function cancelProcessOnAbort(child: ChildProcess, signal?: AbortSignal): void {
  if (!signal) return;
  const cancel = () => {
    // macOS/Linux 同时结束进程组，避免 yt-dlp 启动的 ffmpeg 继续写入已删除文件。
    try {
      if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill("SIGKILL");
    }
  };
  signal.addEventListener("abort", cancel, { once: true });
  child.once("close", () => signal.removeEventListener("abort", cancel));
  if (signal.aborted) cancel();
}

function normalizeYtdlpError(message: string): string {
  if (
    message.includes("[Douyin]") &&
    (message.includes("Fresh cookies") ||
      message.includes("ArgusSecurityPlugin") ||
      message.includes("encrypt_data_miss"))
  ) {
    return [
      "抖音解析失败：当前 yt-dlp 无法通过抖音网页风控校验。",
      "已读取浏览器登录 Cookie，但抖音详情接口仍要求前端生成的签名/校验参数。",
      "请等待 yt-dlp 上游修复 Douyin 提取器，或改用浏览器模式解析。",
    ].join(" ");
  }

  if (message.includes("[youtube]") && message.includes("Requested format is not available")) {
    return "YouTube 视频格式解析失败：可能是 yt-dlp 版本过旧导致无法解出视频流，请更新 yt-dlp 后重试。";
  }

  return message;
}

function isDouyinBrowserFallbackError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("[Douyin]") ||
    message.includes("抖音解析失败") ||
    message.includes("ArgusSecurityPlugin") ||
    message.includes("encrypt_data_miss")
  );
}

function withCookies(args: string[]): string[] {
  const cookiesArgs = getCookiesArgs();
  if (cookiesArgs.length === 0) {
    return args;
  }

  return [...cookiesArgs, ...args];
}

function safeStat(filePath: string): fs.Stats | null {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

function mapFormats(formats: RawYtdlpFormat[]): VideoFormat[] {
  const mapped = formats
    .filter((format) => format.format_id)
    .map((format) => {
      const hasAudio = format.acodec !== "none";
      const hasVideo = format.vcodec !== "none";
      const height = format.height;
      const resolution = format.resolution || (height ? `${height}p` : format.format_note);
      return {
        id: format.format_id || "",
        label: formatLabel({ ...format, resolution }),
        ext: format.ext,
        resolution,
        height,
        fps: format.fps,
        filesize: format.filesize || format.filesize_approx,
        hasAudio,
        hasVideo,
      };
    });

  const bestOption: VideoFormat = {
    id: "bv*+ba/b",
    label: "最佳画质（自动合并音视频）",
    hasAudio: true,
    hasVideo: true,
  };

  return [
    bestOption,
    ...mapped
      .filter((format) => format.hasVideo)
      .sort((a, b) => (b.height || 0) - (a.height || 0))
      .slice(0, 20),
  ];
}

function formatLabel(format: RawYtdlpFormat): string {
  const parts = [
    format.resolution || format.format_note || format.format_id,
    format.ext,
    format.fps ? `${format.fps}fps` : undefined,
    format.acodec === "none" ? "无音频" : undefined,
  ].filter(Boolean);
  return parts.join(" · ");
}

function parseDestination(line: string): string | null {
  const match = line.match(/\[Merger]\s+Merging formats into "(.+)"$/);
  if (match) {
    return match[1];
  }
  const destination = line.match(/\[download]\s+Destination:\s+(.+)$/);
  return destination?.[1] || null;
}

const LATEST_VERSION_TTL_MS = 6 * 60 * 60 * 1000;
const YTDLP_RELEASES_API = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";
const YTDLP_LINUX_BINARY_URL = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp";

let latestYtdlpCache: { version?: string; fetchedAt: number } | null = null;
let activeDependencyJob: Promise<DependencyStatus> | null = null;

export function __resetDependencyCacheForTest(): void {
  latestYtdlpCache = null;
  activeDependencyJob = null;
}

/**
 * 比较点分数字版本号（如 "2026.10.26" vs "2026.11.23"）。
 * 返回 -1 表示 current < latest，0 表示相等，1 表示 current > latest。
 */
export function compareVersions(current: string, latest: string): number {
  const parse = (value: string) =>
    value
      .trim()
      .replace(/^v/i, "")
      .split(".")
      .map((segment) => Number.parseInt(segment, 10) || 0);

  const a = parse(current);
  const b = parse(latest);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left < right) return -1;
    if (left > right) return 1;
  }
  return 0;
}

export async function checkDependencies(options?: { force?: boolean }): Promise<DependencyStatus> {
  const [ytdlpInfo, ffmpegInfo] = await Promise.all([probeYtdlp(), probeFfmpeg()]);

  let latestVersion: string | undefined;
  let hasUpdate = false;
  if (ytdlpInfo.installed && ytdlpInfo.version) {
    latestVersion = await fetchLatestYtdlpVersion(options?.force);
    if (latestVersion) {
      hasUpdate = compareVersions(ytdlpInfo.version, latestVersion) < 0;
    }
  }

  return {
    ytdlp: {
      installed: ytdlpInfo.installed,
      version: ytdlpInfo.version,
      latestVersion,
      hasUpdate,
      installMethod: ytdlpInfo.installMethod,
    },
    ffmpeg: ffmpegInfo,
    ready: ytdlpInfo.installed && ffmpegInfo.installed && ffmpegInfo.hasH264,
    busy: Boolean(activeDependencyJob),
    checkedAt: Date.now(),
  };
}

export async function installOrUpdateDependency(
  target: DependencyTarget = "all",
): Promise<DependencyStatus> {
  if (activeDependencyJob) {
    return activeDependencyJob;
  }

  const job = (async () => {
    const current = await checkDependencies({ force: false });

    if (process.platform === "darwin") {
      await runMacDependencyAction(target, current);
    } else if (process.platform === "linux") {
      await runLinuxDependencyAction(target, current);
    } else {
      throw new Error(`当前系统（${process.platform}）暂不支持一键安装，请手动安装 yt-dlp 与 ffmpeg`);
    }

    latestYtdlpCache = null;
    return checkDependencies({ force: true });
  })();

  activeDependencyJob = job;
  try {
    return await job;
  } finally {
    if (activeDependencyJob === job) {
      activeDependencyJob = null;
    }
  }
}

async function runMacDependencyAction(
  target: DependencyTarget,
  current: DependencyStatus,
): Promise<void> {
  const wantYtdlp = target === "all" || target === "ytdlp";
  const wantFfmpeg = target === "all" || target === "ffmpeg";

  // 独立二进制安装的 yt-dlp 优先用自带的 -U 更新
  if (
    wantYtdlp &&
    current.ytdlp.installed &&
    current.ytdlp.installMethod === "standalone" &&
    !wantFfmpeg
  ) {
    await runBinary("yt-dlp", ["-U"]);
    return;
  }

  const toInstall: string[] = [];
  const toUpgrade: string[] = [];

  if (wantYtdlp) {
    if (!current.ytdlp.installed) {
      toInstall.push("yt-dlp");
    } else if (current.ytdlp.installMethod === "standalone") {
      await runBinary("yt-dlp", ["-U"]);
    } else if (current.ytdlp.hasUpdate || target === "ytdlp") {
      toUpgrade.push("yt-dlp");
    }
  }

  if (wantFfmpeg) {
    if (!current.ffmpeg.installed || !current.ffmpeg.hasH264) {
      toInstall.push("ffmpeg");
    } else if (target === "ffmpeg") {
      toUpgrade.push("ffmpeg");
    }
  }

  if (toInstall.length === 0 && toUpgrade.length === 0) {
    return;
  }

  const brewEnv = {
    ...process.env,
    NONINTERACTIVE: "1",
    HOMEBREW_NO_ENV_HINTS: "1",
  };

  if (toInstall.length > 0) {
    await runBrew(["install", ...toInstall], brewEnv);
  }
  if (toUpgrade.length > 0) {
    await runBrew(["upgrade", ...toUpgrade], brewEnv);
  }
}

async function runLinuxDependencyAction(
  target: DependencyTarget,
  current: DependencyStatus,
): Promise<void> {
  const wantYtdlp = target === "all" || target === "ytdlp";
  const wantFfmpeg = target === "all" || target === "ffmpeg";

  if (wantYtdlp) {
    if (current.ytdlp.installed && current.ytdlp.installMethod === "standalone") {
      await runBinary("yt-dlp", ["-U"]);
    } else if (!current.ytdlp.installed || current.ytdlp.hasUpdate || target === "ytdlp") {
      await downloadStandaloneYtdlp();
    }
  }

  if (wantFfmpeg && (!current.ffmpeg.installed || !current.ffmpeg.hasH264)) {
    throw new Error("Linux 安装完整版 ffmpeg 需要管理员权限，请在终端执行：bash scripts/setup.sh");
  }
}

async function downloadStandaloneYtdlp(): Promise<void> {
  const binDir = path.join(os.homedir(), ".local", "bin");
  await fs.promises.mkdir(binDir, { recursive: true });
  const targetPath = path.join(binDir, "yt-dlp");
  const response = await fetch(YTDLP_LINUX_BINARY_URL, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(`下载 yt-dlp 失败（HTTP ${response.status}）`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  await fs.promises.writeFile(targetPath, buffer, { mode: 0o755 });
  await fs.promises.chmod(targetPath, 0o755);

  const currentPath = process.env.PATH || "";
  if (!currentPath.split(path.delimiter).includes(binDir)) {
    process.env.PATH = `${binDir}${path.delimiter}${currentPath}`;
  }
}

async function runBrew(args: string[], env: NodeJS.ProcessEnv): Promise<RunResult> {
  try {
    return await runBinary("brew", args, env);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new Error("未检测到 Homebrew，请先安装 Homebrew（https://brew.sh）或手动安装依赖");
    }
    throw error;
  }
}

async function probeYtdlp(): Promise<{
  installed: boolean;
  version?: string;
  installMethod?: "homebrew" | "standalone" | "other";
}> {
  try {
    const result = await runBinary("yt-dlp", ["--version"]);
    const version = result.stdout.trim().split(/\r?\n/)[0]?.trim();
    const installMethod = await detectYtdlpInstallMethod();
    return { installed: true, version: version || undefined, installMethod };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { installed: false };
    }
    return { installed: false };
  }
}

async function probeFfmpeg(): Promise<{
  installed: boolean;
  version?: string;
  hasH264: boolean;
}> {
  try {
    const versionRes = await runBinary("ffmpeg", ["-version"]);
    const firstLine = versionRes.stdout.trim().split(/\r?\n/)[0] || "";
    const match = firstLine.match(/ffmpeg version\s+([^\s]+)/i);
    const version = match?.[1] || firstLine || undefined;
    const decodersRes = await runBinary("ffmpeg", ["-hide_banner", "-decoders"]);
    // 匹配带 H.264 视频解码器的行，如： " V....D h264                 H.264 / AVC ..."
    const hasH264 = /^\s+V[A-Z.]{5}\s+h264\s/m.test(decodersRes.stdout);
    return { installed: true, version, hasH264 };
  } catch {
    return { installed: false, hasH264: false };
  }
}

async function detectYtdlpInstallMethod(): Promise<"homebrew" | "standalone" | "other"> {
  try {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const result = await runBinary(whichCmd, ["yt-dlp"]);
    const binPath = result.stdout.trim().split(/\r?\n/)[0]?.trim();
    if (!binPath) return "other";
    let realPath = binPath;
    try {
      realPath = fs.realpathSync(binPath);
    } catch {
      realPath = binPath;
    }
    if (realPath.includes("/homebrew/") || realPath.includes("/Cellar/")) {
      return "homebrew";
    }
    if (
      binPath === "/usr/local/bin/yt-dlp" ||
      binPath.endsWith("/.local/bin/yt-dlp")
    ) {
      return "standalone";
    }
    return "other";
  } catch {
    return "other";
  }
}

async function fetchLatestYtdlpVersion(force?: boolean): Promise<string | undefined> {
  const now = Date.now();
  if (!force && latestYtdlpCache && now - latestYtdlpCache.fetchedAt < LATEST_VERSION_TTL_MS) {
    return latestYtdlpCache.version;
  }

  try {
    const response = await fetch(YTDLP_RELEASES_API, {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      return latestYtdlpCache?.version;
    }
    const payload = (await response.json()) as { tag_name?: string };
    const version = payload.tag_name?.trim();
    latestYtdlpCache = { version, fetchedAt: now };
    return version;
  } catch {
    return latestYtdlpCache?.version;
  }
}

function runBinary(
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: env || process.env,
    });
    let stdout = "";
    let stderr = "";

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(error);
    });
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(new Error(stderr.trim() || stdout.trim() || `${command} 退出码 ${code}`));
    });
  });
}
