export class Metrics {
  constructor() {
    this.startedAt = Date.now();
    this.counters = new Map();
    this.gauges = new Map();
  }

  inc(name, labels = {}, by = 1) {
    const key = `${name}${render(labels)}`;
    this.counters.set(key, (this.counters.get(key) || 0) + by);
  }

  set(name, labels = {}, value) {
    this.gauges.set(`${name}${render(labels)}`, value);
  }

  text() {
    const lines = [
      '# HELP sidecar_uptime_seconds Seconds since the sidecar started.',
      '# TYPE sidecar_uptime_seconds gauge',
      `sidecar_uptime_seconds ${((Date.now() - this.startedAt) / 1000).toFixed(1)}`,
    ];
    for (const [key, value] of this.gauges) lines.push(`${key} ${value}`);
    for (const [key, value] of this.counters) lines.push(`${key} ${value}`);
    return `${lines.join('\n')}\n`;
  }
}

function render(labels) {
  const entries = Object.entries(labels);
  if (!entries.length) return '';
  return `{${entries.map(([k, v]) => `${k}="${String(v).replace(/"/g, '\\"')}"`).join(',')}}`;
}
