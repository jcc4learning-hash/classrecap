/**
 * ============================================================================
 * 模型與分段處理集中設定區（方便日後直接更換模型名稱或調整參數）
 * ============================================================================
 */
export const APP_CONFIG = {
  /** 逐字稿轉錄模型：支援長音訊輸入的 Flash 等級模型，兼顧速度與成本 */
  TRANSCRIPTION_MODEL: 'gemini-4-hydrogen',

  /** 重點整理模型：純文字結構化摘要 */
  SUMMARY_MODEL: 'gemini-4-hydrogen',

  /** 模擬考題與批改模型：支援進階推理與出題 */
  QUIZ_MODEL: 'gemini-4-hydrogen',

  /** 批判性思考與蘇格拉底式回饋模型 */
  CRITICAL_THINKING_MODEL: 'gemini-4-hydrogen',

  /** 長音檔預設每段秒數（10 分鐘 = 600 秒） */
  SEGMENT_DURATION_SECONDS: 600,

  /** 相鄰片段前後重疊秒數（15 秒，避免跨段句子被切斷） */
  SEGMENT_OVERLAP_SECONDS: 15,

  /** 當模型回傳被截斷（MAX_TOKENS）時，自動細分的子片段長度（5 分鐘 = 300 秒） */
  FALLBACK_SPLIT_SECONDS: 300,

  /** 單次 API 呼叫逾時時間（毫秒，3 分鐘） */
  API_TIMEOUT_MS: 180_000,

  /** 單一段落背景轉錄總逾時上限（毫秒，15 分鐘，含所有重試） */
  SEGMENT_JOB_TIMEOUT_MS: 15 * 60 * 1000,

  /** 前端輪詢轉錄背景工作狀態間隔（毫秒，3 秒） */
  JOB_POLL_INTERVAL_MS: 3_000,

  /** 伺服器音檔與分塊上傳暫存保留時間（毫秒，6 小時） */
  SESSION_TTL_MS: 6 * 60 * 60 * 1000,

  /** 伺服器定期清理檢查間隔（毫秒，10 分鐘） */
  CLEANUP_INTERVAL_MS: 10 * 60 * 1000,

  /** 已完成或失敗之背景轉錄工作保留時間（毫秒，30 分鐘） */
  COMPLETED_JOB_TTL_MS: 30 * 60 * 1000,

  /** 單次處理流程遇伺服器暫存過期時，最多自動重傳次數 */
  MAX_AUTO_REUPLOADS: 2,

  /** API 呼叫最大自動重試次數（指數退避 + 隨機抖動） */
  MAX_RETRIES: 5,

  /** 單次分塊上傳大小（8 MB，避免超過 Cloud Run 單次請求 32 MB 上限） */
  UPLOAD_CHUNK_BYTES: 8 * 1024 * 1024,

  /** 考題與批判性思考分析使用的逐字稿與重點組合上限字元數 */
  ANALYSIS_CONTEXT_MAX_CHARS: 200_000,

  /** 遠端連結下載單檔大小上限（1 GB，可依需求調整） */
  REMOTE_AUDIO_MAX_BYTES: 1024 * 1024 * 1024,

  /** 遠端下載總逾時時間（毫秒，20 分鐘） */
  REMOTE_DOWNLOAD_TIMEOUT_MS: 20 * 60 * 1000,

  /** 遠端下載無進展逾時時間（毫秒，60 秒無資料即中止） */
  REMOTE_DOWNLOAD_STALL_MS: 60 * 1000,

  /** 遠端網址與轉址最多允許轉址次數 */
  REMOTE_MAX_REDIRECTS: 5,

  /** 測試模式僅處理前 5 分鐘秒數 */
  TEST_MODE_DURATION_SECONDS: 300,

  /** YouTube 免費方案每日處理上限參考秒數（8 小時） */
  YOUTUBE_FREE_DAILY_LIMIT_SECONDS: 8 * 3600,

  /** 支援上傳的音訊副檔名 */
  SUPPORTED_EXTENSIONS: ['mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac'] as const,
} as const;

export interface ModelCapabilities {
  audioFile: boolean;
  youtube: boolean;
  structuredJson: boolean;
  thinking: boolean;
  textAnalysis: boolean;
}

export type ModelUsablePurpose = 'transcription' | 'analysis';

export interface ModelPreset {
  id: string;
  label: string;
  note?: string;
  supports: ModelCapabilities;
  usableFor: readonly ModelUsablePurpose[];
}

/** 已從預設選單移除、不應再延續套用的舊模型 ID */
export const DEPRECATED_REMOVED_MODELS: ReadonlySet<string> = new Set([
  'gemini-3.5-transcribe',
]);

/**
 * 可換用的 Gemini 模型清單（供額度用完時於暫停卡片切換，使用者可自行在此新增或於介面輸入其他經伺服器核准的模型名稱）
 */
export const MODEL_PRESETS: readonly ModelPreset[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'gemini-4-hydrogen（目前預設・標準均衡）',
    supports: {
      audioFile: true,
      youtube: true,
      structuredJson: true,
      thinking: true,
      textAnalysis: true,
    },
    usableFor: ['transcription', 'analysis'],
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'gemini-3.1-flash-lite（輕量快速・未經本 App 實測，換用後請先用測試模式確認）',
    note: '未經本 App 實測，換用後請先用測試模式確認。',
    supports: {
      audioFile: true,
      youtube: true,
      structuredJson: true,
      thinking: true,
      textAnalysis: true,
    },
    usableFor: ['transcription', 'analysis'],
  },
] as const;

