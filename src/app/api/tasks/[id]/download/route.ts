import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { getHistoryItem } from "@/lib/history";
import { getStorageDir } from "@/lib/storage";
import { createDownloadTask } from "@/lib/tasks";
import { fail, ok } from "@/lib/types";
import { validateFormatId, ValidationError } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type DownloadTaskRequest = {
  formatId?: unknown;
};

export async function POST(request: Request, { params }: { params: { id: string } }) {
  let body: DownloadTaskRequest;
  try {
    body = (await request.json()) as DownloadTaskRequest;
  } catch {
    return NextResponse.json(fail("BAD_REQUEST", "请求体不是合法 JSON"), { status: 400 });
  }

  try {
    const item = await getHistoryItem(params.id);
    if (!item || !item.url) {
      return NextResponse.json(fail("TASK_NOT_FOUND", "任务不存在"), { status: 404 });
    }
    if (item.status !== "parsed" && item.status !== "failed") {
      return NextResponse.json(fail("BAD_REQUEST", "当前任务状态不能发起下载"), { status: 400 });
    }

    const formatId = validateFormatId(body.formatId) || item.formatId || item.formats?.[0]?.id;
    const task = await createDownloadTask({
      historyId: item.id,
      url: item.url,
      formatId,
      title: item.title,
      thumbnail: item.thumbnail,
      duration: item.duration,
      browserMedia: item.browserMedia,
      // 中断任务若还留有半成品文件，复用原 fileId 让 yt-dlp 续传。
      fileId: await findPartialFileId(item.fileId),
    });

    return NextResponse.json(ok({ taskId: task.id, task }));
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json(fail("BAD_REQUEST", error.message), { status: 400 });
    }
    const message = error instanceof Error ? error.message : "创建下载任务失败";
    return NextResponse.json(fail("INTERNAL_ERROR", "创建下载任务失败", message), { status: 500 });
  }
}

/** 只在中途文件确实存在且非空时才复用 fileId，避免误把完整文件当半成品。 */
async function findPartialFileId(fileId?: string): Promise<string | undefined> {
  if (!fileId) return undefined;
  const candidate = path.join(getStorageDir(), `${fileId}.mp4`);
  try {
    const stat = await fs.stat(candidate);
    return stat.size > 0 ? fileId : undefined;
  } catch {
    return undefined;
  }
}
