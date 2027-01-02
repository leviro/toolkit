import type { ToolDescriptor } from '@leviro/toolkit-core';

const VERSION = '0.2.2';

/**
 * Static catalog metadata for the audio builders. `pure: true` — these
 * functions perform no I/O and spawn nothing; execution requires an injected
 * FfmpegRunner (see the README).
 */
export const manifest: ToolDescriptor[] = [
  {
    id: 'audio.trim',
    package: '@leviro/toolkit-audio',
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
        format: {
          type: 'string',
          enum: ['mp3', 'wav', 'ogg', 'opus', 'flac', 'aac', 'm4a', 'wma', 'amr', 'aiff'],
        },
        bitrateKbps: { type: 'number', minimum: 8, maximum: 1536 },
        sampleRateHz: { type: 'integer', minimum: 4000, maximum: 384000 },
        channels: { type: 'integer', minimum: 1, maximum: 16 },
        copy: { type: 'boolean' },
      },
      oneOf: [{ required: ['endSec'] }, { required: ['durationSec'] }],
    },
  },
  {
    id: 'audio.extract',
    package: '@leviro/toolkit-audio',
    version: VERSION,
    runtimes: ['browser', 'node', 'worker'],
    pure: true,
    inputSchema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['mp3', 'wav', 'ogg', 'opus', 'flac', 'aac', 'm4a', 'wma', 'amr', 'aiff'],
        },
        bitrateKbps: { type: 'number', minimum: 8, maximum: 1536 },
        sampleRateHz: { type: 'integer', minimum: 4000, maximum: 384000 },
        channels: { type: 'integer', minimum: 1, maximum: 16 },
      },
    },
  },
  {
    id: 'audio.convert',
    package: '@leviro/toolkit-audio',
    version: VERSION,
    runtimes: ['browser', 'node', 'worker'],
    pure: true,
    inputSchema: {
      type: 'object',
      required: ['format'],
      properties: {
        format: {
          type: 'string',
          enum: ['mp3', 'wav', 'ogg', 'opus', 'flac', 'aac', 'm4a', 'wma', 'amr', 'aiff'],
        },
        bitrateKbps: { type: 'number', minimum: 8, maximum: 1536 },
        sampleRateHz: { type: 'integer', minimum: 4000, maximum: 384000 },
        channels: { type: 'integer', minimum: 1, maximum: 16 },
      },
    },
  },
  {
    id: 'audio.voiceNote',
    package: '@leviro/toolkit-audio',
    version: VERSION,
    runtimes: ['browser', 'node', 'worker'],
    pure: true,
    inputSchema: {
      type: 'object',
      properties: {
        bitrateKbps: { type: 'number', minimum: 8, maximum: 1536 },
        mono: { type: 'boolean' },
        sampleRateHz: { type: 'integer', minimum: 4000, maximum: 384000 },
        channels: { type: 'integer', minimum: 1, maximum: 16 },
        application: { type: 'string', enum: ['voip', 'audio'] },
      },
    },
  },
];

export default manifest;
