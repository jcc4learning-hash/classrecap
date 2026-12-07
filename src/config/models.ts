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

  /** API 呼叫最大自動重試次數（指數退避 + 隨機抖動） */
  MAX_RETRIES: 5,

  /** 單次分塊上傳大小（8 MB，避免超過 Cloud Run 單次請求 32 MB 上限） */
  UPLOAD_CHUNK_BYTES: 8 * 1024 * 1024,

  /** 支援上傳的音訊副檔名 */
  SUPPORTED_EXTENSIONS: ['mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac'] as const,
} as const;
