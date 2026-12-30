import { useEffect, useRef, useState } from "react";
import { signedPlaybackUrl } from "~/lib/video";

type Props = { videoId: string; onFinished: () => void };

function formatClock(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export default function VideoPlayer({ videoId, onFinished }: Props) {
  const ref = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState<string>();
  const [position, setPosition] = useState(0);

  useEffect(() => {
    signedPlaybackUrl(videoId).then(setSrc);
  }, [videoId]);

  return (
    <figure>
      <video
        ref={ref}
        src={src}
        controls
        onTimeUpdate={() => setPosition(ref.current?.currentTime ?? 0)}
        onEnded={onFinished}
      />
      <figcaption>{formatClock(position)}</figcaption>
    </figure>
  );
}
