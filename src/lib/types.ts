export type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiError };

export type ApiErrorCode =
  | "BAD_REQUEST"
  | "INVALID_URL"
  | "UNSUPPORTED_URL"
  | "UNSUPPORTED_FILE"
  | "YTDLP_NOT_FOUND"
  | "YTDLP_FAILED"
  | "TASK_NOT_FOUND"
  | "FILE_NOT_FOUND"
  | "TASK_FAILED"
  | "INTERNAL_ERROR";

export type ApiError = {
  code: ApiErrorCode;
  message: string;
  detail?: string;
};

export type VideoFormat = {
  id: string;
  label: string;
  ext?: string;
  resolution?: string;
  height?: number;
  fps?: number;
  filesize?: number;
  hasAudio: boolean;
  hasVideo: boolean;
};

export type VideoInfo = {
  url: string;
  title: string;
  thumbnail?: string;
  duration?: number;
  formats: VideoFormat[];
  browserMedia?: BrowserMedia;
};

export type BrowserMedia = {
  sourceUrl: string;
  videoUrl: string;
  audioUrl?: string;
  referer?: string;
  origin?: string;
  userAgent?: string;
};

export type DownloadStatus = "pending" | "running" | "done" | "failed";
export type RecordStatus =
  | "created"
  | "parsing"
  | "parsed"
  | "parse_failed"
  | DownloadStatus;

export type DownloadTask = {
  id: string;
  url: string;
  browserMedia?: BrowserMedia;
  formatId?: string;
  status: DownloadStatus;
  progress: number;
  speed?: string;
  eta?: string;
  filename?: string;
  fileId?: string;
  fileSize?: number;
  error?: string;
  createdAt: number;
  updatedAt: number;
};

export type HistoryItem = {
  id: string;
  taskId?: string;
  url?: string;
  browserMedia?: BrowserMedia;
  title: string;
  thumbnail?: string;
  duration?: number;
  status: RecordStatus;
  progress: number;
  formats?: VideoFormat[];
  formatId?: string;
  fileId?: string;
  filename?: string;
  fileSize?: number;
  error?: string;
  source: "download" | "recovered" | "upload";
  createdAt: number;
  updatedAt: number;
};

export type DownloadRequest = {
  url?: unknown;
  formatId?: unknown;
  title?: unknown;
  thumbnail?: unknown;
  duration?: unknown;
};

export type ParseRequest = {
  url?: unknown;
};

export type DependencyTarget = "all" | "ytdlp" | "ffmpeg";

export type DependencyStatus = {
  ytdlp: {
    installed: boolean;
    version?: string;
    latestVersion?: string;
    hasUpdate: boolean;
    installMethod?: "homebrew" | "standalone" | "other";
  };
  ffmpeg: {
    installed: boolean;
    version?: string;
    hasH264: boolean;
  };
  ready: boolean;
  busy: boolean;
  checkedAt: number;
};

export function ok<T>(data: T): ApiResponse<T> {
  return { ok: true, data };
}

export function fail(
  code: ApiErrorCode,
  message: string,
  detail?: string,
): ApiResponse<never> {
  return { ok: false, error: { code, message, detail } };
}
