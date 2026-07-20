/**
 * アプリケーション設定
 * 閾値や表示速度を変更するときは、原則としてこのファイルだけを編集します。
 */
(function () {
  "use strict";

  window.NoiseMonitorConfig = Object.freeze({
    // dBFSから相対騒音レベル（0〜100）へ変換する範囲
    MIN_DBFS: -60,
    MAX_DBFS: 0,
    RMS_FLOOR: 0.00000001,

    // 0より大きく1以下。大きいほど表示が素早く反応します。
    SMOOTHING_ALPHA: 0.22,

    // 状態判定の上限（0〜34: 静か、35〜69: 普通、70〜100: 騒がしい）
    QUIET_MAX: 34,
    NORMAL_MAX: 69,

    // 描画と履歴
    DISPLAY_UPDATE_INTERVAL_MS: 80,
    CHART_UPDATE_INTERVAL_MS: 300,
    HISTORY_DURATION_MS: 30000,
    FFT_SIZE: 2048,

    // 表示
    DBFS_DECIMAL_PLACES: 1,
    LOCALE: "ja-JP"
  });
})();
