import { NextResponse } from "next/server";
import { listDownloadHistory, updateHistoryById } from "@/lib/history";
import { isActiveTask } from "@/lib/tasks";
import { fail, ok } from "@/lib/types";
import type { HistoryItem } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STALE_ERROR = "下载进程已中断，可重新下载续传";

export async function GET() {
  try {
    const items = await listDownloadHistory();
    await markStaleTasks(items);
    return NextResponse.json(ok({ items }));
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取任务列表失败";
    return NextResponse.json(fail("INTERNAL_ERROR", "读取任务列表失败", message), {
      status: 500,
    });
  }
}

/**
 * 服务重启或进程被杀后，历史里的 pending/running 已经没有真实任务在跑。
 * 这里统一改成可重试的失败态，避免页面一直卡在「下载中」。
 */
async function markStaleTasks(items: HistoryItem[]): Promise<void> {
  const stale = items.filter(
    (item) =>
      (item.status === "pending" || item.status === "running") && !isActiveTask(item.taskId),
  );

  await Promise.all(
    stale.map(async (item) => {
      item.status = "failed";
      item.error = STALE_ERROR;
      await updateHistoryById(item.id, { status: "failed", error: STALE_ERROR });
    }),
  );
}
