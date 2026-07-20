/**
 * マイク入力と音量計算を担当します。
 * 音声サンプルは計算の瞬間だけ使用し、保存や送信は行いません。
 */
(function () {
  "use strict";

  class NoiseMonitorError extends Error {
    constructor(code, message, cause) {
      super(message);
      this.name = "NoiseMonitorError";
      this.code = code;
      this.cause = cause;
    }
  }

  class AudioLevelMonitor {
    constructor(config) {
      this.config = config;
      this.stream = null;
      this.audioContext = null;
      this.sourceNode = null;
      this.analyserNode = null;
      this.sampleBuffer = null;
      this.usesFloatBuffer = false;
      this.animationFrameId = null;
      this.lastDisplayAt = 0;
      this.smoothedLevel = null;
      this.running = false;
      this.starting = false;
      this.onSample = null;
      this.onRuntimeIssue = null;
      this.resumeAttempted = false;
      this.runtimeIssueReported = false;
      this.handleContextStateChange = this.handleContextStateChange.bind(this);
      this.handleTrackEnded = this.handleTrackEnded.bind(this);
      this.processFrame = this.processFrame.bind(this);
    }

    static checkSupport() {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;

      if (!window.isSecureContext) {
        throw new NoiseMonitorError(
          "INSECURE_CONTEXT",
          "マイク機能を利用するには、安全なローカルWebサーバーから開く必要があります。"
        );
      }

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
        throw new NoiseMonitorError(
          "MEDIA_DEVICES_UNSUPPORTED",
          "このブラウザはマイク入力機能に対応していません。"
        );
      }

      if (!AudioContextClass) {
        throw new NoiseMonitorError(
          "WEB_AUDIO_UNSUPPORTED",
          "このブラウザは必要な音声処理機能に対応していません。"
        );
      }

      return AudioContextClass;
    }

    async requestMicrophone() {
      const preferredConstraints = {
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        },
        video: false
      };

      try {
        return await navigator.mediaDevices.getUserMedia(preferredConstraints);
      } catch (error) {
        // 一部の古い環境が詳細制約を受け付けない場合だけ、基本制約で再試行します。
        if (error && (error.name === "OverconstrainedError" || error.name === "TypeError")) {
          return navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        }
        throw error;
      }
    }

    createAudioContext(AudioContextClass) {
      try {
        return new AudioContextClass({ latencyHint: "interactive" });
      } catch (firstError) {
        try {
          return new AudioContextClass();
        } catch (secondError) {
          throw new NoiseMonitorError(
            "AUDIO_CONTEXT_FAILED",
            "音声処理を開始できませんでした。",
            secondError || firstError
          );
        }
      }
    }

    async start(onSample, onRuntimeIssue) {
      if (this.running || this.starting) {
        return false;
      }

      const AudioContextClass = AudioLevelMonitor.checkSupport();
      this.starting = true;
      this.onSample = typeof onSample === "function" ? onSample : null;
      this.onRuntimeIssue = typeof onRuntimeIssue === "function" ? onRuntimeIssue : null;
      this.runtimeIssueReported = false;
      this.resumeAttempted = false;

      try {
        this.stream = await this.requestMicrophone();

        const audioTracks = this.stream && typeof this.stream.getAudioTracks === "function"
          ? this.stream.getAudioTracks()
          : [];
        if (audioTracks.length === 0) {
          throw new NoiseMonitorError(
            "NO_AUDIO_TRACK",
            "利用可能なマイクの音声トラックが見つかりませんでした。"
          );
        }
        audioTracks.forEach((track) => track.addEventListener("ended", this.handleTrackEnded));

        if (!this.starting) {
          this.stopTracks(this.stream);
          this.stream = null;
          return false;
        }

        this.audioContext = this.createAudioContext(AudioContextClass);
        this.audioContext.addEventListener("statechange", this.handleContextStateChange);

        if (this.audioContext.state === "suspended") {
          try {
            await this.audioContext.resume();
          } catch (error) {
            throw new NoiseMonitorError(
              "AUDIO_CONTEXT_SUSPENDED",
              "ブラウザの音声処理が一時停止されています。",
              error
            );
          }
        }

        this.sourceNode = this.audioContext.createMediaStreamSource(this.stream);
        this.analyserNode = this.audioContext.createAnalyser();
        this.analyserNode.fftSize = this.config.FFT_SIZE;
        this.analyserNode.smoothingTimeConstant = 0;
        this.sourceNode.connect(this.analyserNode);

        this.usesFloatBuffer = typeof this.analyserNode.getFloatTimeDomainData === "function";
        this.sampleBuffer = this.usesFloatBuffer
          ? new Float32Array(this.analyserNode.fftSize)
          : new Uint8Array(this.analyserNode.fftSize);

        this.smoothedLevel = null;
        this.lastDisplayAt = 0;
        this.running = true;
        this.starting = false;
        this.animationFrameId = window.requestAnimationFrame(this.processFrame);
        return true;
      } catch (error) {
        await this.stop();
        throw error;
      } finally {
        this.starting = false;
      }
    }

    processFrame(timestamp) {
      if (!this.running || !this.analyserNode) {
        return;
      }

      this.animationFrameId = window.requestAnimationFrame(this.processFrame);

      if (timestamp - this.lastDisplayAt < this.config.DISPLAY_UPDATE_INTERVAL_MS) {
        return;
      }
      this.lastDisplayAt = timestamp;

      if (this.audioContext && this.audioContext.state === "suspended") {
        this.tryResumeContext();
        return;
      }

      try {
        if (this.usesFloatBuffer) {
          this.analyserNode.getFloatTimeDomainData(this.sampleBuffer);
        } else {
          this.analyserNode.getByteTimeDomainData(this.sampleBuffer);
        }

        const measurement = this.calculateMeasurement(this.sampleBuffer, this.usesFloatBuffer);
        if (this.onSample) {
          this.onSample(measurement);
        }
      } catch (error) {
        this.reportRuntimeIssue(
          new NoiseMonitorError("PROCESSING_FAILED", "音量データの計算中に問題が発生しました。", error)
        );
      }
    }

    calculateMeasurement(buffer, isFloatBuffer) {
      let sumOfSquares = 0;

      for (let index = 0; index < buffer.length; index += 1) {
        const sample = isFloatBuffer ? buffer[index] : (buffer[index] - 128) / 128;
        sumOfSquares += sample * sample;
      }

      const rms = Math.sqrt(sumOfSquares / Math.max(buffer.length, 1));
      const rawDbfs = 20 * Math.log10(Math.max(rms, this.config.RMS_FLOOR));
      const clampedDbfs = this.clamp(rawDbfs, this.config.MIN_DBFS, this.config.MAX_DBFS);
      const range = this.config.MAX_DBFS - this.config.MIN_DBFS;
      const rawLevel = range > 0
        ? ((clampedDbfs - this.config.MIN_DBFS) / range) * 100
        : 0;
      const clampedLevel = this.clamp(rawLevel, 0, 100);

      if (this.smoothedLevel === null) {
        this.smoothedLevel = clampedLevel;
      } else {
        const alpha = this.clamp(this.config.SMOOTHING_ALPHA, 0.01, 1);
        this.smoothedLevel = (this.smoothedLevel * (1 - alpha)) + (clampedLevel * alpha);
      }

      const level = this.clamp(this.smoothedLevel, 0, 100);
      const smoothedDbfs = this.config.MIN_DBFS + (level / 100) * range;

      return {
        level,
        dbfs: this.clamp(smoothedDbfs, this.config.MIN_DBFS, this.config.MAX_DBFS),
        rms,
        measuredAt: Date.now()
      };
    }

    clamp(value, minimum, maximum) {
      if (!Number.isFinite(value)) {
        return minimum;
      }
      return Math.min(maximum, Math.max(minimum, value));
    }

    handleContextStateChange() {
      if (!this.running || !this.audioContext) {
        return;
      }

      if (this.audioContext.state === "running") {
        this.runtimeIssueReported = false;
        this.resumeAttempted = false;
        return;
      }

      if (this.audioContext.state === "suspended" || this.audioContext.state === "interrupted") {
        this.tryResumeContext();
      }
    }

    handleTrackEnded() {
      if (!this.running) {
        return;
      }
      this.reportRuntimeIssue(
        new NoiseMonitorError(
          "MICROPHONE_DISCONNECTED",
          "マイクとの接続が切れました。測定を停止して、接続を確認してください。"
        )
      );
    }

    tryResumeContext() {
      if (!this.audioContext || this.audioContext.state === "closed" || this.resumeAttempted) {
        return;
      }

      this.resumeAttempted = true;
      this.audioContext.resume()
        .then(() => {
          this.resumeAttempted = false;
          this.runtimeIssueReported = false;
        })
        .catch((error) => {
          this.reportRuntimeIssue(
            new NoiseMonitorError(
              "AUDIO_CONTEXT_SUSPENDED",
              "ブラウザの音声処理が一時停止しました。測定を停止して、もう一度開始してください。",
              error
            )
          );
        });
    }

    reportRuntimeIssue(error) {
      if (this.runtimeIssueReported) {
        return;
      }
      this.runtimeIssueReported = true;
      if (this.onRuntimeIssue) {
        this.onRuntimeIssue(error);
      }
    }

    stopTracks(stream) {
      if (!stream || typeof stream.getTracks !== "function") {
        return;
      }
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_error) {
          // すでに停止済みの場合は何もしません。
        }
      });
    }

    async stop() {
      this.running = false;
      this.starting = false;

      if (this.animationFrameId !== null) {
        window.cancelAnimationFrame(this.animationFrameId);
        this.animationFrameId = null;
      }

      const stream = this.stream;
      const context = this.audioContext;
      const source = this.sourceNode;
      const analyser = this.analyserNode;

      this.stream = null;
      this.audioContext = null;
      this.sourceNode = null;
      this.analyserNode = null;
      this.sampleBuffer = null;
      this.onSample = null;
      this.onRuntimeIssue = null;
      this.smoothedLevel = null;
      this.lastDisplayAt = 0;

      if (stream && typeof stream.getAudioTracks === "function") {
        stream.getAudioTracks().forEach((track) => {
          track.removeEventListener("ended", this.handleTrackEnded);
        });
      }
      this.stopTracks(stream);

      try {
        if (source) {
          source.disconnect();
        }
      } catch (_error) {
        // 切断済みでも停止処理を継続します。
      }

      try {
        if (analyser) {
          analyser.disconnect();
        }
      } catch (_error) {
        // 切断済みでも停止処理を継続します。
      }

      if (context) {
        context.removeEventListener("statechange", this.handleContextStateChange);
        if (context.state !== "closed") {
          try {
            await context.close();
          } catch (_error) {
            // トラックは先に停止済みなので、ここで例外が出てもマイクは解放されます。
          }
        }
      }
    }

    releaseImmediately() {
      this.running = false;
      this.starting = false;
      if (this.animationFrameId !== null) {
        window.cancelAnimationFrame(this.animationFrameId);
        this.animationFrameId = null;
      }
      if (this.stream && typeof this.stream.getAudioTracks === "function") {
        this.stream.getAudioTracks().forEach((track) => {
          track.removeEventListener("ended", this.handleTrackEnded);
        });
      }
      this.stopTracks(this.stream);
      if (this.audioContext && this.audioContext.state !== "closed") {
        try {
          this.audioContext.close();
        } catch (_error) {
          // ページ終了中のため、同期的にできる範囲で解放します。
        }
      }
      this.stream = null;
      this.audioContext = null;
    }

    get isRunning() {
      return this.running;
    }
  }

  window.NoiseMonitorError = NoiseMonitorError;
  window.AudioLevelMonitor = AudioLevelMonitor;
})();
