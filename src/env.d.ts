interface Window {
  studio: {
    invoke<T = unknown>(action: string, payload?: Record<string, unknown>): Promise<T>;
  };
}
