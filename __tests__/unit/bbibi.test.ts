import {
  buildStreamUrl,
  extractMovieTitle,
  extractPlayPageUrl,
  extractStreamPath,
  isBbibiUrl,
} from "@/lib/bbibi";

describe("bbibi 页面解析", () => {
  it("识别 bbibi.cc 站点链接", () => {
    expect(isBbibiUrl("https://www.bbibi.cc/video/?230640-0-0.html")).toBe(true);
    expect(isBbibiUrl("https://bbibi.cc/video/?1-0-0.html")).toBe(true);
    expect(isBbibiUrl("https://example.com/video/?230640-0-0.html")).toBe(false);
    expect(isBbibiUrl("not-a-url")).toBe(false);
  });

  it("提取 var now 指向的播放页地址", () => {
    const html = `<script>var vid="230640"; var now="https://svip.ryplay15.com/share/fb89705ae6d743bf1e848c206e16a1d7";</script>`;
    expect(extractPlayPageUrl(html)).toBe(
      "https://svip.ryplay15.com/share/fb89705ae6d743bf1e848c206e16a1d7",
    );
  });

  it("var now 直接是 m3u8 时也能提取", () => {
    const html = `<script>var now="https://bfikuncdn.com/20221223/M9ghDP0B/index.m3u8";</script>`;
    expect(extractPlayPageUrl(html)).toBe("https://bfikuncdn.com/20221223/M9ghDP0B/index.m3u8");
  });

  it("兼容 var main 形式的 m3u8 路径", () => {
    const html = `<script>var main = "\\/20250428\\/727_89384450\\/index.m3u8?sign=495a8d";</script>`;
    expect(extractStreamPath(html)).toBe("/20250428/727_89384450/index.m3u8?sign=495a8d");
  });

  it("兼容 const url 形式的 m3u8 路径", () => {
    const html = `<script>const url = "/20250322/786_61b4a64b/index.m3u8?sign=433af3"</script>`;
    expect(extractStreamPath(html)).toBe("/20250322/786_61b4a64b/index.m3u8?sign=433af3");
  });

  it("播放页没有 m3u8 时返回 undefined", () => {
    expect(extractStreamPath("<html><body>no player</body></html>")).toBeUndefined();
  });

  it("从 title 中提取片名并去掉站点后缀", () => {
    expect(extractMovieTitle("<title>陷阱：致命的诱惑在线播放-爱情片-4K在线</title>")).toBe(
      "陷阱：致命的诱惑",
    );
    expect(extractMovieTitle("<title>女人本色2007在线播放-剧情片-4K在线</title>")).toBe(
      "女人本色2007",
    );
    expect(extractMovieTitle("<title>色即是空2015在线播放</title>")).toBe("色即是空2015");
    expect(extractMovieTitle("<html></html>")).toBeUndefined();
  });

  it("相对路径按播放页域名拼成完整地址", () => {
    expect(
      buildStreamUrl(
        "https://vip.dytt-live.com/share/2eacc82231f2e62f9acb38bece54635e",
        "/20250509/6156_2eacc822/index.m3u8?sign=04b8",
      ),
    ).toBe("https://vip.dytt-live.com/20250509/6156_2eacc822/index.m3u8?sign=04b8");
  });
});
