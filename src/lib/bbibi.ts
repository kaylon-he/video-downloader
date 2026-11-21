/**
 * bbibi.cc 详情页解析。
 *
 * 该站是苹果CMS模板的影视聚合站，页面里没有可直接抓取的 <video> 标签，
 * 播放地址以 JS 变量形式写给第三方播放器：
 *   详情页  var now="https://<播放域名>/share/<hash>"
 *   播放页  var main = "/<日期>/<目录>/index.m3u8?sign=..."  （部分播放器用 const url）
 *   少数播放器的 var now 直接就是 m3u8。
 *
 * 这里只做「把页面里公开的播放地址读出来」，再交给 yt-dlp 解析下载。
 */

const REQUEST_TIMEOUT_MS = 15000;
const MAX_ATTEMPTS = 3;
const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type ResolvedStream = {
  pageUrl: string;
  streamUrl: string;
  title?: string;
};

/** 是否为 bbibi.cc 站点链接。 */
export function isBbibiUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return hostname === "bbibi.cc" || hostname.endsWith(".bbibi.cc");
  } catch {
    return false;
  }
}

/** 从详情页 HTML 中取出 var now 指向的播放页地址。 */
export function extractPlayPageUrl(html: string): string | undefined {
  const match = html.match(/var\s+now\s*=\s*["']([^"']+)["']/);
  return match?.[1]?.trim() || undefined;
}

/** 从播放页 HTML 中取出 m3u8 路径，兼容 var main / const url / let url 写法。 */
export function extractStreamPath(html: string): string | undefined {
  const match = html.match(
    /(?:var|let|const)\s+(?:main|url)\s*=\s*["']([^"']*\.m3u8[^"']*)["']/,
  );
  return match?.[1]?.replace(/\\\//g, "/").trim() || undefined;
}

/** 从 <title> 中提取片名，去掉「在线播放 / -爱情片-4K在线」这类站点后缀。 */
export function extractMovieTitle(html: string): string | undefined {
  const raw = html.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim();
  if (!raw) return undefined;

  const title = raw
    .split(/\s*[-_|]\s*/)[0]
    .replace(/(?:在线播放|在线观看|免费在线|高清在线|在线看)$/g, "")
    .trim();
  return title || undefined;
}

/** 把播放页里的相对路径拼成完整地址。 */
export function buildStreamUrl(base: string, reference: string): string {
  return new URL(reference, base).toString();
}

/**
 * 解析 bbibi.cc 链接，返回可交给 yt-dlp 的 m3u8 地址与片名。
 * 站点偶发断连，请求失败会重试。
 */
export async function resolveBbibi(url: string, signal?: AbortSignal): Promise<ResolvedStream> {
  const page = await fetchHtml(url, url, signal);
  const title = extractMovieTitle(page);

  const playUrl = extractPlayPageUrl(page);
  if (!playUrl) {
    throw new Error("未能从视频页面中定位播放地址");
  }

  const pageUrl = buildStreamUrl(url, playUrl);
  if (/\.m3u8(?:$|\?)/i.test(pageUrl)) {
    return { pageUrl, streamUrl: pageUrl, title };
  }

  const sharePage = await fetchHtml(pageUrl, url, signal);
  const streamPath = extractStreamPath(sharePage);
  if (!streamPath) {
    throw new Error("未能从播放页中定位 m3u8 地址");
  }

  const streamUrl = buildStreamUrl(pageUrl, streamPath);
  if (!/\/(?:[^/]*\.m3u8)/i.test(streamUrl)) {
    throw new Error("播放地址不是可下载的 m3u8 流");
  }
  return { pageUrl, streamUrl, title };
}

async function fetchHtml(
  target: string,
  referer: string,
  signal?: AbortSignal,
): Promise<string> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const response = await fetch(target, {
        redirect: "follow",
        signal: controller.signal,
        headers: {
          "user-agent": BROWSER_UA,
          referer,
          "accept-language": "zh-CN,zh;q=0.9",
          accept: "text/html,application/xhtml+xml",
        },
      });
      if (!response.ok) {
        throw new Error(`页面返回 HTTP ${response.status}`);
      }
      return await response.text();
    } catch (error) {
      lastError = error;
      signal?.throwIfAborted();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }

    await delay(500 * attempt);
  }

  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`视频页面请求失败：${reason}`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
