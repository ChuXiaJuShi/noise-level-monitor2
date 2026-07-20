/**
 * Chart.jsを使った最近約30秒の履歴表示を管理します。
 * 保存するのは計算後の相対騒音レベルと時刻だけです。
 */
(function () {
  "use strict";

  class HistoryChartManager {
    constructor(canvas, config) {
      this.canvas = canvas;
      this.config = config;
      this.chart = null;
      this.available = false;
    }

    initialize() {
      if (!this.canvas || typeof window.Chart !== "function") {
        this.available = false;
        return false;
      }

      const now = Date.now();

      try {
        this.chart = new window.Chart(this.canvas.getContext("2d"), {
          type: "line",
          data: {
            datasets: [{
              label: "相対騒音レベル",
              data: [],
              parsing: false,
              normalized: true,
              borderColor: "#147a64",
              backgroundColor: "rgba(20, 122, 100, 0.10)",
              borderWidth: 2.5,
              pointRadius: 0,
              pointHitRadius: 8,
              tension: 0.22,
              fill: true
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            interaction: {
              intersect: false,
              mode: "nearest"
            },
            plugins: {
              legend: {
                display: false
              },
              tooltip: {
                displayColors: false,
                callbacks: {
                  title: (items) => items.length ? this.formatClock(items[0].parsed.x, true) : "",
                  label: (item) => `相対騒音レベル: ${Math.round(item.parsed.y)}`
                }
              }
            },
            scales: {
              x: {
                type: "linear",
                min: now - this.config.HISTORY_DURATION_MS,
                max: now,
                grid: {
                  color: "rgba(89, 104, 124, 0.10)",
                  drawTicks: false
                },
                border: {
                  display: false
                },
                ticks: {
                  color: "#748196",
                  maxTicksLimit: 7,
                  padding: 9,
                  callback: (value) => this.formatClock(Number(value), false)
                },
                title: {
                  display: true,
                  text: "時刻（最近約30秒）",
                  color: "#7b8799",
                  padding: { top: 10 },
                  font: { size: 11, weight: "600" }
                }
              },
              y: {
                min: 0,
                max: 100,
                grid: {
                  color: (context) => context.tick.value === 0
                    ? "rgba(89, 104, 124, 0.20)"
                    : "rgba(89, 104, 124, 0.10)",
                  drawTicks: false
                },
                border: {
                  display: false
                },
                ticks: {
                  color: "#748196",
                  stepSize: 20,
                  padding: 9
                },
                title: {
                  display: true,
                  text: "相対騒音レベル",
                  color: "#7b8799",
                  padding: { bottom: 6 },
                  font: { size: 11, weight: "600" }
                }
              }
            }
          }
        });
        this.available = true;
        return true;
      } catch (_error) {
        this.chart = null;
        this.available = false;
        return false;
      }
    }

    addPoint(level, measuredAt) {
      if (!this.available || !this.chart || !Number.isFinite(level)) {
        return;
      }

      const timestamp = Number.isFinite(measuredAt) ? measuredAt : Date.now();
      const cutoff = timestamp - this.config.HISTORY_DURATION_MS;
      const points = this.chart.data.datasets[0].data;

      points.push({ x: timestamp, y: Math.max(0, Math.min(100, level)) });
      while (points.length && points[0].x < cutoff) {
        points.shift();
      }

      this.chart.options.scales.x.min = cutoff;
      this.chart.options.scales.x.max = timestamp;
      this.chart.update("none");
    }

    reset() {
      if (!this.available || !this.chart) {
        return;
      }
      const now = Date.now();
      this.chart.data.datasets[0].data = [];
      this.chart.options.scales.x.min = now - this.config.HISTORY_DURATION_MS;
      this.chart.options.scales.x.max = now;
      this.chart.update("none");
    }

    formatClock(timestamp, includeSeconds) {
      const date = new Date(timestamp);
      if (Number.isNaN(date.getTime())) {
        return "--:--";
      }
      return new Intl.DateTimeFormat(this.config.LOCALE, {
        hour: "2-digit",
        minute: "2-digit",
        second: includeSeconds ? "2-digit" : undefined,
        hour12: false
      }).format(date);
    }
  }

  window.HistoryChartManager = HistoryChartManager;
})();
