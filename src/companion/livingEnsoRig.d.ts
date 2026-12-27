export function mountLivingEnso(anchor: () => HTMLElement | null, instanceId: string): {
  update(key: string): void
  dispose(): void
}
