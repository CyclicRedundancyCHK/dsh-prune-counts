import { PRUNE_MARKER, ToolResultPruner } from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import { annotate } from './counts.js'

/** The host owns all slicing, rich blocks, token metering, replay and persistence. */
export default class PruneCounts extends ToolResultPruner {
  pruneContent(blocks) {
    const pruned = super.pruneContent(blocks)
    if (pruned === null) return null
    return annotate(blocks, pruned, this.config, PRUNE_MARKER)
  }
}
