import { describe, expect, it } from 'vitest';
import { importDockerEnvFile } from '../src/docker-run-validation';

const encode = (text: string) => new TextEncoder().encode(text).buffer;

describe('容器环境变量文件导入', () => {
  it('读取 UTF-8 BOM、注释和空行，保留值中的等号、引号及空格', () => {
    expect(importDockerEnvFile(encode('\uFEFF  # CRLF\r\n\r\nAPP_ENV=测试\r\nEMPTY=\r\nTOKEN=  "a=b#c"  \r\nRAW=${APP_ENV}'), [
      { key: 'EXISTING', value: '保留' },
    ])).toEqual([
      { key: 'EXISTING', value: '保留' },
      { key: 'APP_ENV', value: '测试' },
      { key: 'EMPTY', value: '' },
      { key: 'TOKEN', value: '  "a=b#c"  ' },
      { key: 'RAW', value: '${APP_ENV}' },
    ]);
  });

  it('拒绝文件内或表单字段的同名变量，保留已有输入', () => {
    const existing = [{ key: 'APP_ENV', value: 'old' }];
    expect(() => importDockerEnvFile(encode('TOKEN=first\nTOKEN=second'), [])).toThrow('第 2 行的变量名重复');
    expect(() => importDockerEnvFile(encode('FIRST=first\nAPP_ENV=new'), existing)).toThrow('第 2 行的变量名重复');
    expect(existing).toEqual([{ key: 'APP_ENV', value: 'old' }]);
  });

  it('报告出错行并避免将变量值放进错误消息', () => {
    expect(() => importDockerEnvFile(encode('# 注释\nMISSING_VALUE'), [])).toThrow('第 2 行缺少等号');
    expect(() => importDockerEnvFile(encode('export TOKEN=value'), [])).toThrow('第 1 行的变量名无效');
    expect(() => importDockerEnvFile(encode('SECRET=fixture-value\0'), [])).toThrow('第 1 行：变量值过长或包含空字符。');
    expect(() => importDockerEnvFile(encode('# 注释\n'), [])).toThrow('没有可导入的环境变量');
    expect(() => importDockerEnvFile(new Uint8Array([0xff]).buffer, [])).toThrow('UTF-8');
  });

  it('合并后的数量沿用运行容器的限制', () => {
    const existing = Array.from({ length: 99 }, (_, index) => ({ key: 'KEY_' + index, value: '' }));
    expect(importDockerEnvFile(encode('ONE=1'), existing)).toHaveLength(100);
    expect(() => importDockerEnvFile(encode('ONE=1\nTWO=2'), existing)).toThrow('最多添加 100 个环境变量');
  });
});
