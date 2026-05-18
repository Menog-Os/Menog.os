import type { EventBusApi } from "@menog-os/event-bus";
import { createRuntimeEvent } from "@menog-os/event-bus";
import type { SupertonicSynthesisResponse, AudioFormat } from "../supertonic-adapter/index.ts";

// ── Stream chunk model ────────────────────────────────────────────────────────

export interface AudioChunk {
  readonly index: number;
  readonly data: string;
  readonly byteLength: number;
  readonly isFinal: boolean;
}

// ── Stream descriptor ─────────────────────────────────────────────────────────

export interface AudioStream {
  readonly streamId: string;
  readonly voiceId: string;
  readonly format: AudioFormat;
  readonly sampleRate: number;
  readonly startedAt: number;
  readonly textHash: string;
  readonly textLength: number;
}

// ── Stream result (after all chunks consumed) ─────────────────────────────────

export interface AudioStreamResult {
  readonly streamId: string;
  readonly format: AudioFormat;
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly totalBytes: number;
  readonly chunkCount: number;
  readonly audioBase64: string;
}

// ── Diagnostics ───────────────────────────────────────────────────────────────

export interface AudioStreamDiagnostics {
  readonly totalStreams: number;
  readonly totalBytesEmitted: number;
  readonly totalDurationMs: number;
  readonly averageChunkMs: number;
  readonly lastStreamAt: number | null;
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface AudioEventStreamApi {
  // Wrap a completed synthesis response as a stream (chunked for observable delivery)
  emit(
    synthesis: SupertonicSynthesisResponse,
    meta: { voiceId: string; textHash: string; textLength: number; correlationId?: string },
  ): AsyncGenerator<AudioChunk, AudioStreamResult, undefined>;

  getDiagnostics(): AudioStreamDiagnostics;
}

// ── Chunk size ────────────────────────────────────────────────────────────────
// 16 KB base64 per chunk — balances event frequency vs. payload size.

const CHUNK_SIZE_BASE64 = 21_845; // ceil(16384 / 3) * 4

// ── Factory ───────────────────────────────────────────────────────────────────

export function createAudioEventStream(bus: EventBusApi): AudioEventStreamApi {
  let totalStreams = 0;
  let totalBytesEmitted = 0;
  let totalDurationMs = 0;
  let totalChunks = 0;
  let lastStreamAt: number | null = null;

  function emit(type: string, payload: Record<string, unknown>, correlationId?: string): void {
    bus.publish(
      createRuntimeEvent({ type, source: "audio-event-stream", payload, correlationId }),
    ).catch(() => {});
  }

  return {
    async *emit(synthesis, meta) {
      const streamId = synthesis.requestId;
      const audioData = synthesis.audioBase64;
      const totalBase64Length = audioData.length;
      const totalBytes = Math.floor((totalBase64Length * 3) / 4);

      totalStreams++;
      lastStreamAt = Date.now();

      // Publish stream-open event — no audio bytes, just metadata
      emit(
        "tts.stream.opened",
        {
          streamId,
          voiceId: meta.voiceId,
          format: synthesis.format,
          sampleRate: synthesis.sampleRate,
          estimatedBytes: totalBytes,
          textHash: meta.textHash,
          textLength: meta.textLength,
        },
        meta.correlationId,
      );

      // Chunk the base64 string and yield each chunk
      let index = 0;
      let offset = 0;

      while (offset < totalBase64Length) {
        const slice = audioData.slice(offset, offset + CHUNK_SIZE_BASE64);
        const byteLength = Math.floor((slice.length * 3) / 4);
        offset += CHUNK_SIZE_BASE64;
        const isFinal = offset >= totalBase64Length;

        const chunk: AudioChunk = { index, data: slice, byteLength, isFinal };

        emit(
          "tts.stream.chunk",
          {
            streamId,
            chunkIndex: index,
            byteLength,
            isFinal,
            // data intentionally omitted from event — subscribers get it via yield
          },
          meta.correlationId,
        );

        totalBytesEmitted += byteLength;
        totalChunks++;
        index++;

        yield chunk;
      }

      totalDurationMs += synthesis.durationMs;

      const result: AudioStreamResult = {
        streamId,
        format: synthesis.format,
        sampleRate: synthesis.sampleRate,
        durationMs: synthesis.durationMs,
        totalBytes,
        chunkCount: index,
        audioBase64: audioData,
      };

      emit(
        "tts.stream.closed",
        {
          streamId,
          chunkCount: index,
          totalBytes,
          durationMs: synthesis.durationMs,
        },
        meta.correlationId,
      );

      return result;
    },

    getDiagnostics() {
      return {
        totalStreams,
        totalBytesEmitted,
        totalDurationMs,
        averageChunkMs: totalChunks > 0 ? Math.round(totalDurationMs / totalChunks) : 0,
        lastStreamAt,
      };
    },
  };
}
