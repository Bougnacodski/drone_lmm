import type { DroneApi } from '../core/api'

declare global {
  interface Window {
    drone: DroneApi
  }
}
