import { create } from "zustand";

export interface Job {
  id: string;
  label: string;
  done: number;
  total: number;
  cancelled: boolean;
}

interface JobsStore {
  jobs: Job[];
  start: (label: string, total: number) => Job;
  progress: (id: string, done: number, label?: string) => void;
  finish: (id: string) => void;
  cancel: (id: string) => void;
}

let n = 0;
export const useJobs = create<JobsStore>((set, get) => ({
  jobs: [],
  start(label, total) {
    const job: Job = { id: `job${++n}`, label, done: 0, total, cancelled: false };
    set((s) => ({ jobs: [...s.jobs, job] }));
    return job;
  },
  progress: (id, done, label) => set((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, done, label: label ?? j.label } : j)) })),
  finish: (id) => set((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) })),
  cancel(id) {
    // Mutate in place too: long loops hold the job object and check `cancelled` each iteration.
    const j = get().jobs.find((x) => x.id === id);
    if (j) j.cancelled = true;
    set((s) => ({ jobs: s.jobs.map((x) => (x.id === id ? { ...x, cancelled: true } : x)) }));
  },
}));
