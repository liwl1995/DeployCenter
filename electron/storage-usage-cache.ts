/** 同一数据目录复用上次统计结果。清理期间开始的旧扫描不能覆盖清理后的结果。 */
export class StorageUsageCache<T> {
  private current?: T;
  private pending?: { generation: number; promise: Promise<T> };
  private generation = 0;

  constructor(private scan: () => Promise<T>) {}

  invalidate() {
    this.current = undefined;
    this.generation++;
  }

  /** 扫描期间发生清理时，页面只接收最新一代结果。 */
  async latest(refresh = false): Promise<T> {
    const generation = this.generation;
    try {
      const value = await this.read(refresh);
      if (generation === this.generation) return value;
    } catch (error) {
      if (generation === this.generation) throw error;
    }
    return this.latest();
  }

  read(refresh = false): Promise<T> {
    if (!refresh && this.current !== undefined) return Promise.resolve(this.current);
    if (this.pending) {
      if (this.pending.generation === this.generation) return this.pending.promise;
      return this.pending.promise.then(
        () => this.read(refresh),
        () => this.read(refresh),
      );
    }
    const generation = this.generation;
    const promise = this.scan().then((value) => {
      if (generation === this.generation) this.current = value;
      return value;
    }).finally(() => {
      this.pending = undefined;
    });
    this.pending = { generation, promise };
    return promise;
  }
}
