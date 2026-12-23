export const RECENT_ROWS = 5;
// Of the idle agents, only the most recently active (highest state_change_seq)
// are read by default, never all of them: as many as home lists, plus spare
// reads for idle agents it lists as finished.
const FINISHED_IDLE_SPARE_READS = 3;
export const RECENT_IDLE_READS = RECENT_ROWS + FINISHED_IDLE_SPARE_READS;

/** @param {{ state_change_seq?: unknown }} agent */
export const seqOf = (agent) => (typeof agent.state_change_seq === "number" ? agent.state_change_seq : -Infinity);
