/** One frame's route as the engine returned it, in image-normalized coordinates. Display only: the engine steers. */
export interface RouteGrid { width: number; height: number; safe: Uint8Array }

export interface RouteResult {
  grid?: RouteGrid;
  /** Perspective grid on the walkable ground, and through the character, as SVG paths. */
  groundMesh?: string;
  inferredGroundMesh?: string;
  startConnector?: [number, number][];
  /** Chosen forward destination (normalized); lets the next frame prefer the same one. */
  goal?: [number, number];
  /** Relative inverse-depth at each path vertex, for perspective ribbon width. */
  perspective?: number[];
  points: [number, number][];
  status: 'ok' | 'blocked' | 'no_path' | 'invalid';
  reason: string;
}
