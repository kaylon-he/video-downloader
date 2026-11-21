import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildDownloadArgs } from "@/lib/ytdlp";
import { cancelDownloadTask, createDownloadTask, isActiveTask } from "@/lib/tasks";

jest.mock("@/lib/ytdlp", () => {
  const actual = jest.requireActual("@/lib/ytdlp");
  return {
    ...actual,
    downloadVideo: jest.fn(
      (options: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    ),
  };
});
jest.mock("@/lib/media", () => ({
  probeDuration: jest.fn(async () => 1),
  ensureThumbnail: jest.fn(async () => undefined),
}));

let directory: string;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "video-task-active-"));
  process.env.DOWNLOAD_DIR = directory;
});

afterEach(async () => {
  // runTask 取消后仍可能异步写一次历史，删除目录时重试避免 ENOTEMPTY。
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  delete process.env.DOWNLOAD_DIR;
});

describe("中断任务检测", () => {
  it("内存里没有任务时视为已中断", () => {
    expect(isActiveTask(undefined)).toBe(false);
    expect(isActiveTask("不存在的任务")).toBe(false);
  });

  it("创建后在跑，取消后不再活跃", async () => {
    const task = await createDownloadTask({ url: "https://example.com/a.m3u8", title: "示例" });
    expect(isActiveTask(task.id)).toBe(true);

    await cancelDownloadTask(task.id);
    expect(isActiveTask(task.id)).toBe(false);
  });
});

describe("续传参数", () => {
  it("重试时带上 --continue 复用半成品文件", () => {
    const args = buildDownloadArgs({
      url: "https://example.com/a.m3u8",
      outputTemplate: "/tmp/a.%(ext)s",
      continueDownload: true,
    });
    expect(args).toContain("--continue");
  });

  it("普通下载不添加 --continue", () => {
    const args = buildDownloadArgs({
      url: "https://example.com/a.m3u8",
      outputTemplate: "/tmp/a.%(ext)s",
    });
    expect(args).not.toContain("--continue");
  });
});
