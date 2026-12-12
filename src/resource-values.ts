const decimal = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function resourceBytes(bytes: number) {
  const unit = bytes > 0 ? Math.max(0, Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))) : 0;
  return decimal.format(bytes / 1024 ** unit) + ' ' + units[unit];
}

export const resourceTime = (time: number) => new Date(time).toLocaleTimeString('zh-CN', { hour12: false });
