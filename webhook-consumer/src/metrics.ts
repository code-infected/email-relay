export class Metrics {
  private counters: Map<string, number> = new Map();
  private gauges: Map<string, number> = new Map();
  
  increment(metric: string, value: number = 1, labels: Record<string, string> = {}) {
    const key = this.buildKey(metric, labels);
    this.counters.set(key, (this.counters.get(key) || 0) + value);
  }
  
  gauge(metric: string, value: number, labels: Record<string, string> = {}) {
    const key = this.buildKey(metric, labels);
    this.gauges.set(key, value);
  }
  
  private buildKey(metric: string, labels: Record<string, string>): string {
    const labelStr = Object.entries(labels)
      .map(([k, v]) => `${k}="${v}"`)
      .join(',');
    return labelStr ? `${metric}{${labelStr}}` : metric;
  }
  
  exportPrometheus(): string {
    const lines: string[] = [];
    
    for (const [key, value] of this.counters) {
      lines.push(`${key} ${value}`);
    }
    
    for (const [key, value] of this.gauges) {
      lines.push(`${key} ${value}`);
    }
    
    return lines.join('\n');
  }
}

export const metrics = new Metrics();
