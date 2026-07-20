/**
 * 20秒のガイド式動作診断と、音声を含まないJSONレポートの作成を担当します。
 */
(function () {
  "use strict";

  const DIAGNOSTIC_CONFIG = Object.freeze({
    VERSION: "1.0.0",
    DURATION_MS: 20000,
    STORED_SAMPLE_INTERVAL_MS: 250,
    PHASES: Object.freeze([
      Object.freeze({
        id: "quiet-before",
        startMs: 0,
        endMs: 5000,
        label: "静かにしてください",
        instruction: "できるだけ音を出さず、周囲の静かな状態を測定します。"
      }),
      Object.freeze({
        id: "normal-voice",
        startMs: 5000,
        endMs: 10000,
        label: "普通の声で話してください",
        instruction: "普段の会話と同じくらいの声量で、数秒間話してください。"
      }),
      Object.freeze({
        id: "loud-sound",
        startMs: 10000,
        endMs: 15000,
        label: "拍手または大きめの声を試してください",
        instruction: "マイクへ近づきすぎず、通常の拍手や少し大きめの声を出してください。"
      }),
      Object.freeze({
        id: "quiet-after",
        startMs: 15000,
        endMs: 20000,
        label: "もう一度静かにしてください",
        instruction: "音を止め、表示値が再び下がることを確認します。"
      })
    ])
  });

  const STATE_CLASSES = ["state-idle", "state-quiet", "state-normal", "state-loud"];

  function initializeDiagnostic() {
    const appConfig = window.NoiseMonitorConfig;
    const AudioLevelMonitor = window.AudioLevelMonitor;
    const elements = getElements();

    if (!appConfig || typeof AudioLevelMonitor !== "function") {
      showError(
        elements,
        "診断プログラムを読み込めませんでした",
        "必要なファイルが不足しています。ZIPをもう一度展開し、起動スクリプトから開いてください。"
      );
      elements.startButton.disabled = true;
      return;
    }

    const audioMonitor = new AudioLevelMonitor(appConfig);
    let isStarting = false;
    let isRunning = false;
    let isFinishing = false;
    let timerId = null;
    let startedAtPerformance = null;
    let startedAtIso = null;
    let lastStoredAt = -Infinity;
    let samples = [];
    let currentTrack = null;
    let capturedTrackSettings = {};
    let audioContextSampleRate = null;
    let sampleMethod = "unknown";
    let latestReport = null;
    let latestReportFileName = null;
    let activePhaseId = null;

    elements.startButton.addEventListener("click", startDiagnostic);
    elements.cancelButton.addEventListener("click", () => cancelDiagnostic(false));
    elements.dismissErrorButton.addEventListener("click", () => hideError(elements));
    elements.downloadButton.addEventListener("click", () => {
      if (latestReport && latestReportFileName) {
        downloadReport(latestReport, latestReportFileName, elements);
      }
    });

    window.addEventListener("pagehide", releaseImmediately);
    window.addEventListener("beforeunload", releaseImmediately);

    async function startDiagnostic() {
      if (isStarting || isRunning || isFinishing) {
        return;
      }

      isStarting = true;
      latestReport = null;
      latestReportFileName = null;
      samples = [];
      lastStoredAt = -Infinity;
      currentTrack = null;
      capturedTrackSettings = {};
      audioContextSampleRate = null;
      sampleMethod = "unknown";
      hideError(elements);
      resetResult(elements);
      resetPhaseList(elements);
      setButtons(elements, true, false);
      elements.status.textContent = "マイク接続中";
      elements.phaseName.textContent = "マイクの使用を許可してください";
      elements.phaseInstruction.textContent = "ブラウザの確認画面で「許可」を選んでください。";
      elements.hint.textContent = "許可後、自動的に20秒の診断が始まります。";

      try {
        const started = await audioMonitor.start(handleMeasurement, handleRuntimeIssue);
        if (!started) {
          throw new Error("DIAGNOSTIC_START_CANCELLED");
        }

        currentTrack = audioMonitor.stream && typeof audioMonitor.stream.getAudioTracks === "function"
          ? audioMonitor.stream.getAudioTracks()[0] || null
          : null;
        capturedTrackSettings = readSafeTrackSettings(currentTrack);
        audioContextSampleRate = audioMonitor.audioContext
          ? finiteOrNull(audioMonitor.audioContext.sampleRate)
          : null;
        sampleMethod = audioMonitor.usesFloatBuffer
          ? "getFloatTimeDomainData"
          : "getByteTimeDomainData";

        startedAtPerformance = performance.now();
        startedAtIso = new Date().toISOString();
        activePhaseId = null;
        isRunning = true;
        isStarting = false;
        elements.status.textContent = "診断中";
        setButtons(elements, true, true);
        updateTimedUi(0);
        timerId = window.setInterval(updateTimer, 100);
      } catch (error) {
        await audioMonitor.stop();
        isRunning = false;
        isStarting = false;
        setIdleUi(elements, "開始できませんでした");
        setButtons(elements, false, false);
        showError(elements, "診断を開始できませんでした", mapError(error));
      }
    }

    function handleMeasurement(measurement) {
      if (!isRunning || !measurement || startedAtPerformance === null) {
        return;
      }

      const now = performance.now();
      const elapsedMs = Math.max(0, now - startedAtPerformance);
      const level = clamp(measurement.level, 0, 100);
      const dbfs = clamp(measurement.dbfs, appConfig.MIN_DBFS, appConfig.MAX_DBFS);
      const state = getState(level, appConfig);

      elements.level.textContent = String(Math.round(level));
      elements.dbfs.textContent = `${dbfs.toFixed(1)} dBFS`;
      setBodyState(state);

      if (now - lastStoredAt >= DIAGNOSTIC_CONFIG.STORED_SAMPLE_INTERVAL_MS) {
        const phase = getPhase(elapsedMs);
        samples.push({
          elapsedMs: Math.round(elapsedMs),
          phaseId: phase.id,
          relativeLevel: round(level, 1),
          dbfsReference: round(dbfs, 1)
        });
        lastStoredAt = now;
      }
    }

    function updateTimer() {
      if (!isRunning || startedAtPerformance === null) {
        return;
      }
      const elapsedMs = performance.now() - startedAtPerformance;
      updateTimedUi(elapsedMs);
      if (elapsedMs >= DIAGNOSTIC_CONFIG.DURATION_MS) {
        finishDiagnostic();
      }
    }

    function updateTimedUi(elapsedMs) {
      const boundedElapsed = clamp(elapsedMs, 0, DIAGNOSTIC_CONFIG.DURATION_MS);
      const remainingSeconds = Math.max(
        0,
        Math.ceil((DIAGNOSTIC_CONFIG.DURATION_MS - boundedElapsed) / 1000)
      );
      const progress = (boundedElapsed / DIAGNOSTIC_CONFIG.DURATION_MS) * 100;
      const phase = getPhase(boundedElapsed);

      elements.countdown.textContent = String(remainingSeconds);
      elements.progressFill.style.width = `${progress.toFixed(2)}%`;
      elements.progress.setAttribute("aria-valuenow", String(Math.round(progress)));

      if (phase.id !== activePhaseId) {
        activePhaseId = phase.id;
        elements.phaseName.textContent = phase.label;
        elements.phaseInstruction.textContent = phase.instruction;
        updatePhaseList(elements, phase.id);
      }
    }

    async function finishDiagnostic() {
      if (isFinishing || !isRunning) {
        return;
      }

      isFinishing = true;
      isRunning = false;
      clearTimer();
      const finishedAtPerformance = performance.now();
      const actualDurationMs = Math.max(0, finishedAtPerformance - startedAtPerformance);
      const trackReference = currentTrack;

      elements.status.textContent = "マイク解放中";
      elements.phaseName.textContent = "診断結果を作成しています";
      elements.phaseInstruction.textContent = "計算後の測定値を集計し、マイクを停止しています。";
      setButtons(elements, true, false);

      await audioMonitor.stop();
      const trackReadyStateAfterStop = trackReference ? trackReference.readyState : "not-available";
      const microphoneReleased = trackReference ? trackReadyStateAfterStop === "ended" : false;

      latestReport = buildReport({
        appConfig,
        startedAtIso,
        finishedAtIso: new Date().toISOString(),
        actualDurationMs,
        samples,
        trackSettings: capturedTrackSettings,
        trackReadyStateAfterStop,
        microphoneReleased,
        audioContextSampleRate,
        sampleMethod
      });
      latestReportFileName = createReportFileName(new Date());
      renderResult(latestReport, elements);

      elements.status.textContent = "完了";
      elements.phaseName.textContent = "診断が完了しました";
      elements.phaseInstruction.textContent = "JSONレポートを確認し、必要に応じて共有してください。";
      elements.countdown.textContent = "0";
      elements.progressFill.style.width = "100%";
      elements.progress.setAttribute("aria-valuenow", "100");
      completeAllPhases(elements);
      setButtons(elements, false, false);
      setBodyState(reportStateToVisualState(latestReport.result.overallStatus));
      isFinishing = false;
      currentTrack = null;

      downloadReport(latestReport, latestReportFileName, elements);
      if (typeof elements.resultCard.scrollIntoView === "function") {
        elements.resultCard.scrollIntoView({ behavior: "auto", block: "start" });
      }
    }

    async function cancelDiagnostic(silent) {
      if ((!isRunning && !isStarting) || isFinishing) {
        return;
      }
      isRunning = false;
      isStarting = false;
      clearTimer();
      await audioMonitor.stop();
      currentTrack = null;
      samples = [];
      setIdleUi(elements, silent ? "停止中" : "中止しました");
      setButtons(elements, false, false);
    }

    function handleRuntimeIssue(error) {
      showError(elements, "診断中に問題が発生しました", mapError(error));
      cancelDiagnostic(true);
    }

    function clearTimer() {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    }

    function releaseImmediately() {
      clearTimer();
      audioMonitor.releaseImmediately();
    }
  }

  function getElements() {
    return {
      startButton: document.getElementById("startDiagnosticButton"),
      cancelButton: document.getElementById("cancelDiagnosticButton"),
      dismissErrorButton: document.getElementById("dismissDiagnosticError"),
      downloadButton: document.getElementById("downloadReportButton"),
      error: document.getElementById("diagnosticError"),
      errorTitle: document.getElementById("diagnosticErrorTitle"),
      errorMessage: document.getElementById("diagnosticErrorMessage"),
      status: document.getElementById("diagnosticStatus"),
      phaseName: document.getElementById("phaseName"),
      phaseInstruction: document.getElementById("phaseInstruction"),
      countdown: document.getElementById("countdownValue"),
      level: document.getElementById("diagnosticLevel"),
      dbfs: document.getElementById("diagnosticDbfs"),
      progress: document.getElementById("diagnosticProgress"),
      progressFill: document.getElementById("diagnosticProgressFill"),
      hint: document.getElementById("diagnosticHint"),
      phaseItems: Array.from(document.querySelectorAll("[data-phase-id]")),
      resultCard: document.getElementById("diagnosticResult"),
      resultBadge: document.getElementById("resultBadge"),
      resultSummary: document.getElementById("resultSummary"),
      resultSampleCount: document.getElementById("resultSampleCount"),
      resultMinLevel: document.getElementById("resultMinLevel"),
      resultMaxLevel: document.getElementById("resultMaxLevel"),
      resultDynamicRange: document.getElementById("resultDynamicRange"),
      resultChecks: document.getElementById("resultChecks"),
      downloadStatus: document.getElementById("downloadStatus")
    };
  }

  function buildReport(input) {
    const summary = calculateStatistics(input.samples);
    const phaseSummaries = DIAGNOSTIC_CONFIG.PHASES.map((phase) => {
      const phaseSamples = input.samples.filter((sample) => sample.phaseId === phase.id);
      return {
        id: phase.id,
        label: phase.label,
        plannedStartMs: phase.startMs,
        plannedEndMs: phase.endMs,
        ...calculateStatistics(phaseSamples)
      };
    });
    const checks = createChecks({
      actualDurationMs: input.actualDurationMs,
      samples: input.samples,
      summary,
      phaseSummaries,
      microphoneReleased: input.microphoneReleased
    });
    const coreFailed = checks.some((check) => check.importance === "core" && !check.passed);
    const qualityReview = checks.some((check) => check.importance === "quality" && !check.passed);
    const overallStatus = coreFailed ? "fail" : (qualityReview ? "review" : "pass");

    return {
      schemaVersion: "1.0",
      reportType: "noise-level-monitor-diagnostic",
      diagnosticVersion: DIAGNOSTIC_CONFIG.VERSION,
      generatedAt: input.finishedAtIso,
      application: {
        name: "リアルタイム騒音レベル可視化システム",
        internalName: "noise-level-monitor"
      },
      result: {
        overallStatus,
        meaning: overallStatus === "pass"
          ? "主要機能と音量変化を確認できました。"
          : overallStatus === "review"
            ? "主要機能は動作していますが、音量変化またはテスト環境を確認してください。"
            : "主要な動作確認項目に失敗しました。詳細チェックを確認してください。"
      },
      test: {
        startedAt: input.startedAtIso,
        finishedAt: input.finishedAtIso,
        plannedDurationMs: DIAGNOSTIC_CONFIG.DURATION_MS,
        actualDurationMs: Math.round(input.actualDurationMs),
        storedSampleIntervalTargetMs: DIAGNOSTIC_CONFIG.STORED_SAMPLE_INTERVAL_MS,
        sampleCount: input.samples.length,
        phaseCount: DIAGNOSTIC_CONFIG.PHASES.length
      },
      environment: {
        userAgent: navigator.userAgent || "unknown",
        platform: navigator.userAgentData && navigator.userAgentData.platform
          ? navigator.userAgentData.platform
          : (navigator.platform || "unknown"),
        language: navigator.language || "unknown",
        timezone: safeTimezone(),
        secureContext: Boolean(window.isSecureContext),
        pageProtocol: window.location ? window.location.protocol : "unknown",
        webAudioApiAvailable: Boolean(window.AudioContext || window.webkitAudioContext),
        sampleMethod: input.sampleMethod,
        audioContextSampleRate: input.audioContextSampleRate
      },
      microphone: {
        requestedConstraints: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        },
        actualSettings: input.trackSettings,
        trackReadyStateAfterStop: input.trackReadyStateAfterStop,
        releasedAfterTest: input.microphoneReleased,
        deviceNameIncluded: false,
        deviceIdIncluded: false
      },
      conversionSettings: {
        minimumDbfs: input.appConfig.MIN_DBFS,
        maximumDbfs: input.appConfig.MAX_DBFS,
        smoothingAlpha: input.appConfig.SMOOTHING_ALPHA,
        quietMaximum: input.appConfig.QUIET_MAX,
        normalMaximum: input.appConfig.NORMAL_MAX,
        fftSize: input.appConfig.FFT_SIZE
      },
      summary,
      phases: phaseSummaries,
      checks,
      samples: input.samples,
      privacy: {
        containsRawAudio: false,
        containsAudioWaveform: false,
        containsRecording: false,
        containsSpeechContent: false,
        containsDeviceIdentifier: false,
        automaticallyUploaded: false,
        storedDataDescription: "計算後の相対騒音レベル、dBFS参考値、経過時間、集計値のみ"
      },
      reviewerNote: "このJSONだけを共有してください。録音ファイルや追加の個人情報は不要です。"
    };
  }

  function calculateStatistics(samples) {
    const levels = samples
      .map((sample) => sample.relativeLevel)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const dbfsValues = samples
      .map((sample) => sample.dbfsReference)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);

    if (levels.length === 0) {
      return {
        sampleCount: 0,
        minimumLevel: null,
        maximumLevel: null,
        meanLevel: null,
        medianLevel: null,
        percentile10Level: null,
        percentile95Level: null,
        robustDynamicRange: null,
        minimumDbfsReference: null,
        maximumDbfsReference: null,
        stateDistribution: { quiet: 0, normal: 0, loud: 0 }
      };
    }

    const p10 = percentile(levels, 0.10);
    const p95 = percentile(levels, 0.95);
    const stateDistribution = samples.reduce((counts, sample) => {
      if (sample.relativeLevel <= window.NoiseMonitorConfig.QUIET_MAX) {
        counts.quiet += 1;
      } else if (sample.relativeLevel <= window.NoiseMonitorConfig.NORMAL_MAX) {
        counts.normal += 1;
      } else {
        counts.loud += 1;
      }
      return counts;
    }, { quiet: 0, normal: 0, loud: 0 });

    return {
      sampleCount: levels.length,
      minimumLevel: round(levels[0], 1),
      maximumLevel: round(levels[levels.length - 1], 1),
      meanLevel: round(levels.reduce((sum, value) => sum + value, 0) / levels.length, 1),
      medianLevel: round(percentile(levels, 0.5), 1),
      percentile10Level: round(p10, 1),
      percentile95Level: round(p95, 1),
      robustDynamicRange: round(p95 - p10, 1),
      minimumDbfsReference: dbfsValues.length ? round(dbfsValues[0], 1) : null,
      maximumDbfsReference: dbfsValues.length ? round(dbfsValues[dbfsValues.length - 1], 1) : null,
      stateDistribution
    };
  }

  function createChecks(input) {
    const expectedMinimumSamples = Math.floor(
      (DIAGNOSTIC_CONFIG.DURATION_MS / DIAGNOSTIC_CONFIG.STORED_SAMPLE_INTERVAL_MS) * 0.65
    );
    const validValues = input.samples.every((sample) => (
      Number.isFinite(sample.relativeLevel)
      && sample.relativeLevel >= 0
      && sample.relativeLevel <= 100
      && Number.isFinite(sample.dbfsReference)
      && sample.dbfsReference >= window.NoiseMonitorConfig.MIN_DBFS
      && sample.dbfsReference <= window.NoiseMonitorConfig.MAX_DBFS
    ));
    const phaseCoveragePassed = input.phaseSummaries.every((phase) => phase.sampleCount >= 12);
    const quietSamples = input.samples.filter((sample) => (
      sample.phaseId === "quiet-before" || sample.phaseId === "quiet-after"
    ));
    const loudPhase = input.phaseSummaries.find((phase) => phase.id === "loud-sound");
    const quietStats = calculateStatistics(quietSamples);
    const contrast = loudPhase && quietStats.medianLevel !== null && loudPhase.medianLevel !== null
      ? round(loudPhase.medianLevel - quietStats.medianLevel, 1)
      : null;
    const clippingSamples = input.samples.filter((sample) => sample.relativeLevel >= 99).length;
    const clippingRatio = input.samples.length ? clippingSamples / input.samples.length : 0;

    return [
      {
        id: "duration-completed",
        importance: "core",
        passed: input.actualDurationMs >= DIAGNOSTIC_CONFIG.DURATION_MS - 500,
        label: "20秒の測定完了",
        detail: `実測 ${round(input.actualDurationMs / 1000, 1)} 秒`
      },
      {
        id: "data-received",
        importance: "core",
        passed: input.samples.length >= expectedMinimumSamples,
        label: "測定データを継続取得",
        detail: `${input.samples.length} サンプル（基準 ${expectedMinimumSamples} 以上）`
      },
      {
        id: "values-valid",
        importance: "core",
        passed: input.samples.length > 0 && validValues,
        label: "数値範囲が正常",
        detail: "相対レベル 0〜100、dBFS参考値は設定範囲内"
      },
      {
        id: "microphone-released",
        importance: "core",
        passed: input.microphoneReleased,
        label: "停止時にマイクを解放",
        detail: input.microphoneReleased ? "音声トラックは ended" : "音声トラックの終了を確認できませんでした"
      },
      {
        id: "phase-coverage",
        importance: "quality",
        passed: phaseCoveragePassed,
        label: "4段階を均等に測定",
        detail: phaseCoveragePassed ? "各段階で12サンプル以上" : "一部段階のデータが不足しています"
      },
      {
        id: "dynamic-response",
        importance: "quality",
        passed: input.summary.robustDynamicRange !== null && input.summary.robustDynamicRange >= 8,
        label: "音量変化へ反応",
        detail: `P95−P10 = ${formatMaybeNumber(input.summary.robustDynamicRange)} ポイント`
      },
      {
        id: "loud-quiet-contrast",
        importance: "quality",
        passed: contrast !== null && contrast >= 8,
        label: "大きな音と静かな状態を区別",
        detail: `中央値の差 = ${formatMaybeNumber(contrast)} ポイント`
      },
      {
        id: "limited-clipping",
        importance: "quality",
        passed: clippingRatio <= 0.25,
        label: "極端な上限張り付きなし",
        detail: `99以上の割合 = ${round(clippingRatio * 100, 1)}%`
      }
    ];
  }

  function renderResult(report, elements) {
    const status = report.result.overallStatus;
    const labels = {
      pass: "正常",
      review: "要確認",
      fail: "問題あり"
    };
    elements.resultCard.hidden = false;
    elements.resultBadge.textContent = labels[status];
    elements.resultBadge.className = `result-badge result-${status}`;
    elements.resultSummary.textContent = report.result.meaning;
    elements.resultSampleCount.textContent = String(report.summary.sampleCount);
    elements.resultMinLevel.textContent = formatMaybeNumber(report.summary.minimumLevel);
    elements.resultMaxLevel.textContent = formatMaybeNumber(report.summary.maximumLevel);
    elements.resultDynamicRange.textContent = formatMaybeNumber(report.summary.robustDynamicRange);
    elements.resultChecks.replaceChildren();

    report.checks.forEach((check) => {
      const item = document.createElement("li");
      item.className = check.passed ? "check-pass" : "check-review";
      const mark = document.createElement("span");
      mark.className = "check-mark";
      mark.setAttribute("aria-hidden", "true");
      mark.textContent = check.passed ? "✓" : "!";
      const copy = document.createElement("div");
      const title = document.createElement("strong");
      const detail = document.createElement("span");
      title.textContent = check.label;
      detail.textContent = check.detail;
      copy.append(title, detail);
      item.append(mark, copy);
      elements.resultChecks.append(item);
    });
  }

  function downloadReport(report, fileName, elements) {
    try {
      const json = `${JSON.stringify(report, null, 2)}\n`;
      const blob = new Blob([json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      elements.downloadStatus.textContent = `「${fileName}」を作成しました。ブラウザのダウンロードフォルダーを確認してください。`;
    } catch (_error) {
      elements.downloadStatus.textContent = "自動ダウンロードを開始できませんでした。「JSONを再ダウンロード」を押してください。";
    }
  }

  function createReportFileName(date) {
    const pad = (value) => String(value).padStart(2, "0");
    return [
      "noise-monitor-diagnostic-",
      date.getFullYear(),
      pad(date.getMonth() + 1),
      pad(date.getDate()),
      "-",
      pad(date.getHours()),
      pad(date.getMinutes()),
      pad(date.getSeconds()),
      ".json"
    ].join("");
  }

  function readSafeTrackSettings(track) {
    if (!track || typeof track.getSettings !== "function") {
      return {};
    }
    let settings;
    try {
      settings = track.getSettings();
    } catch (_error) {
      return {};
    }
    const allowedKeys = [
      "sampleRate",
      "sampleSize",
      "channelCount",
      "latency",
      "echoCancellation",
      "noiseSuppression",
      "autoGainControl"
    ];
    return allowedKeys.reduce((safeSettings, key) => {
      const value = settings[key];
      if (["string", "number", "boolean"].includes(typeof value)) {
        safeSettings[key] = value;
      }
      return safeSettings;
    }, {});
  }

  function getPhase(elapsedMs) {
    return DIAGNOSTIC_CONFIG.PHASES.find((phase) => (
      elapsedMs >= phase.startMs && elapsedMs < phase.endMs
    )) || DIAGNOSTIC_CONFIG.PHASES[DIAGNOSTIC_CONFIG.PHASES.length - 1];
  }

  function updatePhaseList(elements, activePhaseId) {
    const activeIndex = DIAGNOSTIC_CONFIG.PHASES.findIndex((phase) => phase.id === activePhaseId);
    elements.phaseItems.forEach((item) => {
      const itemIndex = DIAGNOSTIC_CONFIG.PHASES.findIndex((phase) => phase.id === item.dataset.phaseId);
      item.classList.toggle("is-current", itemIndex === activeIndex);
      item.classList.toggle("is-complete", itemIndex < activeIndex);
      if (itemIndex === activeIndex) {
        item.setAttribute("aria-current", "step");
      } else {
        item.removeAttribute("aria-current");
      }
    });
  }

  function completeAllPhases(elements) {
    elements.phaseItems.forEach((item) => {
      item.classList.remove("is-current");
      item.classList.add("is-complete");
      item.removeAttribute("aria-current");
    });
  }

  function resetPhaseList(elements) {
    elements.phaseItems.forEach((item) => {
      item.classList.remove("is-current", "is-complete");
      item.removeAttribute("aria-current");
    });
  }

  function resetResult(elements) {
    elements.resultCard.hidden = true;
    elements.resultChecks.replaceChildren();
    elements.downloadStatus.textContent = "JSONファイルをダウンロードします。見つからない場合は右のボタンを押してください。";
    elements.level.textContent = "--";
    elements.dbfs.textContent = "--";
    elements.countdown.textContent = "20";
    elements.progressFill.style.width = "0%";
    elements.progress.setAttribute("aria-valuenow", "0");
  }

  function setIdleUi(elements, statusText) {
    setBodyState("idle");
    elements.status.textContent = statusText;
    elements.phaseName.textContent = "開始の準備をしてください";
    elements.phaseInstruction.textContent = "下の手順を確認し、「20秒診断を開始」を押してください。";
    elements.countdown.textContent = "20";
    elements.level.textContent = "--";
    elements.dbfs.textContent = "--";
    elements.progressFill.style.width = "0%";
    elements.progress.setAttribute("aria-valuenow", "0");
    elements.hint.textContent = "開始後、画面の指示に合わせて音の大きさを変えてください。";
    resetPhaseList(elements);
  }

  function setButtons(elements, startDisabled, cancelEnabled) {
    elements.startButton.disabled = startDisabled;
    elements.cancelButton.disabled = !cancelEnabled;
  }

  function getState(level, config) {
    if (level <= config.QUIET_MAX) {
      return "quiet";
    }
    if (level <= config.NORMAL_MAX) {
      return "normal";
    }
    return "loud";
  }

  function reportStateToVisualState(status) {
    if (status === "pass") {
      return "quiet";
    }
    if (status === "review") {
      return "normal";
    }
    return "loud";
  }

  function setBodyState(state) {
    STATE_CLASSES.forEach((className) => document.body.classList.remove(className));
    document.body.classList.add(`state-${state}`);
  }

  function percentile(sortedValues, ratio) {
    if (!sortedValues.length) {
      return null;
    }
    const position = (sortedValues.length - 1) * ratio;
    const lowerIndex = Math.floor(position);
    const upperIndex = Math.ceil(position);
    if (lowerIndex === upperIndex) {
      return sortedValues[lowerIndex];
    }
    const weight = position - lowerIndex;
    return sortedValues[lowerIndex] * (1 - weight) + sortedValues[upperIndex] * weight;
  }

  function clamp(value, minimum, maximum) {
    if (!Number.isFinite(value)) {
      return minimum;
    }
    return Math.min(maximum, Math.max(minimum, value));
  }

  function round(value, decimals) {
    if (!Number.isFinite(value)) {
      return null;
    }
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
  }

  function finiteOrNull(value) {
    return Number.isFinite(value) ? value : null;
  }

  function formatMaybeNumber(value) {
    return Number.isFinite(value) ? String(value) : "--";
  }

  function safeTimezone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "unknown";
    } catch (_error) {
      return "unknown";
    }
  }

  function showError(elements, title, message) {
    elements.errorTitle.textContent = title;
    elements.errorMessage.textContent = message;
    elements.error.hidden = false;
  }

  function hideError(elements) {
    elements.error.hidden = true;
    elements.errorMessage.textContent = "";
  }

  function mapError(error) {
    const code = error && error.code;
    const name = error && error.name;
    if (code === "INSECURE_CONTEXT") {
      return "index.htmlを直接開かず、start_windows.batから起動してください。";
    }
    if (code === "MEDIA_DEVICES_UNSUPPORTED" || code === "WEB_AUDIO_UNSUPPORTED") {
      return "最新版のGoogle ChromeまたはMicrosoft Edgeを使用してください。";
    }
    if (code === "MICROPHONE_DISCONNECTED") {
      return "マイクとの接続が切れました。接続を確認して、もう一度お試しください。";
    }
    if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
      return "マイクの使用が許可されませんでした。ブラウザの設定からマイクを許可してください。";
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError" || code === "NO_AUDIO_TRACK") {
      return "利用可能なマイクが見つかりませんでした。接続とOSの入力設定を確認してください。";
    }
    if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
      return "マイクがほかのアプリケーションで使用されている可能性があります。ほかの音声アプリを閉じてください。";
    }
    return "診断中に問題が発生しました。測定を停止し、ページを再読み込みしてからお試しください。";
  }

  document.addEventListener("DOMContentLoaded", initializeDiagnostic, { once: true });
})();
