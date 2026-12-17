import type { ClothStudioApi } from '../shared/types'

declare global {
  interface Window {
    clothStudio: ClothStudioApi
  }
}

export {}
