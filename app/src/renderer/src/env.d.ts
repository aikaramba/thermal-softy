import type { ThermalApi } from '@shared/ipc'

declare global {
  interface Window {
    thermal: ThermalApi
  }
}
