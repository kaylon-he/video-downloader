"use client";

import { ChangeEvent, DragEvent, FormEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ApiResponse, DependencyStatus, DependencyTarget, HistoryItem, RecordStatus } from "@/lib/types";

type ActiveTab = "download" | "upload";

type HomeProps = {
  searchParams?: Record<string, string | string[] | undefined>;
};

export default function Home({ searchParams }: HomeProps) {
  const [input, setInput] = useState("");
  const [items, setItems] = useState<HistoryItem[]>([]);
  const taskListRevision = useRef(0);
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [uploadItems, setUploadItems] = useState<HistoryItem[]>([]);
  const uploadListRevision = useRef(0);
  const [formatById, setFormatById] = useState<Record<string, string>>({});
  const [activeTab, setActiveTab] = useState<ActiveTab>(
    () => (searchParams?.tab === "upload" ? "upload" : "download"),
  );
  const [loading, setLoading] = useState(true);
  const [uploadLoading, setUploadLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [uploadSubmitting, setUploadSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadSpeed, setUploadSpeed] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState("");
  const [uploadError, setUploadError] = useState("");
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [playingItem, setPlayingItem] = useState<HistoryItem | null>(null);
  const [deps, setDeps] = useState<DependencyStatus | null>(null);
  const [depsBusy, setDepsBusy] = useState(false);
  const [depsError, setDepsError] = useState("");
  const [depsNotice, setDepsNotice] = useState("");
  const [showDepsModal, setShowDepsModal] = useState(false);
  const [dismissedUpdate, setDismissedUpdate] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeCount = useMemo(
    () => items.filter((item) => ["parsing", "pending", "running"].includes(item.status)).length,
    [items],
  );

  const inputLineCount = useMemo(
    () =>
      input
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean).length,
    [input],
  );

  const statusText = useMemo(() => {
    if (activeTab === "upload") {
      if (uploadLoading) return "读取上传视频";
      return `${uploadItems.length} 个上传视频`;
    }
    if (loading) return "读取下载任务";
    if (activeCount > 0) return `${activeCount} 个下载任务运行中`;
    return `${items.length} 个下载任务`;
  }, [activeCount, activeTab, items.length, loading, uploadItems.length, uploadLoading]);

  const isCurrentTabLoading = activeTab === "upload" ? uploadLoading : loading;

  useEffect(() => {
    void loadTasks();
    void loadUploads();
    void loadDependencies();
  }, []);

  useEffect(() => {
    const syncActiveTabFromUrl = () => {
      const url = new URL(window.location.href);
      const tab = url.searchParams.get("tab");
      const nextTab: ActiveTab = tab === "upload" ? "upload" : "download";

      if (tab !== nextTab) {
        url.searchParams.set("tab", nextTab);
        window.history.replaceState(window.history.state, "", url);
      }

      setActiveTab(nextTab);
    };

    syncActiveTabFromUrl();
    window.addEventListener("popstate", syncActiveTabFromUrl);
    return () => window.removeEventListener("popstate", syncActiveTabFromUrl);
  }, []);

  function selectTab(tab: ActiveTab) {
    setActiveTab(tab);
    const url = new URL(window.location.href);
    if (url.searchParams.get("tab") === tab) {
      return;
    }
    url.searchParams.set("tab", tab);
    window.history.pushState(window.history.state, "", url);
  }

  useEffect(() => {
    if (activeCount === 0) {
      return;
    }
    const timer = window.setInterval(() => {
      void loadTasks();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [activeCount]);

  async function loadTasks() {
    const revision = ++taskListRevision.current;
    setLoading(true);
    try {
      const response = await fetch("/api/tasks");
      const payload = (await response.json()) as ApiResponse<{ items: HistoryItem[] }>;
      if (payload.ok && revision === taskListRevision.current) {
        setItems(payload.data.items);
      }
    } finally {
      setLoading(false);
    }
  }

  async function loadUploads() {
    const requestRevision = uploadListRevision.current;
    setUploadLoading(true);
    try {
      const response = await fetch("/api/uploads");
      const payload = (await response.json()) as ApiResponse<{ items: HistoryItem[] }>;
      if (!response.ok || !payload.ok) {
        setUploadError(payload.ok ? "读取上传列表失败" : payload.error.detail || payload.error.message);
        return;
      }
      if (requestRevision === uploadListRevision.current) {
        setUploadItems(payload.data.items);
      }
    } catch (listFailure) {
      setUploadError(listFailure instanceof Error ? listFailure.message : "读取上传列表失败");
    } finally {
      setUploadLoading(false);
    }
  }

  async function loadDependencies(force = false) {
    try {
      const response = await fetch(force ? "/api/dependencies?force=1" : "/api/dependencies");
      if (!response.ok) return;
      const payload = (await response.json()) as ApiResponse<DependencyStatus>;
      if (!payload.ok) return;
      setDeps(payload.data);
      if (!payload.data.ready) {
        setShowDepsModal(true);
      }
    } catch {
      // 依赖检测不阻塞主页面使用
    }
  }

  async function handleDependencyAction(target: DependencyTarget) {
    setDepsError("");
    setDepsNotice("");
    setDepsBusy(true);
    try {
      const response = await fetch("/api/dependencies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target }),
      });
      const payload = (await response.json()) as ApiResponse<DependencyStatus>;
      if (!response.ok || !payload.ok) {
        setDepsError(payload.ok ? "安装或更新依赖失败" : payload.error.detail || payload.error.message);
        return;
      }
      setDeps(payload.data);
      if (payload.data.ready) {
        setShowDepsModal(false);
      }
      if (target === "ytdlp") {
        setDepsNotice(
          payload.data.ytdlp.version
            ? `yt-dlp 已更新至 ${payload.data.ytdlp.version}`
            : "yt-dlp 更新完成",
        );
      } else if (payload.data.ready) {
        setDepsNotice("运行依赖（yt-dlp 与 ffmpeg）已安装就绪");
      }
    } catch (actionError) {
      setDepsError(actionError instanceof Error ? actionError.message : "网络异常，请重试");
    } finally {
      setDepsBusy(false);
    }
  }

  async function refreshCurrentTab() {
    if (activeTab === "upload") {
      await loadUploads();
      return;
    }
    await loadTasks();
  }

  async function handleCreateTasks(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSubmitting(true);

    const response = await fetch("/api/tasks/parse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ urls: input }),
    });
    const payload = (await response.json()) as ApiResponse<{ items: HistoryItem[] }>;

    setSubmitting(false);
    if (!payload.ok) {
      setError(payload.error.detail || payload.error.message);
      return;
    }

    setInput("");
    await loadTasks();
  }

  async function handleDownload(item: HistoryItem) {
    setError("");
    const formatId = formatById[item.id] || item.formatId || item.formats?.[0]?.id || "";
    const response = await fetch(`/api/tasks/${item.id}/download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ formatId }),
    });
    const payload = (await response.json()) as ApiResponse<unknown>;
    if (!payload.ok) {
      setError(payload.error.detail || payload.error.message);
      return;
    }
    await loadTasks();
  }

  async function handleRetryParse(item: HistoryItem) {
    setError("");
    const response = await fetch(`/api/tasks/${item.id}`, { method: "POST" });
    const payload = (await response.json()) as ApiResponse<unknown>;
    if (!payload.ok) {
      setError(payload.error.detail || payload.error.message);
      return;
    }
    await loadTasks();
  }

  async function handleDelete(item: HistoryItem) {
    const isActive = ["parsing", "pending", "running"].includes(item.status);
    const confirmed = window.confirm(
      isActive ? "删除后会停止当前任务并清理本地文件，确认删除？"
        : item.fileId ? "删除后会同时移除本地视频文件，确认删除？" : "确认删除这条任务？",
    );
    if (!confirmed) {
      return;
    }

    setError("");
    setDeletingIds((current) => new Set(current).add(item.id));
    try {
      const response = await fetch(`/api/tasks/${item.id}`, { method: "DELETE" });
      const payload = (await response.json()) as ApiResponse<unknown>;
      if (!payload.ok) {
        setError(payload.error.detail || payload.error.message);
        return;
      }
      taskListRevision.current += 1;
      setItems((current) => current.filter((record) => record.id !== item.id));
      if (playingItem?.id === item.id) setPlayingItem(null);
      await loadTasks();
    } catch {
      setError("删除失败，请检查网络后重试");
    } finally {
      setDeletingIds((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
    }
  }

  function handleUploadFilesChange(event: ChangeEvent<HTMLInputElement>) {
    setUploadError("");
    setUploadFiles(Array.from(event.target.files || []));
  }

  function handleDragOver(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    if (!uploadSubmitting) {
      setIsDragging(true);
    }
  }

  function handleDragLeave(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setIsDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setIsDragging(false);
    if (uploadSubmitting) {
      return;
    }
    const droppedFiles = Array.from(event.dataTransfer.files || []);
    if (droppedFiles.length > 0) {
      setUploadError("");
      setUploadFiles(droppedFiles);
    }
  }

  function handleClearSelectedFiles() {
    setUploadFiles([]);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setUploadError("");
    if (uploadFiles.length === 0) {
      setUploadError("请选择要上传的视频文件");
      return;
    }

    setUploadSubmitting(true);
    setUploadProgress(0);
    setUploadSpeed(0);
    const formData = new FormData();
    uploadFiles.forEach((file) => formData.append("videos", file));

    try {
      const payload = await new Promise<ApiResponse<{ items: HistoryItem[] }>>((resolve, reject) => {
        const request = new XMLHttpRequest();
        let sentBytes = 0;
        let previousBytes = 0;
        let previousTime = performance.now();
        const speedTimer = window.setInterval(() => {
          const now = performance.now();
          setUploadSpeed(Math.max(0, (sentBytes - previousBytes) * 1000 / Math.max(1, now - previousTime)));
          previousBytes = sentBytes;
          previousTime = now;
        }, 500);
        request.open("POST", "/api/uploads");
        request.upload.addEventListener("progress", (progressEvent) => {
          sentBytes = progressEvent.loaded;
          if (progressEvent.lengthComputable) {
            setUploadProgress(Math.min(100, Math.round((progressEvent.loaded / progressEvent.total) * 100)));
          }
        });
        request.upload.addEventListener("load", () => {
          window.clearInterval(speedTimer);
          setUploadSpeed(0);
          setUploadProgress(100);
        });
        request.addEventListener("loadend", () => window.clearInterval(speedTimer));
        request.addEventListener("load", () => {
          let responsePayload: ApiResponse<{ items: HistoryItem[] }>;
          try {
            responsePayload = JSON.parse(request.responseText) as ApiResponse<{ items: HistoryItem[] }>;
          } catch {
            reject(new Error("服务器返回了无法识别的响应"));
            return;
          }
          if (request.status < 200 || request.status >= 300) {
            reject(new Error(responsePayload.ok ? `上传失败（${request.status}）` : responsePayload.error.detail || responsePayload.error.message));
            return;
          }
          resolve(responsePayload);
        });
        request.addEventListener("error", () => reject(new Error("网络连接中断，上传未完成")));
        request.addEventListener("abort", () => reject(new Error("上传已取消")));
        request.send(formData);
      });

      if (!payload.ok) {
        setUploadError(payload.error.detail || payload.error.message);
        uploadListRevision.current += 1;
        void loadUploads();
        return;
      }

      uploadListRevision.current += 1;
      setUploadItems((current) => {
        const uploadedIds = new Set(payload.data.items.map((item) => item.id));
        return [...payload.data.items, ...current.filter((item) => !uploadedIds.has(item.id))]
          .sort((a, b) => b.updatedAt - a.updatedAt);
      });
      setUploadFiles([]);
      form.reset();
      setUploadProgress(100);
      void loadUploads();
    } catch (uploadFailure) {
      setUploadError(uploadFailure instanceof Error ? uploadFailure.message : "上传视频失败，请重试");
      uploadListRevision.current += 1;
      void loadUploads();
    } finally {
      setUploadSubmitting(false);
    }
  }

  async function handleDeleteUpload(item: HistoryItem) {
    const confirmed = window.confirm("删除后会同时移除本地上传视频文件，确认删除？");
    if (!confirmed) {
      return;
    }

    setUploadError("");
    const response = await fetch(`/api/uploads/${item.id}`, {
      method: "DELETE",
    });
    const payload = (await response.json()) as ApiResponse<unknown>;
    if (!payload.ok) {
      setUploadError(payload.error.detail || payload.error.message);
      return;
    }
    uploadListRevision.current += 1;
    setUploadItems((current) => current.filter((currentItem) => currentItem.id !== item.id));
    if (playingItem?.id === item.id) {
      setPlayingItem(null);
    }
    await loadUploads();
  }

  return (
    <main className="min-h-screen px-4 py-5 text-[var(--color-fg)] sm:px-6 sm:py-7 lg:px-8">
      <div className="mx-auto flex min-h-[calc(100vh-56px)] w-full max-w-5xl flex-col gap-5">
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--color-border)] bg-white/90 px-5 py-4 shadow-[0_1px_2px_rgba(15,23,20,0.04)] backdrop-blur-sm">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[var(--color-brand)] to-[var(--color-brand-strong)] text-white shadow-sm">
              <BrandIcon />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg font-semibold tracking-tight text-[var(--color-fg)] sm:text-xl">
                Video Downloader
              </h1>
              <div className="status-line mt-0.5 flex items-center gap-2 text-xs text-[var(--color-muted)] sm:text-sm">
                <span className="relative flex h-2 w-2 shrink-0">
                  {activeCount > 0 ? (
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--color-brand)] opacity-75" />
                  ) : null}
                  <span
                    className={`relative inline-flex h-2 w-2 rounded-full ${
                      activeCount > 0 ? "bg-[var(--color-brand)]" : "bg-[var(--color-subtle)]"
                    }`}
                  />
                </span>
                <span className="truncate">{statusText}</span>
              </div>
            </div>
          </div>

          <button
            className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] px-3.5 text-sm font-medium text-[var(--color-fg)] shadow-sm transition hover:border-[var(--color-border-strong)] hover:bg-[var(--color-bg)] active:scale-[0.98]"
            onClick={() => void refreshCurrentTab()}
            type="button"
          >
            <RefreshIcon spinning={isCurrentTabLoading} />
            <span>刷新</span>
          </button>
        </header>

        {deps && !deps.ready && !showDepsModal ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-4 py-3 text-sm text-[var(--color-warning)]">
            <div className="flex min-w-0 items-center gap-2">
              <AlertIcon className="h-4 w-4 shrink-0" />
              <span className="min-w-0">
                检测到运行依赖未就绪（
                {[
                  !deps.ytdlp.installed ? "缺少 yt-dlp" : null,
                  !deps.ffmpeg.installed
                    ? "缺少 ffmpeg"
                    : !deps.ffmpeg.hasH264
                      ? "ffmpeg 缺少 H.264 解码器"
                      : null,
                ]
                  .filter(Boolean)
                  .join("、")}
                ），点击即可下载安装。
              </span>
            </div>
            <button
              className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--color-warning)] px-3.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
              disabled={depsBusy}
              onClick={() => setShowDepsModal(true)}
              type="button"
            >
              <DownloadIcon />
              <span>下载安装依赖</span>
            </button>
          </div>
        ) : null}

        {deps?.ready && deps.ytdlp.hasUpdate && !dismissedUpdate ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--color-info-border)] bg-[var(--color-info-bg)] px-4 py-3 text-sm text-[var(--color-info)]">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium">
                检测到 yt-dlp 有新版本（{deps.ytdlp.version} → {deps.ytdlp.latestVersion}），升级可减少 YouTube 等平台解析失败
              </span>
              {depsError ? (
                <span className="text-xs text-[var(--color-danger)]">{depsError}</span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[var(--color-brand)] px-3.5 text-xs font-semibold text-white transition hover:bg-[var(--color-brand-strong)] disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
                disabled={depsBusy}
                onClick={() => void handleDependencyAction("ytdlp")}
                type="button"
              >
                <RefreshIcon spinning={depsBusy} />
                <span>{depsBusy ? "更新中…" : "立即更新"}</span>
              </button>
              <button
                className="inline-flex min-h-9 items-center rounded-lg px-2.5 text-xs font-medium text-[var(--color-muted)] transition hover:bg-white/70 hover:text-[var(--color-fg)] sm:text-sm"
                disabled={depsBusy}
                onClick={() => setDismissedUpdate(true)}
                type="button"
              >
                暂不提示
              </button>
            </div>
          </div>
        ) : null}

        {depsNotice ? (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--color-success-border)] bg-[var(--color-success-bg)] px-4 py-3 text-sm text-[var(--color-success)]">
            <span className="font-medium">{depsNotice}</span>
            <button
              aria-label="关闭提示"
              className="rounded-lg p-1 text-[var(--color-success)] transition hover:bg-white/60"
              onClick={() => setDepsNotice("")}
              type="button"
            >
              <CloseIcon />
            </button>
          </div>
        ) : null}

        <nav
          aria-label="页面功能"
          className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5"
        >
          <TabButton
            active={activeTab === "download"}
            count={items.length}
            icon={<DownloadTabIcon />}
            label="视频下载"
            onClick={() => selectTab("download")}
          />
          <TabButton
            active={activeTab === "upload"}
            count={uploadItems.length}
            icon={<UploadTabIcon />}
            label="视频上传"
            onClick={() => selectTab("upload")}
          />
        </nav>

        {activeTab === "download" ? (
          <>
            <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel)] p-5 shadow-[0_1px_3px_rgba(15,23,20,0.04)] sm:p-6">
              <form className="flex flex-col gap-4" onSubmit={handleCreateTasks}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-sm font-semibold text-[var(--color-fg)]" htmlFor="video-urls-input">
                    视频链接
                  </label>
                  <div className="flex items-center gap-2 text-xs text-[var(--color-muted)]">
                    {inputLineCount > 0 ? (
                      <>
                        <span className="rounded-full bg-[var(--color-brand-tint)] px-2.5 py-0.5 font-medium text-[var(--color-brand)] tabular-nums">
                          已输入 {inputLineCount} 条链接
                        </span>
                        <button
                          className="rounded-md px-2 py-0.5 text-[var(--color-muted)] transition hover:bg-[var(--color-surface)] hover:text-[var(--color-fg)]"
                          onClick={() => setInput("")}
                          type="button"
                        >
                          清空
                        </button>
                      </>
                    ) : (
                      <span>支持单条或多行批量粘贴</span>
                    )}
                  </div>
                </div>

                <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
                  <textarea
                    id="video-urls-input"
                    className="min-h-28 w-full resize-y rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-4 py-3 text-sm leading-relaxed text-[var(--color-fg)] placeholder:text-[var(--color-subtle)] outline-none transition focus:border-[var(--color-brand)] focus:bg-white focus:ring-4 focus:ring-[var(--color-brand-soft)] sm:text-base"
                    placeholder="每行一个链接，也可以只填一个链接"
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                  />
                  <button
                    className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-[var(--color-brand)] px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[var(--color-brand-strong)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 sm:text-base"
                    disabled={submitting || !input.trim()}
                    type="submit"
                  >
                    <SparkIcon />
                    <span>{submitting ? "创建中" : "创建解析任务"}</span>
                  </button>
                </div>
              </form>

              {error ? <ErrorBanner message={error} /> : null}
            </section>

            <section className="min-w-0 flex-1 rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel)] p-5 shadow-[0_1px_3px_rgba(15,23,20,0.04)] sm:p-6">
              <ListHeader loading={loading} title="下载列表" total={items.length} />

              {items.length > 0 ? (
                <div className="mt-5 grid gap-3.5">
                  {items.map((item) => (
                    <TaskCard
                      key={item.id}
                      item={item}
                      deleting={deletingIds.has(item.id)}
                      selectedFormat={formatById[item.id] || item.formatId || item.formats?.[0]?.id || ""}
                      onDownload={() => void handleDownload(item)}
                      onFormatChange={(formatId) =>
                        setFormatById((current) => ({ ...current, [item.id]: formatId }))
                      }
                      onRetryParse={() => void handleRetryParse(item)}
                      onDelete={() => void handleDelete(item)}
                      onPlay={() => setPlayingItem(item)}
                    />
                  ))}
                </div>
              ) : (
                <EmptyList
                  hint="在上方粘贴视频链接并点击「创建解析任务」开始下载"
                  label={loading ? "正在读取下载任务…" : "暂无下载任务"}
                />
              )}
            </section>
          </>
        ) : (
          <>
            <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel)] p-5 shadow-[0_1px_3px_rgba(15,23,20,0.04)] sm:p-6">
              <form className="flex flex-col gap-4" onSubmit={handleUpload}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--color-fg)]">本地视频</span>
                  {uploadFiles.length > 0 && !uploadSubmitting ? (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="rounded-full bg-[var(--color-brand-tint)] px-2.5 py-0.5 font-medium text-[var(--color-brand)] tabular-nums">
                        {uploadFiles.length} 个文件待上传
                      </span>
                      <button
                        className="rounded-md px-2 py-0.5 text-[var(--color-muted)] transition hover:bg-[var(--color-surface)] hover:text-[var(--color-fg)]"
                        onClick={handleClearSelectedFiles}
                        type="button"
                      >
                        清除
                      </button>
                    </div>
                  ) : (
                    <span className="text-xs text-[var(--color-muted)]">支持 mp4、mkv、webm、mov、m4v</span>
                  )}
                </div>

                <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
                  <label
                    className={`group relative flex min-h-28 cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-5 py-5 text-center transition ${
                      isDragging
                        ? "border-[var(--color-brand)] bg-[var(--color-brand-tint)]"
                        : "border-[var(--color-border-strong)] bg-[var(--color-bg)] hover:border-[var(--color-brand)] hover:bg-[var(--color-brand-tint)]"
                    } ${uploadSubmitting ? "cursor-not-allowed opacity-70" : ""}`}
                    onDragLeave={handleDragLeave}
                    onDragOver={handleDragOver}
                    onDrop={handleDrop}
                  >
                    <input
                      ref={fileInputRef}
                      accept="video/*,.mp4,.mkv,.webm,.mov,.m4v"
                      className="sr-only"
                      disabled={uploadSubmitting}
                      multiple
                      onChange={handleUploadFilesChange}
                      type="file"
                    />
                    <div className="mb-2 grid h-10 w-10 place-items-center rounded-full bg-white text-[var(--color-brand)] shadow-sm ring-1 ring-[var(--color-border)] transition group-hover:scale-105">
                      <UploadCloudIcon />
                    </div>
                    <p className="text-sm font-medium text-[var(--color-fg)]">
                      点击选择或拖拽视频文件到此处
                    </p>
                    <p className="mt-1 text-xs text-[var(--color-muted)]">
                      {uploadFiles.length > 0
                        ? `已选择 ${uploadFiles.length} 个文件，共 ${formatBytes(uploadFiles.reduce((sum, file) => sum + file.size, 0))}`
                        : "支持多选批量上传，上传后可直接在线播放"}
                    </p>
                  </label>

                  <button
                    className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-[var(--color-brand)] px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[var(--color-brand-strong)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 sm:text-base"
                    disabled={uploadSubmitting || uploadFiles.length === 0}
                    type="submit"
                  >
                    <UploadTabIcon />
                    <span>{uploadSubmitting ? "上传中" : "上传视频"}</span>
                  </button>
                </div>

                {uploadFiles.length > 0 && !uploadSubmitting ? (
                  <div className="flex flex-wrap gap-2">
                    {uploadFiles.map((file, index) => (
                      <span
                        key={`${file.name}-${file.size}-${index}`}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 py-1 text-xs text-[var(--color-fg)]"
                      >
                        <FilmIcon />
                        <span className="truncate max-w-[220px]">{file.name}</span>
                        <span className="shrink-0 text-[var(--color-muted)] tabular-nums">
                          {formatBytes(file.size)}
                        </span>
                      </span>
                    ))}
                  </div>
                ) : null}

                {uploadSubmitting ? (
                  <div
                    className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-4"
                    aria-live="polite"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="font-medium text-[var(--color-fg)]">
                        {uploadProgress >= 100 ? "文件已传完，正在保存记录…" : "正在上传视频…"}
                      </span>
                      <span className="font-medium text-[var(--color-brand)] tabular-nums">
                        {uploadProgress < 100 ? `上传速度 ${formatBytes(uploadSpeed)}/s · ` : ""}{uploadProgress}%
                      </span>
                    </div>
                    <div
                      aria-label="上传进度"
                      aria-valuemax={100}
                      aria-valuemin={0}
                      aria-valuenow={uploadProgress}
                      className="h-2.5 overflow-hidden rounded-full bg-[var(--color-track)]"
                      role="progressbar"
                    >
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[var(--color-brand)] to-[var(--color-success)] transition-[width] duration-200"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                  </div>
                ) : null}
              </form>

              {uploadError ? <ErrorBanner message={uploadError} /> : null}
            </section>

            <section className="min-w-0 flex-1 rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel)] p-5 shadow-[0_1px_3px_rgba(15,23,20,0.04)] sm:p-6">
              <ListHeader loading={uploadLoading} title="上传列表" total={uploadItems.length} />

              {uploadItems.length > 0 ? (
                <div className="mt-5 grid gap-3.5">
                  {uploadItems.map((item) => (
                    <TaskCard
                      key={item.id}
                      item={item}
                      selectedFormat=""
                      onDownload={() => undefined}
                      onFormatChange={() => undefined}
                      onRetryParse={() => undefined}
                      onDelete={() => void handleDeleteUpload(item)}
                      onPlay={() => setPlayingItem(item)}
                    />
                  ))}
                </div>
              ) : (
                <EmptyList
                  hint="选择或拖拽本地视频文件即可上传并在网页内播放"
                  label={uploadLoading ? "正在读取上传视频…" : "暂无上传视频"}
                />
              )}
            </section>
          </>
        )}
        {playingItem?.fileId ? (
          <PlayerDialog item={playingItem} onClose={() => setPlayingItem(null)} />
        ) : null}
        {deps && !deps.ready && showDepsModal ? (
          <DependencyDialog
            busy={depsBusy}
            deps={deps}
            error={depsError}
            onClose={() => {
              if (!depsBusy) {
                setShowDepsModal(false);
              }
            }}
            onInstall={() => void handleDependencyAction("all")}
          />
        ) : null}
      </div>
    </main>
  );
}

function DependencyDialog({
  deps,
  busy,
  error,
  onInstall,
  onClose,
}: {
  deps: DependencyStatus;
  busy: boolean;
  error: string;
  onInstall: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  const ffmpegStatusText = !deps.ffmpeg.installed
    ? "未安装"
    : !deps.ffmpeg.hasH264
      ? "缺少 H.264 解码器"
      : `已就绪${deps.ffmpeg.version ? ` (${deps.ffmpeg.version})` : ""}`;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/50 px-4 py-6 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="运行依赖检查"
    >
      <div
        className="animate-modal-in w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel)] p-6 text-[var(--color-fg)] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">需要下载运行依赖</h2>
            <p className="mt-1 text-sm text-[var(--color-muted)]">
              视频解析、下载与合并依赖以下组件，点击下方按钮即可自动下载安装。
            </p>
          </div>
          <button
            aria-label="关闭"
            className="rounded-lg p-1.5 text-[var(--color-muted)] transition hover:bg-[var(--color-bg)] hover:text-[var(--color-fg)] disabled:opacity-40"
            disabled={busy}
            onClick={onClose}
            type="button"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="mt-5 grid gap-3">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-4 py-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold">yt-dlp</div>
              <p className="text-xs text-[var(--color-muted)]">用于解析视频链接并下载音视频流</p>
            </div>
            <span
              className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                deps.ytdlp.installed
                  ? "border-[var(--color-success-border)] bg-[var(--color-success-bg)] text-[var(--color-success)]"
                  : "border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]"
              }`}
            >
              {deps.ytdlp.installed ? `已就绪${deps.ytdlp.version ? ` (${deps.ytdlp.version})` : ""}` : "未安装"}
            </span>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-4 py-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold">ffmpeg</div>
              <p className="text-xs text-[var(--color-muted)]">用于合并音视频、提取封面和视频时长</p>
            </div>
            <span
              className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                deps.ffmpeg.installed && deps.ffmpeg.hasH264
                  ? "border-[var(--color-success-border)] bg-[var(--color-success-bg)] text-[var(--color-success)]"
                  : "border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]"
              }`}
            >
              {ffmpegStatusText}
            </span>
          </div>
        </div>

        {busy ? (
          <p className="mt-4 text-xs text-[var(--color-brand)]">
            正在下载并安装依赖，首次安装可能需要 1～2 分钟，请勿关闭页面…
          </p>
        ) : null}

        {error ? <ErrorBanner message={error} /> : null}

        <div className="mt-6 flex flex-wrap items-center justify-end gap-2.5">
          <button
            className="min-h-10 rounded-xl border border-[var(--color-border)] bg-white px-4 text-sm font-medium text-[var(--color-fg)] transition hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
            disabled={busy}
            onClick={onClose}
            type="button"
          >
            稍后再说
          </button>
          <button
            className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[var(--color-brand)] px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-[var(--color-brand-strong)] disabled:cursor-not-allowed disabled:opacity-50"
            disabled={busy}
            onClick={onInstall}
            type="button"
          >
            {busy ? <RefreshIcon spinning /> : <DownloadIcon />}
            <span>{busy ? "正在下载安装…" : "一键下载安装"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-4 py-3 text-sm text-[var(--color-danger)]">
      <AlertIcon />
      <span className="min-w-0 [overflow-wrap:anywhere]">{message}</span>
    </div>
  );
}

function TabButton({
  active,
  count,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  count: number;
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-pressed={active}
      className={`flex min-h-12 w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition sm:min-h-[52px] sm:text-base ${
        active
          ? "bg-[var(--color-panel)] text-[var(--color-fg)] shadow-sm ring-1 ring-black/5"
          : "text-[var(--color-muted)] hover:bg-white/70 hover:text-[var(--color-fg)]"
      }`}
      onClick={onClick}
      type="button"
    >
      <span className={active ? "text-[var(--color-brand)]" : "text-[var(--color-subtle)]"}>{icon}</span>
      <span>{label}</span>
      <span
        className={`rounded-full px-2 py-0.5 text-xs font-medium tabular-nums ${
          active
            ? "bg-[var(--color-brand-tint)] text-[var(--color-brand)]"
            : "bg-[var(--color-border)] text-[var(--color-muted)]"
        }`}
      >
        {count}
      </span>
    </button>
  );
}

function ListHeader({ loading, title, total }: { loading: boolean; title: string; total: number }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--color-border)] pb-3.5">
      <div className="flex items-baseline gap-2.5">
        <h2 className="text-base font-semibold tracking-tight text-[var(--color-fg)] sm:text-lg">
          {title}
        </h2>
        <span className="text-xs font-medium text-[var(--color-muted)] tabular-nums sm:text-sm">
          {loading ? "读取中…" : `共 ${total} 条`}
        </span>
      </div>
    </div>
  );
}

function EmptyList({ label, hint }: { label: string; hint?: string }) {
  return (
    <div className="mt-5 flex min-h-[280px] flex-col items-center justify-center rounded-xl border border-dashed border-[var(--color-border-strong)] bg-[var(--color-bg)] px-4 py-10 text-center">
      <div className="mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-white text-[var(--color-subtle)] shadow-sm ring-1 ring-[var(--color-border)]">
        <FilmIcon className="h-6 w-6" />
      </div>
      <p className="text-sm font-medium text-[var(--color-fg)]">{label}</p>
      {hint ? <p className="mt-1 text-xs text-[var(--color-muted)]">{hint}</p> : null}
    </div>
  );
}

function TaskCard({
  item,
  deleting = false,
  selectedFormat,
  onDownload,
  onFormatChange,
  onRetryParse,
  onDelete,
  onPlay,
}: {
  item: HistoryItem;
  deleting?: boolean;
  selectedFormat: string;
  onDownload: () => void;
  onFormatChange: (formatId: string) => void;
  onRetryParse: () => void;
  onDelete: () => void;
  onPlay: () => void;
}) {
  const canChooseFormat = item.status === "parsed" && item.formats && item.formats.length > 0;
  const canDownload = item.status === "parsed" || item.status === "failed";
  const isActive = item.status === "parsing" || item.status === "pending" || item.status === "running";
  const isPlayable = item.status === "done" && Boolean(item.fileId);
  const progressValue = Math.round(item.progress || 0);

  return (
    <article className="group grid gap-4 rounded-xl border border-[var(--color-border)] bg-white p-3.5 transition hover:border-[var(--color-border-strong)] hover:shadow-[0_4px_14px_rgba(15,23,20,0.06)] lg:grid-cols-[176px_minmax(0,1fr)_212px] lg:items-start">
      <Thumbnail
        duration={item.duration}
        onPlay={isPlayable && !deleting ? onPlay : undefined}
        playable={isPlayable}
        src={item.thumbnail}
      />

      <div className="min-w-0 flex flex-col justify-between">
        <div>
          <h3 className="line-clamp-2 min-w-0 [overflow-wrap:anywhere] text-base font-semibold leading-snug text-[var(--color-fg)]">
            {item.title}
          </h3>

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
            <StatusBadge status={item.status} />
            <span className="inline-flex items-center rounded-md bg-[var(--color-bg)] px-2 py-0.5 text-[var(--color-muted)] tabular-nums">
              {item.duration ? formatDuration(item.duration) : "未知时长"}
            </span>
            <span className="inline-flex items-center rounded-md bg-[var(--color-bg)] px-2 py-0.5 text-[var(--color-muted)] tabular-nums">
              {item.fileSize ? formatBytes(item.fileSize) : item.formats ? `${item.formats.length} 个格式` : "-"}
            </span>
            <span className="inline-flex items-center rounded-md bg-[var(--color-bg)] px-2 py-0.5 text-[var(--color-muted)] tabular-nums">
              {new Date(item.updatedAt).toLocaleString()}
            </span>
          </div>

          {item.url ? (
            <p className="mt-2 truncate font-mono text-[11px] text-[var(--color-subtle)]" title={item.url}>
              {item.url}
            </p>
          ) : null}

          {item.error ? (
            <div className="mt-2.5 flex items-start gap-1.5 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2.5 py-1.5 text-xs text-[var(--color-danger)]">
              <AlertIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{item.error}</span>
            </div>
          ) : null}
        </div>

        {isActive ? (
          <div className="mt-3">
            <div className="mb-1 flex items-center justify-between text-xs text-[var(--color-muted)]">
              <span>{statusLabel(item.status)}</span>
              <span className="font-medium text-[var(--color-brand)] tabular-nums">{progressValue}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-[var(--color-track)]">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[var(--color-brand)] to-[var(--color-success)] transition-[width] duration-300"
                style={{ width: `${Math.max(6, Math.min(100, item.progress || 8))}%` }}
              />
            </div>
          </div>
        ) : null}
      </div>

      <div className="grid min-w-0 gap-2 lg:w-[212px]">
        {canChooseFormat ? (
          <select
            aria-label="选择清晰度"
            className="h-10 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-xs font-medium text-[var(--color-fg)] outline-none transition focus:border-[var(--color-brand)] focus:bg-white focus:ring-4 focus:ring-[var(--color-brand-soft)] sm:text-sm"
            disabled={deleting}
            value={selectedFormat}
            onChange={(event) => onFormatChange(event.target.value)}
          >
            {item.formats?.map((format) => (
              <option key={format.id} value={format.id}>
                {format.label}
              </option>
            ))}
          </select>
        ) : null}

        {isPlayable ? (
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-1">
            <button
              className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-[var(--color-ink)] px-3.5 text-sm font-medium text-white shadow-sm transition hover:bg-[var(--color-ink-hover)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
              disabled={deleting}
              onClick={onPlay}
              type="button"
            >
              <PlayIcon />
              <span>播放</span>
            </button>
            <a
              className={`inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-[var(--color-brand)] px-3.5 text-sm font-medium text-white shadow-sm transition hover:bg-[var(--color-brand-strong)] active:scale-[0.98] ${
                deleting ? "pointer-events-none opacity-50" : ""
              }`}
              href={`/api/file/${item.fileId}`}
              aria-disabled={deleting}
              onClick={(event) => {
                if (deleting) event.preventDefault();
              }}
            >
              <DownloadIcon />
              <span>下载文件</span>
            </a>
          </div>
        ) : canDownload ? (
          <button
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-[var(--color-ink)] px-3.5 text-sm font-medium text-white shadow-sm transition hover:bg-[var(--color-ink-hover)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            disabled={deleting}
            onClick={onDownload}
            type="button"
          >
            <DownloadIcon />
            <span>{item.status === "failed" ? "重试下载" : "加入下载队列"}</span>
          </button>
        ) : item.status === "parse_failed" ? (
          <button
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border-strong)] bg-white px-3.5 text-sm font-medium text-[var(--color-fg)] transition hover:bg-[var(--color-bg)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            disabled={deleting}
            onClick={onRetryParse}
            type="button"
          >
            <RefreshIcon spinning={false} />
            <span>重新解析</span>
          </button>
        ) : null}

        <button
          className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-transparent bg-[var(--color-bg)] px-3.5 text-xs font-medium text-[var(--color-muted)] transition hover:border-[var(--color-danger-border)] hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
          disabled={deleting}
          onClick={onDelete}
          type="button"
        >
          <TrashIcon />
          <span>{deleting ? "删除中…" : "删除"}</span>
        </button>
      </div>
    </article>
  );
}

function StatusBadge({ status }: { status: RecordStatus }) {
  const styles: Record<RecordStatus, { badge: string; dot: string; pulse?: boolean }> = {
    created: {
      badge: "border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-muted)]",
      dot: "bg-[var(--color-subtle)]",
    },
    parsing: {
      badge: "border-[var(--color-info-border)] bg-[var(--color-info-bg)] text-[var(--color-info)]",
      dot: "bg-[var(--color-info)]",
      pulse: true,
    },
    parsed: {
      badge: "border-[var(--color-info-border)] bg-[var(--color-info-bg)] text-[var(--color-info)]",
      dot: "bg-[var(--color-info)]",
    },
    parse_failed: {
      badge: "border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]",
      dot: "bg-[var(--color-danger)]",
    },
    pending: {
      badge: "border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning)]",
      dot: "bg-[var(--color-warning)]",
    },
    running: {
      badge: "border-[var(--color-brand-soft)] bg-[var(--color-brand-tint)] text-[var(--color-brand)]",
      dot: "bg-[var(--color-brand)]",
      pulse: true,
    },
    done: {
      badge: "border-[var(--color-success-border)] bg-[var(--color-success-bg)] text-[var(--color-success)]",
      dot: "bg-[var(--color-success)]",
    },
    failed: {
      badge: "border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]",
      dot: "bg-[var(--color-danger)]",
    },
  };

  const style = styles[status];

  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium ${style.badge}`}>
      <span className="relative flex h-1.5 w-1.5">
        {style.pulse ? (
          <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${style.dot}`} />
        ) : null}
        <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${style.dot}`} />
      </span>
      <span>{statusLabel(status)}</span>
    </span>
  );
}

