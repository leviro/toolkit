import type { ToolDescriptor } from '@leviro/toolkit-core';

const VERSION = '0.2.1';

/**
 * Static catalog metadata. The builders are `pure: true` (no I/O, spawns
 * nothing); the runners are `pure: false` and name the engine they need —
 * an external FFmpeg binary (node) or a caller-supplied @ffmpeg/ffmpeg
 * instance (browser). Nothing here implies an engine ships with the package.
 */
export const manifest: ToolDescriptor[] = [
  {
    id: 'video.mute',
    package: '@leviro/toolkit-video',
    version: VERSION,
    runtimes: ['browser', 'node', 'worker'],
    pure: true,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    id: 'video.trim',
    package: '@leviro/toolkit-video',
    version: VERSION,
    runtimes: ['browser', 'node', 'worker'],
    pure: true,
    defaultLimits: { maxSeconds: 86_400 },
    inputSchema: {
      type: 'object',
      required: ['startSec'],
      properties: {
        startSec: { type: 'number', minimum: 0 },
        endSec: { type: 'number', minimum: 0 },
        durationSec: { type: 'number', minimum: 0 },
        copy: { type: 'boolean' },
        format: { type: 'string', enum: ['mp4', 'webm'] },
        quality: { type: 'string', enum: ['high', 'medium', 'low'] },
        maxHeightPx: { type: 'integer', minimum: 144, maximum: 4320 },
      },
      oneOf: [{ required: ['endSec'] }, { required: ['durationSec'] }],
    },
  },
  {
    id: 'video.convert',
    package: '@leviro/toolkit-video',
    version: VERSION,
    runtimes: ['browser', 'node', 'worker'],
    pure: true,
    inputSchema: {
      type: 'object',
      required: ['format'],
      properties: {
        format: { type: 'string', enum: ['mp4', 'webm'] },
        quality: { type: 'string', enum: ['high', 'medium', 'low'] },
        maxHeightPx: { type: 'integer', minimum: 144, maximum: 4320 },
        videoBitrateKbps: { type: 'number', minimum: 16, maximum: 50000 },
        audioBitrateKbps: { type: 'number', minimum: 8, maximum: 1536 },
      },
    },
  },
  {
    id: 'video.runner.node',
    package: '@leviro/toolkit-video',
    version: VERSION,
    runtimes: ['node'],
    pure: false,
    defaultLimits: {
      maxInputBytes: 262_144_000,
      maxOutputBytes: 536_870_912,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from @leviro/toolkit-video/node-ffmpeg. Executes a caller-installed external ffmpeg binary (never bundled).',
      properties: {
        ffmpegPath: { type: 'string' },
        killGraceMs: { type: 'number', minimum: 0 },
      },
    },
  },
  {
    id: 'video.runner.browser',
    package: '@leviro/toolkit-video',
    version: VERSION,
    runtimes: ['browser', 'worker'],
    pure: false,
    defaultLimits: {
      maxInputBytes: 262_144_000,
      maxOutputBytes: 262_144_000,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from @leviro/toolkit-video/browser-ffmpeg. Wraps a caller-supplied optional peer "@ffmpeg/ffmpeg" (>=0.12 <0.13) instance; never bundles or loads it automatically.',
      properties: {
        maxInputBytes: { type: 'number', minimum: 1 },
        maxOutputBytes: { type: 'number', minimum: 1 },
      },
    },
  },
];

export default manifest;
