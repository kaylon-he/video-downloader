import { NextRequest, NextResponse } from "next/server";
import { fail, ok, type DependencyTarget } from "@/lib/types";
import { checkDependencies, installOrUpdateDependency } from "@/lib/ytdlp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_TARGETS = new Set<DependencyTarget>(["all", "ytdlp", "ffmpeg"]);

export async function GET(request: NextRequest) {
  try {
    const force = request.nextUrl.searchParams.get("force") === "1";
    const status = await checkDependencies({ force });
    return NextResponse.json(ok(status));
  } catch (error) {
    const detail = error instanceof Error ? error.message : "未知错误";
    return NextResponse.json(
      fail("INTERNAL_ERROR", "检查运行依赖失败", detail),
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  let target: DependencyTarget = "all";
  try {
    const body = (await request.json().catch(() => ({}))) as { target?: unknown };
    if (typeof body.target === "string" && ALLOWED_TARGETS.has(body.target as DependencyTarget)) {
      target = body.target as DependencyTarget;
    } else if (body.target !== undefined) {
      return NextResponse.json(
        fail("BAD_REQUEST", "不支持的依赖目标，仅允许 all、ytdlp 或 ffmpeg"),
        { status: 400 },
      );
    }
  } catch {
    return NextResponse.json(fail("BAD_REQUEST", "请求体不是合法 JSON"), { status: 400 });
  }

  try {
    const status = await installOrUpdateDependency(target);
    return NextResponse.json(ok(status));
  } catch (error) {
    const detail = error instanceof Error ? error.message : "未知错误";
    return NextResponse.json(
      fail("INTERNAL_ERROR", "安装或更新依赖失败", detail),
      { status: 500 },
    );
  }
}
