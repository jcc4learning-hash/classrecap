export interface PlayerController {
  seek(seconds: number): void;
  play(): void;
  pause(): void;
  getCurrentTime(): number;
  setRate(rate: number): void;
  onTimeUpdate(cb: (seconds: number) => void): () => void;
  destroy(): void;
}

export interface AudioElementLike {
  currentTime: number;
  playbackRate: number;
  duration: number;
  paused: boolean;
  play(): Promise<void> | void;
  pause(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface HtmlAudioControllerOptions {
  onPlayStateChange?: (isPlaying: boolean) => void;
  onDurationChange?: (durationSeconds: number) => void;
  onRateChange?: (rate: number) => void;
}

export class HtmlAudioController implements PlayerController {
  private readonly audio: AudioElementLike;
  private readonly timeListeners = new Set<(seconds: number) => void>();
  private readonly options: HtmlAudioControllerOptions;
  private readonly onTimeUpdateEvent: () => void;
  private readonly onPlayEvent: () => void;
  private readonly onPauseEvent: () => void;
  private readonly onEndedEvent: () => void;
  private readonly onMetadataEvent: () => void;
  private readonly onRateChangeEvent: () => void;
  private destroyed = false;

  constructor(audio: AudioElementLike, options: HtmlAudioControllerOptions = {}) {
    this.audio = audio;
    this.options = options;

    this.onTimeUpdateEvent = () => {
      const t = this.getCurrentTime();
      this.emitTime(t);
    };
    this.onPlayEvent = () => this.options.onPlayStateChange?.(true);
    this.onPauseEvent = () => this.options.onPlayStateChange?.(false);
    this.onEndedEvent = () => this.options.onPlayStateChange?.(false);
    this.onMetadataEvent = () => {
      const d = this.audio.duration;
      if (Number.isFinite(d) && d > 0) {
        this.options.onDurationChange?.(d);
      }
    };
    this.onRateChangeEvent = () => {
      if (Number.isFinite(this.audio.playbackRate) && this.audio.playbackRate > 0) {
        this.options.onRateChange?.(this.audio.playbackRate);
      }
    };

    this.audio.addEventListener('timeupdate', this.onTimeUpdateEvent);
    this.audio.addEventListener('play', this.onPlayEvent);
    this.audio.addEventListener('pause', this.onPauseEvent);
    this.audio.addEventListener('ended', this.onEndedEvent);
    this.audio.addEventListener('loadedmetadata', this.onMetadataEvent);
    this.audio.addEventListener('ratechange', this.onRateChangeEvent);
  }

  private emitTime(seconds: number): void {
    for (const cb of this.timeListeners) {
      cb(seconds);
    }
  }

  seek(seconds: number): void {
    const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    this.audio.currentTime = safe;
    this.emitTime(safe);
  }

  play(): void {
    try {
      const res = this.audio.play();
      if (res && typeof (res as Promise<void>).catch === 'function') {
        (res as Promise<void>).catch(() => {});
      }
    } catch {
      // ignore autoplay blocks
    }
  }

  pause(): void {
    this.audio.pause();
  }

  getCurrentTime(): number {
    const t = this.audio.currentTime;
    return Number.isFinite(t) && t >= 0 ? t : 0;
  }

  setRate(rate: number): void {
    if (Number.isFinite(rate) && rate > 0) {
      this.audio.playbackRate = rate;
    }
  }

  onTimeUpdate(cb: (seconds: number) => void): () => void {
    this.timeListeners.add(cb);
    return () => {
      this.timeListeners.delete(cb);
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.audio.removeEventListener('timeupdate', this.onTimeUpdateEvent);
    this.audio.removeEventListener('play', this.onPlayEvent);
    this.audio.removeEventListener('pause', this.onPauseEvent);
    this.audio.removeEventListener('ended', this.onEndedEvent);
    this.audio.removeEventListener('loadedmetadata', this.onMetadataEvent);
    this.audio.removeEventListener('ratechange', this.onRateChangeEvent);
    this.timeListeners.clear();
  }
}

export interface YouTubePlayerLike {
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  pauseVideo(): void;
  getCurrentTime(): number;
  setPlaybackRate(suggestedRate: number): void;
  getAvailablePlaybackRates?(): number[];
  getDuration?(): number;
  getPlayerState?(): number;
}

export interface YouTubeControllerOptions {
  pollIntervalMs?: number;
  onPlayStateChange?: (isPlaying: boolean) => void;
  onDurationChange?: (durationSeconds: number) => void;
  onAvailableRatesChange?: (rates: number[]) => void;
  onRateChange?: (rate: number) => void;
}

export class YouTubeController implements PlayerController {
  private readonly player: YouTubePlayerLike;
  private readonly timeListeners = new Set<(seconds: number) => void>();
  private readonly options: YouTubeControllerOptions;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private lastReportedTime = -1;
  private destroyed = false;

  constructor(player: YouTubePlayerLike, options: YouTubeControllerOptions = {}) {
    this.player = player;
    this.options = options;

    const intervalMs = Math.max(50, options.pollIntervalMs ?? 500);
    this.pollTimer = setInterval(() => {
      this.pollOnce();
    }, intervalMs);
  }

  private emitTime(seconds: number): void {
    this.lastReportedTime = seconds;
    for (const cb of this.timeListeners) {
      cb(seconds);
    }
  }

  pollOnce(): void {
    if (this.destroyed) return;
    const t = this.getCurrentTime();
    if (t !== this.lastReportedTime) {
      this.emitTime(t);
    }
  }

  handleReady(): void {
    if (this.destroyed) return;
    const d = this.player.getDuration?.();
    if (typeof d === 'number' && Number.isFinite(d) && d > 0) {
      this.options.onDurationChange?.(d);
    }
    const rates = this.player.getAvailablePlaybackRates?.();
    if (Array.isArray(rates) && rates.length > 0) {
      this.options.onAvailableRatesChange?.(rates);
    }
    this.pollOnce();
  }

  handleStateChange(ytState: number): void {
    if (this.destroyed) return;
    // YT.PlayerState.PLAYING === 1, PAUSED === 2, ENDED === 0
    if (ytState === 1) {
      this.options.onPlayStateChange?.(true);
    } else if (ytState === 2 || ytState === 0) {
      this.options.onPlayStateChange?.(false);
    }
    this.pollOnce();
  }

  handlePlaybackRateChange(newRate: number): void {
    if (this.destroyed) return;
    if (Number.isFinite(newRate) && newRate > 0) {
      this.options.onRateChange?.(newRate);
    }
  }

  seek(seconds: number): void {
    const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    this.player.seekTo(safe, true);
    this.emitTime(safe);
  }

  play(): void {
    this.player.playVideo();
  }

  pause(): void {
    this.player.pauseVideo();
  }

  getCurrentTime(): number {
    try {
      const t = this.player.getCurrentTime();
      return Number.isFinite(t) && t >= 0 ? t : 0;
    } catch {
      return 0;
    }
  }

  setRate(rate: number): void {
    if (Number.isFinite(rate) && rate > 0) {
      this.player.setPlaybackRate(rate);
      this.options.onRateChange?.(rate);
    }
  }

  onTimeUpdate(cb: (seconds: number) => void): () => void {
    this.timeListeners.add(cb);
    return () => {
      this.timeListeners.delete(cb);
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.timeListeners.clear();
  }
}
