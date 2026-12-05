import {
  ODDS_DEDUP_PREV_CHUNK, ODDS_DEDUP_PREV_ROW_CAP, ODDS_DEDUP_PREV_MAX_CHUNKS,
  ODDS_DEDUP_PREV_WINDOW_MS, ODDS_DEDUP_PREV_TIME_RESERVE_MS, toPrev,
} from './odds-dedup.mjs';
import {COLLECTOR_REQUEST_TIMEOUT_MS} from './request-deadline.mjs';

// Missing or truncated captures always leave the writer free to persist a new row.
export async function previousSnapshots(client, due, markets, wideMarkets, budgetEnd) {
  const previous = new Map();
  const ids = [...new Set(due.map(({r}) => Number(r.fxid)))];
  const columns = ['fxid','captured_at','mins_to_kick','books','prices',...markets,...Object.values(wideMarkets)].join(',');
  const end = budgetEnd - ODDS_DEDUP_PREV_TIME_RESERVE_MS;
  for (let offset = 0; offset < Math.min(ids.length, ODDS_DEDUP_PREV_CHUNK * ODDS_DEDUP_PREV_MAX_CHUNKS); offset += ODDS_DEDUP_PREV_CHUNK) {
    const now = Date.now();
    const remaining = end - now;
    if (remaining < 1) break;
    try {
      const {data,error} = await client.from('odds_snapshots').select(columns)
        .in('fxid', ids.slice(offset,offset + ODDS_DEDUP_PREV_CHUNK))
        .gte('captured_at',new Date(now - ODDS_DEDUP_PREV_WINDOW_MS).toISOString())
        .lte('captured_at',new Date(now).toISOString())
        .order('captured_at',{ascending:false}).limit(ODDS_DEDUP_PREV_ROW_CAP)
        .abortSignal(AbortSignal.timeout(Math.min(remaining,COLLECTOR_REQUEST_TIMEOUT_MS)));
      if (error) break;
      for (const row of data ?? []) {
        const id = Number(row.fxid);
        if (!previous.has(id)) previous.set(id,toPrev(row));
      }
    } catch {
      break;
    }
  }
  return previous;
}
