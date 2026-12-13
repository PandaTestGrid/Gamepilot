/** 回放已录示范：列表 → 选一段 → 逐帧看画面和当时的动作。 */
import { create } from 'zustand';

import {
  datasetFrame,
  listDatasets,
  readDataset,
  type DemoSample,
  type DatasetSummary,
} from '@/lib/rpc/datasets';

interface DemoReviewState {
  readonly open: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly datasets: DatasetSummary[];
  readonly selected: string | null;
  readonly samples: DemoSample[];
  readonly frameIndex: number;
  readonly playing: boolean;
  readonly image: string | null;
  readonly openDialog: () => Promise<void>;
  readonly closeDialog: () => void;
  readonly selectDataset: (datasetId: string) => Promise<void>;
  readonly showFrame: (index: number) => Promise<void>;
  readonly play: () => void;
  readonly pause: () => void;
}

export const useDemoReviewStore = create<DemoReviewState>()((set, get) => ({
  open: false,
  loading: false,
  error: null,
  datasets: [],
  selected: null,
  samples: [],
  frameIndex: 0,
  playing: false,
  image: null,
  openDialog: async () => {
    set({ open: true, loading: true, error: null });
    try {
      const { datasets } = await listDatasets();
      set({ datasets, loading: false });
      const first = datasets[0];
      if (first) await get().selectDataset(first.datasetId);
    } catch (error) {
      set({ loading: false, error: errorText(error) });
    }
  },
  closeDialog: () => {
    stopTimer();
    set({ open: false, playing: false });
  },
  selectDataset: async (datasetId) => {
    stopTimer();
    set({ selected: datasetId, samples: [], frameIndex: 0, playing: false, image: null, error: null });
    try {
      const { samples } = await readDataset(datasetId);
      set({ samples });
      if (samples.length > 0) await get().showFrame(0);
    } catch (error) {
      set({ error: errorText(error) });
    }
  },
  play: () => {
    if (get().playing || get().samples.length < 2) return;
    set({ playing: true });
    stopTimer();
    timer = window.setInterval(() => {
      const { frameIndex, samples } = get();
      if (frameIndex >= samples.length - 1) {
        stopTimer();
        set({ playing: false });
        return;
      }
      void get().showFrame(frameIndex + 1);
    }, 200);
  },
  pause: () => {
    stopTimer();
    set({ playing: false });
  },
  showFrame: async (index) => {
    const datasetId = get().selected;
    if (!datasetId) return;
    try {
      const frame = await datasetFrame(datasetId, index);
      set({ frameIndex: index, image: `data:image/jpeg;base64,${frame.image}`, error: null });
    } catch (error) {
      set({ error: errorText(error) });
    }
  },
}));

let timer: number | null = null;

function stopTimer(): void {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
