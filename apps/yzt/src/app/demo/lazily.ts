// 演示的 Mock 按需加载用（docs/demo/industry-space.md"页面里的 Mock"）

/** 第一次调用时加载，之后共用；加载失败时下次重新加载 */
export function lazily<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | undefined;
  return () => {
    if (!loading) {
      const started = load();
      loading = started;
      started.catch(() => {
        if (loading === started) {
          loading = undefined;
        }
      });
    }
    return loading;
  };
}
