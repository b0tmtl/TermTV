export type PlayerStatus = 'idle' | 'loading' | 'buffering' | 'playing' | 'paused' | 'ended' | 'error';

export interface Track {
  index: number;
  language: string;
  label: string;
}

export interface PlayerEvents {
  status(s: PlayerStatus): void;
  time(seconds: number): void;
  subtitle(text: string): void;
  error(message: string): void;
  tracks(): void;
  /** How full the buffer is while loading (0-100). Not every engine reports it. */
  buffering?(percent: number): void;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LoadOptions {
  live: boolean;
  /** Start position in seconds (VOD resume). */
  startAt?: number;
  /** Seconds buffered before playback starts; 0 or absent = the engine's default. */
  bufferSeconds?: number;
}

/** What is being played, for the "stream info" panel. Everything the engine doesn't know is absent. */
export interface StreamInfo {
  width?: number;
  height?: number;
  video?: string;
  audio?: string;
  /** Bits per second the stream needs. */
  bitrate?: number;
  /** Bits per second the connection delivers. */
  bandwidth?: number;
  /** Seconds already downloaded ahead. */
  buffered?: number;
  droppedFrames?: number;
}

export interface PlayerEngine {
  readonly name: string;
  /** The TV may take the decoder away while the app is in the background: close, then open again. */
  readonly closeInBackground?: boolean;
  info?(): StreamInfo;
  load(url: string, opts: LoadOptions): Promise<void>;
  play(): void;
  pause(): void;
  stop(): void;
  seek(seconds: number): void;
  time(): number;
  duration(): number;
  /** null = full screen; otherwise a window in 1920x1080 coordinates (live preview). */
  setRect(rect: Rect | null): void;
  setAspect(mode: 'fit' | 'fill' | 'stretch'): void;
  audioTracks(): Track[];
  textTracks(): Track[];
  selectAudio(index: number): void;
  /** -1 = subtitles off. */
  selectText(index: number): void;
  currentAudio(): number;
  currentText(): number;
  /** Playback speed; returns the speed actually applied (engines don't all support every rate). */
  setSpeed(rate: number): number;
  destroy(): void;
}