function PlayerDialog({ item, onClose }: { item: HistoryItem; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  if (!item.fileId) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/75 px-4 py-6 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
    >
      <div
        className="animate-modal-in w-full max-w-5xl overflow-hidden rounded-2xl border border-white/10 bg-[#141716] text-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-white sm:text-base">{item.title}</h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-white/60 tabular-nums">
              {item.duration ? <span>{formatDuration(item.duration)}</span> : null}
              {item.fileSize ? <span>{formatBytes(item.fileSize)}</span> : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <a
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-white/10 px-3 text-xs font-medium text-white transition hover:bg-white/20 sm:text-sm"
              href={`/api/file/${item.fileId}`}
            >
              <DownloadIcon />
              <span className="hidden sm:inline">下载文件</span>
            </a>
            <button
              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-medium text-white/90 transition hover:bg-white/15 sm:text-sm"
              onClick={onClose}
              type="button"
            >
              <CloseIcon />
              <span>关闭</span>
            </button>
          </div>
        </div>
        <div className="bg-black">
          <video
            autoPlay
            className="max-h-[75vh] w-full"
            controls
            playsInline
            poster={item.thumbnail}
            src={`/api/stream/${item.fileId}`}
          />
        </div>
      </div>
    </div>
  );
}

function Thumbnail({
  src,
  duration,
  playable,
  onPlay,
}: {
  src?: string;
  duration?: number;
  playable?: boolean;
  onPlay?: () => void;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const content =
    !src || failed ? (
      <div className="grid h-full w-full place-items-center bg-gradient-to-br from-[var(--color-surface)] to-[var(--color-bg)] text-[var(--color-subtle)]">
        <FilmIcon className="h-7 w-7 opacity-60" />
      </div>
    ) : (
      <>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          alt=""
          className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
          decoding="async"
          loading="lazy"
          onError={() => setFailed(true)}
          src={src}
        />
      </>
    );

  const badge = duration ? (
    <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm tabular-nums">
      {formatDuration(duration)}
    </span>
  ) : null;

  if (playable && onPlay) {
    return (
      <button
        aria-label="播放视频"
        className="group/thumb relative aspect-video w-full overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-left outline-none focus-visible:ring-4 focus-visible:ring-[var(--color-brand-soft)]"
        onClick={onPlay}
        type="button"
      >
        {content}
        <span className="absolute inset-0 grid place-items-center bg-black/0 transition group-hover/thumb:bg-black/30">
          <span className="grid h-10 w-10 scale-90 place-items-center rounded-full bg-black/70 text-white opacity-0 shadow-lg backdrop-blur-sm transition group-hover/thumb:scale-100 group-hover/thumb:opacity-100">
            <PlayIcon className="h-4 w-4 translate-x-0.5" />
          </span>
        </span>
        {badge}
      </button>
    );
  }

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]">
      {content}
      {badge}
    </div>
  );
}

