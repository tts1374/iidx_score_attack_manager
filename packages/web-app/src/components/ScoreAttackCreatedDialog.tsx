import React from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { buildScoreAttackAdminPath, buildScoreAttackResultsPath } from '../utils/score-attack-route';

export interface CreatedOnlineTournament {
  tournamentUuid: string;
  remoteTournamentId: string;
  adminToken: string;
}

export function ScoreAttackCreatedDialog({ created, onClose }: { created: CreatedOnlineTournament; onClose: () => void }) {
  const { t } = useTranslation();
  const [copyResult, setCopyResult] = React.useState<'copied' | 'failed' | null>(null);
  const items = [
    { key: 'score_attack.create.admin_token', value: created.adminToken },
    { key: 'score_attack.create.admin_link', value: `${window.location.origin}${buildScoreAttackAdminPath(created.remoteTournamentId)}#token=${encodeURIComponent(created.adminToken)}` },
    { key: 'score_attack.create.results_link', value: `${window.location.origin}${buildScoreAttackResultsPath(created.remoteTournamentId)}` },
  ];
  return <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="sa-created-title"
    slotProps={{ paper: { sx: { m: { xs: 1, sm: 4 }, width: { xs: 'calc(100% - 16px)', sm: '100%' }, maxHeight: 'calc(100% - 16px)' } } }}>
    <DialogTitle id="sa-created-title">{t('score_attack.create.created')}</DialogTitle>
    <DialogContent>
      <Stack spacing={2} sx={{ pt: 1 }}>
        <Alert severity="warning">{t('score_attack.create.admin_once_notice')}</Alert>
        {items.map((item) => <Stack key={item.key} spacing={1}>
          <TextField fullWidth label={t(item.key)} value={item.value} multiline slotProps={{ input: { readOnly: true } }} />
          <Button variant="outlined" aria-label={t('score_attack.create.copy_value', { label: t(item.key) })} onClick={() => {
            void (async () => {
              try { await navigator.clipboard.writeText(item.value); setCopyResult('copied'); }
              catch { setCopyResult('failed'); }
            })();
          }}>{t('common.copy')}</Button>
        </Stack>)}
        {copyResult ? <Alert severity={copyResult === 'copied' ? 'success' : 'error'} role="status">
          {t(copyResult === 'copied' ? 'settings.logs.copied' : 'settings.logs.copy_failed')}
        </Alert> : null}
      </Stack>
    </DialogContent>
    <DialogActions><Button onClick={onClose}>{t('common.close')}</Button></DialogActions>
  </Dialog>;
}
