import { ExternalLink } from 'lucide-react';
import { buildYoutubeWatchAtUrl, secondsToHms } from '../utils/lectureLogic';

interface TimestampActionProps {
  seconds: number;
  externalVideoId?: string;
  onSeekAndPlay: (seconds: number) => void;
  label?: string;
  className?: string;
  ariaLabel?: string;
}

export function TimestampAction({
  seconds,
  externalVideoId,
  onSeekAndPlay,
  label,
  className = '',
  ariaLabel,
}: TimestampActionProps) {
  const display = label ?? `[${secondsToHms(seconds)}]`;

  if (externalVideoId) {
    const href = buildYoutubeWatchAtUrl(externalVideoId, seconds);
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={ariaLabel || `於 YouTube 新分頁開啟 ${secondsToHms(seconds)}`}
        title="影片無法嵌入，點擊於 YouTube 該時間點開啟"
        className={`inline-flex items-center gap-1 ${className}`}
      >
        <span>{display}</span>
        <ExternalLink className="w-3 h-3 shrink-0 opacity-80" />
      </a>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onSeekAndPlay(seconds)}
      aria-label={ariaLabel || `從 ${secondsToHms(seconds)} 開始播放`}
      className={className}
    >
      {display}
    </button>
  );
}
