/** One GPU encoder owner, with interactive work ahead of queued refinement.
 * A batch can yield between completed tiles, never inside a GPU encoder.
 * Supports newest-queued-update coalescing (`runLatest`, Graphite #5100) so
 * rapid drag/zoom bursts skip obsolete pending work instead of queueing stale frames. */
// A scheduling quantum in completed jobs, not milliseconds or GPU submissions.
// Keep the interactive burst short while amortizing one lane restoration per tile.
export const GPU_PRIORITY_BURST = 4

type QueuedTask = {
  work: () => Promise<void>
  priority: number
  key?: string
  resolve: (executed: boolean) => void
  reject: (error: unknown) => void
}

export class RenderWorkQueue {
  private running = false
  private tasks: QueuedTask[] = []
  /** Content-free counter of superseded queued tasks dropped before starting. */
  coalescedCount = 0

  run(work: () => Promise<void>, priority = 0): Promise<void> {
    const done = new Promise<void>((resolve, reject) =>
      this.tasks.push({
        work,
        priority,
        resolve: () => resolve(),
        reject,
      }),
    )
    void this.drain()
    return done
  }

  /** Enqueue work under a coalescing `key`. Any older not-yet-started queued
   * task sharing `key` is superseded immediately and resolves to `false` without
   * running, ensuring burst updates execute only the newest state. */
  runLatest(key: string, work: () => Promise<void>, priority = 0): Promise<boolean> {
    for (let i = this.tasks.length - 1; i >= 0; i--) {
      if (this.tasks[i].key === key) {
        const superseded = this.tasks.splice(i, 1)[0]
        this.coalescedCount++
        superseded.resolve(false)
      }
    }
    const done = new Promise<boolean>((resolve, reject) =>
      this.tasks.push({ work, priority, key, resolve, reject }),
    )
    void this.drain()
    return done
  }

  pendingFor(key: string): number {
    let count = 0
    for (const task of this.tasks) if (task.key === key) count++
    return count
  }

  /** Called only by the current owner at a completed-frame boundary. Equal
   * priority work stays queued, preserving document revision order. */
  async yieldToHigherPriority(priority: number, maxTasks = Infinity): Promise<void> {
    // Tile callers bound interruptions so a stream of new pointer jobs cannot
    // monopolize a suspended batch. Commit barriers retain the unbounded default.
    let completed = 0
    while (completed < maxTasks && this.tasks.some(task => task.priority > priority)) {
      let best = 0
      for (let i = 1; i < this.tasks.length; i++)
        if (this.tasks[i].priority > this.tasks[best].priority) best = i
      const task = this.tasks.splice(best, 1)[0]
      try { await task.work(); task.resolve(true) }
      catch (error) { task.reject(error) }
      completed++
    }
  }

  private async drain() {
    if (this.running) return
    this.running = true
    try {
      while (this.tasks.length) {
        let best = 0
        for (let i = 1; i < this.tasks.length; i++)
          if (this.tasks[i].priority > this.tasks[best].priority) best = i
        const task = this.tasks.splice(best, 1)[0]
        try {
          await task.work()
          task.resolve(true)
        } catch (error) {
          task.reject(error)
        }
      }
    } finally {
      this.running = false
    }
  }
}
