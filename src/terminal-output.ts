export const stripAnsi = (text: string) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');

/** 日志显示还需隐藏终端标题、超链接和实时分片末尾尚未接收完整的控制码。 */
export const plainLogText = (text: string) => text.includes('\x1b')
  ? stripAnsi(text).replace(/\x1b\][^\x07\x1b\r\n]*(?:\x07|\x1b\\|\x1b?$)|\x1b(?:\[[0-?]*[ -/]*)?$/g, '')
  : text;
