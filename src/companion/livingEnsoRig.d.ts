export function mountLivingEnso(anchor: () => HTMLElement | null, instanceId: string, stay?: boolean): {
  update(key: string): void
  dispose(): void
}
