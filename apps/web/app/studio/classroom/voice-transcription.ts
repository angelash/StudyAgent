'use client';
import * as React from 'react';
import type { SpeechTranscription, SpeechTranscriptionStatus } from '@study-agent/contracts';
import { apiBaseUrl, apiRequest, getAuthToken } from '../../../lib/api';

const recordingTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
type Handlers = { onText: (text: string) => void; onError: (message: string) => void;
  onRecording: () => void; onTranscribing: () => void };
type Recording = { controller: AbortController; media?: MediaRecorder; stream?: MediaStream; timer?: ReturnType<typeof setTimeout> };

function release(current: Recording) {
  clearTimeout(current.timer);
  current.stream?.getTracks().forEach(track => track.stop());
  current.stream = undefined;
}

/**
 * 232 §5.2: records one spoken question and sends it once to the server recogniser, for browsers whose built-in
 * recognition is missing or cannot reach its service. Only used when the server reports it is enabled; the recording
 * is kept in memory until it is sent and is not saved on either side.
 */
export function useServerTranscription() {
  const [status, setStatus] = React.useState<SpeechTranscriptionStatus | null>(null);
  const session = React.useRef<Recording | null>(null);
  React.useEffect(() => {
    const controller = new AbortController();
    apiRequest<SpeechTranscriptionStatus>('/ai/speech/transcriptions/status', { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setStatus(value); })
      .catch(() => { if (!controller.signal.aborted) setStatus(null); });
    return () => { controller.abort(); cancel(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const available = Boolean(status?.enabled && typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined' && navigator.mediaDevices?.getUserMedia);

  async function upload(blob: Blob, current: Recording, handlers: Handlers) {
    const data = new FormData(), token = getAuthToken(), type = blob.type.split(';')[0] || 'audio/webm';
    data.append('audio', blob, 'question.' + (type.split('/')[1] ?? 'webm'));
    try {
      const signal = AbortSignal.any([current.controller.signal, AbortSignal.timeout(35000)]);
      const response = await fetch(apiBaseUrl + '/api/ai/speech/transcriptions', { method: 'POST', credentials: 'include', signal,
        headers: token ? { authorization: 'Bearer ' + token } : {}, body: data });
      const payload = await response.json().catch(() => null) as { data?: SpeechTranscription; error?: { message?: string }; message?: string } | null;
      if (session.current !== current) return;
      if (signal.aborted || !response.ok || !payload?.data?.text?.trim()) throw new Error('transcription_unavailable');
      session.current = null;
      handlers.onText(payload.data.text);
    } catch {
      if (session.current !== current) return;
      session.current = null;
      handlers.onError('语音识别未完成，请直接输入问题。');
    }
  }

  async function start(handlers: Handlers) {
    if (!status?.enabled || session.current) return;
    // Retain the same identity across permission, recording and upload. A late permission grant must release its tracks.
    const current: Recording = { controller: new AbortController() };
    session.current = current;
    function fail(message: string) {
      if (session.current !== current) return;
      cancel();
      handlers.onError(message);
    }
    try {
      current.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (session.current !== current) { release(current); return; }
      const mimeType = recordingTypes.find(type => MediaRecorder.isTypeSupported?.(type));
      const media = new MediaRecorder(current.stream, mimeType ? { mimeType } : undefined), chunks: Blob[] = [];
      current.media = media;
      media.ondataavailable = event => { if (session.current === current && event.data.size) chunks.push(event.data); };
      media.onerror = () => fail('录音中断，可以直接输入问题。');
      media.onstop = () => {
        release(current);
        if (session.current !== current) return;
        const blob = new Blob(chunks, { type: media.mimeType || mimeType || 'audio/webm' });
        if (!blob.size) return fail('没有录到声音，可以直接输入问题。');
        if (blob.size > status.maxBytes) return fail('录音太长，请分成短一些的问题。');
        handlers.onTranscribing();
        void upload(blob, current, handlers);
      };
      media.start();
      current.timer = setTimeout(() => { if (session.current === current) stop(); }, status.maxSeconds * 1000);
      handlers.onRecording();
    } catch (error) {
      fail((error as Error)?.name === 'NotAllowedError' ? '没有获得麦克风权限，可以直接输入问题。' : '麦克风暂不可用，可以直接输入问题。');
    }
  }
  function stop() {
    const media = session.current?.media;
    if (media?.state === 'recording') { media.stop(); return true; }
    return false;
  }
  function cancel() {
    const current = session.current;
    if (!current) return false;
    session.current = null;
    current.controller.abort();
    if (current.media?.state === 'recording') current.media.stop();
    release(current);
    return true;
  }
  return { available, maxSeconds: status?.maxSeconds ?? 60, start, stop, cancel };
}
