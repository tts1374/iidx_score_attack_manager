// Service messages are diagnostic details, never display text.
export function songMasterResultKey(
  result: { ok: boolean; source: string; message?: string | null },
  hasSavedData: boolean,
): string {
  if (!result.ok || result.source === 'local_cache') {
    if (result.message?.includes('schema_mismatch')) return 'common.song_data.schema_mismatch';
    return hasSavedData ? 'common.song_data.retry_cached' : 'common.song_data.retry_initial';
  }
  if (result.source === 'up_to_date') return 'common.song_data.up_to_date';
  if (result.source === 'github_download' || result.source === 'initial_download') return 'common.song_master.updated';
  return 'settings.song_data.result.success';
}
