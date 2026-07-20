/**
 * 画面表示、開始・停止操作、エラー表示をまとめて管理します。
 */
(function () {
  "use strict";

  const STATE_CLASSES = ["state-idle", "state-quiet", "state-normal", "state-loud"];

  function initializeApplication() {
    const config = window.NoiseMonitorConfig;
    const AudioLevelMonitor = window.AudioLevelMonitor;
    const HistoryChartManager = window.HistoryChartManager;

    const elements = {
      startButton: document.getElementById("startButton"),
      stopButton: document.getElementById("stopButton"),
      resetHistoryButton: document.getElementById("resetHistoryButton"),
      dismissErrorButton: document.getElementById("dismissErrorButton"),
      errorBanner: document.getElementById("errorBanner"),
      errorTitle: document.getElementById("errorTitle"),
      errorMessage: document.getElementById("errorMessage"),
      levelValue: document.getElementById("levelValue"),
      dbfsValue: document.getElementById("dbfsValue"),
      statusName: document.getElementById("statusName"),
      levelBar: document.getElementById("levelBar"),
      levelBarFill: document.getElementById("levelBarFill"),
      microphoneState: document.getElementById("microphoneState"),
      microphoneIndicator: document.getElementById("microphoneIndicator"),
      elapsedTime: document.getElementById("elapsedTime"),
      startedAt: document.getElementById("startedAt"),
      controlHint: document.getElementById("controlHint"),
      historyChart: document.getElementById("historyChart"),
      chartWarning: document.getElementById("chartWarning")
    };

    if (!config || typeof AudioLevelMonitor !== "function") {
      showFatalInitializationError(elements);
      return;
    }

    const audioMonitor = new AudioLevelMonitor(config);
    const chartManager = typeof HistoryChartManager === "function"
      ? new HistoryChartManager(elements.historyChart, config)
      : null;

    let isMeasuring = false;
    let isStarting = false;
    let isStopping = false;
    let measurementStartedAt = null;
    let latestMeasurement = null;
    let chartTimerId = null;
    let elapsedTimerId = null;
    let hintResetTimerId = null;

    const chartAvailable = Boolean(chartManager && chartManager.initialize());
    if (!chartAvailable) {
      elements.chartWarning.hidden = false;
      elements.resetHistoryButton.disabled = true;
    }

    setVisualState("idle", "未測定", elements);
    updateNotMeasuredValues(elements);

    elements.startButton.addEventListener("click", startMeasurement);
    elements.stopButton.addEventListener("click", () => stopMeasurement());
    elements.resetHistoryButton.addEventListener("click", resetHistory);
    elements.dismissErrorButton.addEventListener("click", hideError);

    window.addEventListener("pagehide", releaseResourcesImmediately);
    window.addEventListener("beforeunload", releaseResourcesImmediately);
    window.addEventListener("error", handleUnexpectedWindowError);
    window.addEventListener("unhandledrejection", handleUnhandledRejection);

    async function startMeasurement() {
      if (isMeasuring || isStarting || isStopping) {
        return;
      }

      isStarting = true;
      hideError();
      setStartingView(elements);

      try {
        const started = await audioMonitor.start(handleAudioSample, handleRuntimeIssue);
        if (!started) {
          throw new Error("START_CANCELLED");
        }

        measurementStartedAt = Date.now();
        latestMeasurement = null;
        isMeasuring = true;
        setMeasuringView(elements, measurementStartedAt, config.LOCALE);
        startTimers();
      } catch (error) {
        isMeasuring = false;
        await audioMonitor.stop();
        setStoppedView(elements, false);
        showMappedError(error);
      } finally {
        isStarting = false;
        updateButtons();
      }
    }

    async function stopMeasurement() {
      if ((!isMeasuring && !isStarting) || isStopping) {
        return;
      }

      isStopping = true;
      isMeasuring = false;
      clearTimers();
      updateButtons();
      elements.microphoneState.textContent = "停止処理中…";

      try {
        await audioMonitor.stop();
      } finally {
        measurementStartedAt = null;
        latestMeasurement = null;
        isStarting = false;
        isStopping = false;
        setStoppedView(elements, true);
        updateButtons();
      }
    }

    function handleAudioSample(measurement) {
      if (!isMeasuring || !measurement) {
        return;
      }

      latestMeasurement = measurement;
      const roundedLevel = Math.round(measurement.level);
      const state = getStateForLevel(roundedLevel, config);

      elements.levelValue.textContent = String(roundedLevel);
      elements.dbfsValue.textContent = `${measurement.dbfs.toFixed(config.DBFS_DECIMAL_PLACES)} dBFS`;
      elements.levelBarFill.style.width = `${measurement.level.toFixed(2)}%`;
      elements.levelBar.setAttribute("aria-valuenow", String(roundedLevel));
      elements.levelBar.setAttribute("aria-valuetext", `${roundedLevel}、${state.label}`);
      setVisualState(state.key, state.label, elements);
    }

    function handleRuntimeIssue(error) {
      showMappedError(error, "測定中に問題が発生しました");
    }

    function startTimers() {
      clearTimers();

      elapsedTimerId = window.setInterval(() => {
        if (isMeasuring && measurementStartedAt) {
          elements.elapsedTime.textContent = formatElapsed(Date.now() - measurementStartedAt);
        }
      }, 250);

      if (chartAvailable) {
        chartTimerId = window.setInterval(() => {
          if (isMeasuring && latestMeasurement) {
            chartManager.addPoint(latestMeasurement.level, Date.now());
          }
        }, config.CHART_UPDATE_INTERVAL_MS);
      }
    }

    function clearTimers() {
      if (chartTimerId !== null) {
        window.clearInterval(chartTimerId);
        chartTimerId = null;
      }
      if (elapsedTimerId !== null) {
        window.clearInterval(elapsedTimerId);
        elapsedTimerId = null;
      }
    }

    function resetHistory() {
      if (!chartAvailable) {
        return;
      }
      chartManager.reset();
      announceTemporaryHint("履歴をリセットしました。音声データは保存されていません。");
    }

    function announceTemporaryHint(message) {
      if (hintResetTimerId !== null) {
        window.clearTimeout(hintResetTimerId);
      }
      elements.controlHint.textContent = message;
      hintResetTimerId = window.setTimeout(() => {
        elements.controlHint.textContent = isMeasuring
          ? "測定中です。終了するときは「測定停止」を押してください。"
          : "「測定開始」を押すまで、マイクへのアクセスは要求されません。";
        hintResetTimerId = null;
      }, 2600);
    }

    function updateButtons() {
      elements.startButton.disabled = isMeasuring || isStarting || isStopping;
      elements.stopButton.disabled = !isMeasuring || isStarting || isStopping;
    }

    function showMappedError(error, title) {
      const message = mapErrorToJapanese(error);
      elements.errorTitle.textContent = title || "測定を開始できませんでした";
      elements.errorMessage.textContent = message;
      elements.errorBanner.hidden = false;
    }

    function hideError() {
      elements.errorBanner.hidden = true;
      elements.errorMessage.textContent = "";
    }

    function handleUnexpectedWindowError(event) {
      if (event && event.error && event.error.name === "ResizeObserverLoopError") {
        return;
      }
      elements.errorTitle.textContent = "予期しない問題が発生しました";
      elements.errorMessage.textContent = "ページを再読み込みしてください。測定中の場合は、マイクが自動的に解放されます。";
      elements.errorBanner.hidden = false;
    }

    function handleUnhandledRejection() {
      elements.errorTitle.textContent = "処理を完了できませんでした";
      elements.errorMessage.textContent = "測定を停止してから、もう一度お試しください。問題が続く場合はページを再読み込みしてください。";
      elements.errorBanner.hidden = false;
    }

    function releaseResourcesImmediately() {
      clearTimers();
      if (hintResetTimerId !== null) {
        window.clearTimeout(hintResetTimerId);
        hintResetTimerId = null;
      }
      audioMonitor.releaseImmediately();
    }
  }

  function getStateForLevel(level, config) {
    if (level <= config.QUIET_MAX) {
      return { key: "quiet", label: "静か" };
    }
    if (level <= config.NORMAL_MAX) {
      return { key: "normal", label: "普通" };
    }
    return { key: "loud", label: "騒がしい" };
  }

  function setVisualState(stateKey, label, elements) {
    STATE_CLASSES.forEach((className) => document.body.classList.remove(className));
    document.body.classList.add(`state-${stateKey}`);
    elements.statusName.textContent = label;
  }

  function updateNotMeasuredValues(elements) {
    elements.levelValue.textContent = "--";
    elements.dbfsValue.textContent = "--";
    elements.levelBarFill.style.width = "0%";
    elements.levelBar.removeAttribute("aria-valuenow");
    elements.levelBar.setAttribute("aria-valuetext", "未測定");
    elements.microphoneState.textContent = "停止中";
    elements.microphoneIndicator.classList.remove("is-active");
    elements.elapsedTime.textContent = "00:00";
    elements.startedAt.textContent = "--:--:--";
  }

  function setStartingView(elements) {
    elements.startButton.disabled = true;
    elements.stopButton.disabled = true;
    elements.microphoneState.textContent = "接続中…";
    elements.microphoneIndicator.classList.remove("is-active");
    elements.controlHint.textContent = "ブラウザに表示される確認画面で、マイクの使用を許可してください。";
  }

  function setMeasuringView(elements, startedAt, locale) {
    elements.startButton.disabled = true;
    elements.stopButton.disabled = false;
    elements.microphoneState.textContent = "測定中";
    elements.microphoneIndicator.classList.add("is-active");
    elements.elapsedTime.textContent = "00:00";
    elements.startedAt.textContent = new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    }).format(new Date(startedAt));
    elements.controlHint.textContent = "測定中です。終了するときは「測定停止」を押してください。";
  }

  function setStoppedView(elements, wasRunning) {
    updateNotMeasuredValues(elements);
    setVisualState("idle", wasRunning ? "停止中" : "未測定", elements);
    elements.levelBar.setAttribute("aria-valuetext", wasRunning ? "停止中" : "未測定");
    elements.controlHint.textContent = wasRunning
      ? "測定を停止し、マイクを解放しました。もう一度開始できます。"
      : "「測定開始」を押すまで、マイクへのアクセスは要求されません。";
  }

  function formatElapsed(milliseconds) {
    const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const twoDigits = (value) => String(value).padStart(2, "0");
    return hours > 0
      ? `${twoDigits(hours)}:${twoDigits(minutes)}:${twoDigits(seconds)}`
      : `${twoDigits(minutes)}:${twoDigits(seconds)}`;
  }

  function mapErrorToJapanese(error) {
    const code = error && error.code;
    const name = error && error.name;

    if (code === "INSECURE_CONTEXT") {
      return "index.htmlを直接開かず、start_windows.batから起動してください。ローカルWebサーバー上でのみマイクを利用できます。";
    }
    if (code === "MEDIA_DEVICES_UNSUPPORTED" || code === "WEB_AUDIO_UNSUPPORTED") {
      return "このブラウザは必要な音声機能に対応していません。最新版のGoogle ChromeまたはMicrosoft Edgeを使用してください。";
    }
    if (code === "AUDIO_CONTEXT_FAILED") {
      return "音声処理を開始できませんでした。ほかの音声アプリを閉じ、ページを再読み込みしてからお試しください。";
    }
    if (code === "AUDIO_CONTEXT_SUSPENDED") {
      return "ブラウザの音声処理が一時停止しました。測定を停止してから、もう一度開始してください。";
    }
    if (code === "PROCESSING_FAILED") {
      return "音量の計算を続けられませんでした。測定を停止してから、もう一度開始してください。";
    }
    if (code === "NO_AUDIO_TRACK") {
      return "利用可能なマイクが見つかりませんでした。マイクが接続され、有効になっているか確認してください。";
    }
    if (code === "MICROPHONE_DISCONNECTED") {
      return "マイクとの接続が切れました。測定を停止し、マイクを接続し直してから再開してください。";
    }

    switch (name) {
      case "NotAllowedError":
      case "PermissionDeniedError":
      case "SecurityError":
        return "マイクの使用が許可されませんでした。ブラウザのアドレスバー付近にある設定からマイクを許可し、もう一度お試しください。";
      case "NotFoundError":
      case "DevicesNotFoundError":
        return "利用可能なマイクが見つかりませんでした。マイクが接続され、有効になっているか確認してください。";
      case "NotReadableError":
      case "TrackStartError":
      case "AbortError":
        return "マイクを読み取れませんでした。ほかのアプリケーションで使用されている可能性があります。ほかの音声アプリを閉じて再試行してください。";
      case "OverconstrainedError":
        return "この端末のマイク設定を利用できませんでした。ブラウザまたはOSのマイク設定を確認してください。";
      default:
        return "マイクの開始中に問題が発生しました。マイクの接続とブラウザの権限を確認し、もう一度お試しください。";
    }
  }

  function showFatalInitializationError(elements) {
    elements.errorTitle.textContent = "アプリケーションを読み込めませんでした";
    elements.errorMessage.textContent = "必要なファイルを読み込めませんでした。ZIPをもう一度展開し、start_windows.batから起動してください。";
    elements.errorBanner.hidden = false;
    elements.startButton.disabled = true;
    elements.stopButton.disabled = true;
    elements.resetHistoryButton.disabled = true;
  }

  document.addEventListener("DOMContentLoaded", initializeApplication, { once: true });
})();
