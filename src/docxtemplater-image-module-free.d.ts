declare module 'docxtemplater-image-module-free' {
  export interface ImageModuleOptions {
    centered?: boolean
    fileType?: 'docx' | 'pptx'
    getImage: (tagValue: unknown, tagName: string) => ArrayBuffer | Uint8Array | Buffer | Promise<ArrayBuffer | Uint8Array | Buffer | null> | null
    getSize: (
      img: ArrayBuffer | Uint8Array | Buffer,
      tagValue: unknown,
      tagName: string
    ) => [number, number] | Promise<[number, number]>
  }

  export default class ImageModule {
    constructor(options: ImageModuleOptions)
  }
}