function BrandIcon() {
  return (
    <svg aria-hidden="true" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14" />
    </svg>
  );
}

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className={`h-4 w-4 ${spinning ? "animate-spin" : ""}`}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M4 4v5h5M20 20v-5h-5M5.6 15A7 7 0 0 0 18.4 15M18.4 9A7 7 0 0 0 5.6 9"
      />
    </svg>
  );
}

function DownloadTabIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v12m0 0-4-4m4 4 4-4M4 19h16" />
    </svg>
  );
}

function UploadTabIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 16V4m0 0-4 4m4-4 4 4M4 19h16" />
    </svg>
  );
}

function UploadCloudIcon() {
  return (
    <svg aria-hidden="true" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M7 16a4 4 0 0 1-.88-7.903A5 5 0 1 1 15.9 6L16 6a5 5 0 0 1 1 9.9M12 12v8m0-8-3 3m3-3 3 3"
      />
    </svg>
  );
}

function SparkIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
    </svg>
  );
}

function PlayIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} fill="currentColor" viewBox="0 0 24 24">
      <path d="M8 5.14v14l11-7-11-7Z" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v10m0 0-3.5-3.5M12 15l3.5-3.5M5 19h14" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M6 7h12m-9 0V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-7 0 1 12a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1l1-12"
      />
    </svg>
  );
}

function FilmIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M7 5v14M17 5v14M3 9h4M17 9h4M3 15h4M17 15h4" />
    </svg>
  );
}

function AlertIcon({ className = "h-4 w-4 shrink-0 mt-0.5" }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <circle cx="12" cy="12" r="9" />
      <path strokeLinecap="round" d="M12 8v4m0 4h.01" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

function formatDuration(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const rest = safeSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  }
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)}KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

function statusLabel(status: RecordStatus): string {
  const labels: Record<RecordStatus, string> = {
    created: "已创建",
    parsing: "解析中",
    parsed: "已解析",
    parse_failed: "解析失败",
    pending: "排队中",
    running: "下载中",
    done: "已完成",
    failed: "下载失败",
  };
  return labels[status];
}
