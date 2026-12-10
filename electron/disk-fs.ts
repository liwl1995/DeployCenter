import fs from 'node:fs';

/** 数据目录里的 ASAR 是待复制或清理的普通文件。 */
export const diskFs: typeof fs = process.versions.electron ? require('original-fs') : fs;
