export function mountLivingEnso(anchor: () => HTMLElement | null, instanceId: string, dock: () => HTMLElement | null, onPlacement: (placement: 'hidden' | 'anchor' | 'dock') => void): {
  update(key: string, stay?: boolean): void
  dispose(): void
}
