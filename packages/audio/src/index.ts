export {
  type ConvertAudioOptions,
  convertAudio,
  type EncodeOptions,
  type ExtractAudioOptions,
  extractAudio,
  type FfmpegPlan,
  INPUT_TOKEN,
  type OpusApplication,
  OUTPUT_TOKEN,
  type TrimAudioOptions,
  toVoiceNote,
  trimAudio,
  type VoiceNoteOptions,
} from './args.js';
export {
  AUDIO_FORMATS,
  type AudioFormat,
  codecFor,
  isAudioFormat,
} from './formats.js';
export { MAX_SECONDS } from './limits.js';
export type {
  FfmpegRunLimits,
  FfmpegRunner,
  FfmpegRunOptions,
} from './runner.js';
