declare module '*generated/changelog.json' {
  const releases: {
    version: string;
    changes: { category: '新增' | '优化' | '修复' | '调整'; description: string }[];
  }[];
  export default releases;
}
