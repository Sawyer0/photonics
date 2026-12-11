import { z } from 'zod';

/** Twilio Media Streams protocol messages (bidirectional audio over `wss`). */

export const MAX_MEDIA_PAYLOAD_CHARS = 16_000;

const MediaFormatSchema = z.object({
  encoding: z.string(),
  sampleRate: z.number().int().positive(),
  channels: z.number().int().positive(),
});

export const MediaStreamConnectedSchema = z.object({
  event: z.literal('connected'),
  protocol: z.string().optional(),
  version: z.string().optional(),
});

export const MediaStreamStartSchema = z.object({
  event: z.literal('start'),
  sequenceNumber: z.string().optional(),
  streamSid: z.string().min(1),
  start: z.object({
    streamSid: z.string().min(1),
    callSid: z.string().min(1),
    accountSid: z.string().optional(),
    tracks: z.array(z.string()).optional(),
    mediaFormat: MediaFormatSchema.optional(),
    customParameters: z.record(z.string(), z.string()).optional(),
  }),
});

export const MediaStreamMediaSchema = z.object({
  event: z.literal('media'),
  sequenceNumber: z.string().optional(),
  streamSid: z.string().optional(),
  media: z.object({
    track: z.string().optional(),
    chunk: z.string().optional(),
    timestamp: z.string().optional(),
    payload: z.string().min(1).max(MAX_MEDIA_PAYLOAD_CHARS),
  }),
});

export const MediaStreamMarkSchema = z.object({
  event: z.literal('mark'),
  sequenceNumber: z.string().optional(),
  streamSid: z.string().optional(),
  mark: z.object({ name: z.string().min(1) }),
});

export const MediaStreamStopSchema = z.object({
  event: z.literal('stop'),
  sequenceNumber: z.string().optional(),
  streamSid: z.string().optional(),
  stop: z.object({ accountSid: z.string().optional(), callSid: z.string().optional() }).optional(),
});

export const MediaStreamDtmfSchema = z.object({
  event: z.literal('dtmf'),
  sequenceNumber: z.string().optional(),
  streamSid: z.string().optional(),
  dtmf: z.object({ digit: z.string().min(1) }),
});

export const MediaStreamIncomingSchema = z.discriminatedUnion('event', [
  MediaStreamConnectedSchema,
  MediaStreamStartSchema,
  MediaStreamMediaSchema,
  MediaStreamMarkSchema,
  MediaStreamStopSchema,
  MediaStreamDtmfSchema,
]);

export type MediaStreamIncomingFrame = z.infer<typeof MediaStreamIncomingSchema>;
export type MediaStreamStartFrame = z.infer<typeof MediaStreamStartSchema>;

export const MediaStreamOutboundMediaSchema = z
  .object({
    event: z.literal('media'),
    streamSid: z.string().min(1),
    media: z
      .object({
        payload: z.string().min(1),
        sequenceNumber: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();

export const MediaStreamOutboundMarkSchema = z
  .object({
    event: z.literal('mark'),
    streamSid: z.string().min(1),
    mark: z.object({ name: z.string().min(1) }).strict(),
  })
  .strict();

export const MediaStreamOutboundClearSchema = z
  .object({ event: z.literal('clear'), streamSid: z.string().min(1) })
  .strict();

export const MediaStreamOutboundSchema = z.discriminatedUnion('event', [
  MediaStreamOutboundMediaSchema,
  MediaStreamOutboundMarkSchema,
  MediaStreamOutboundClearSchema,
]);

export type MediaStreamOutboundFrame = z.infer<typeof MediaStreamOutboundSchema>;

export function parseMediaStreamFrame(raw: unknown): MediaStreamIncomingFrame {
  return MediaStreamIncomingSchema.parse(raw);
}

export function serializeMediaStreamFrame(frame: MediaStreamOutboundFrame): string {
  return JSON.stringify(MediaStreamOutboundSchema.parse(frame));
}

export function decodeMediaPayload(payload: string): Buffer {
  return Buffer.from(payload, 'base64');
}
