import { create } from 'zustand';

interface MapGridState {
  snap: boolean;
  setSnap: (snap: boolean) => void;
  enabled: boolean;
  cellSize: number;
  setEnabled: (enabled: boolean) => void;
  setCellSize: (size: number) => void;
}
export const useMapGridStore = create<MapGridState>(set => ({
  enabled: true, cellSize: 100, snap: true,
  setSnap: snap => set({ snap }),
  setEnabled: enabled => set({ enabled }),
  setCellSize: cellSize => { if (Number.isSafeInteger(cellSize) && cellSize >= 1 && cellSize <= 32768) set({ cellSize }); },
}));
