import { rpc } from './transport';
export interface ImageEdits { readonly crop?: readonly [number, number, number, number]; readonly flipX?: boolean; readonly flipY?: boolean; readonly rotate?: number; }
export interface NavImageRender { readonly image: string; readonly width: number; readonly height: number; readonly previewWidth: number; readonly previewHeight: number; }
export const renderNavImage = (id: string, edits: ImageEdits): Promise<NavImageRender> => rpc('nav.image.render', { id, edits });
export const exportNavImage = (id: string, edits: ImageEdits, format: 'png' | 'jpg' | 'pdf', path: string): Promise<{ readonly path: string; readonly width: number; readonly height: number }> => rpc('nav.image.export', { id, edits, format, path, overwrite: true });
