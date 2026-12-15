import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ScoreAttackCreatedDialog } from './ScoreAttackCreatedDialog';
import { buildScoreAttackAdminPath, buildScoreAttackResultsPath } from '../utils/score-attack-route';
import i18n from '../i18n';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('online creation completion dialog', () => {
  it('shows the one-time warning, copies all three values, reports failure and closes', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const onClose = vi.fn();
    render(<ScoreAttackCreatedDialog created={{ tournamentUuid: 'local', remoteTournamentId: 'remote', adminToken: 'synthetic-token' }} onClose={onClose} />);
    expect(screen.getByText(i18n.t('score_attack.create.admin_once_notice'))).toBeTruthy();
    for (const [key, value] of [
      ['admin_token', 'synthetic-token'],
      ['admin_link', `${window.location.origin}${buildScoreAttackAdminPath('remote')}#token=synthetic-token`],
      ['results_link', `${window.location.origin}${buildScoreAttackResultsPath('remote')}`],
    ]) {
      expect((screen.getByLabelText(i18n.t(`score_attack.create.${key}`)) as HTMLTextAreaElement).value).toBe(value);
      await user.click(screen.getByRole('button', { name: i18n.t('score_attack.create.copy_value', { label: i18n.t(`score_attack.create.${key}`) }) }));
      expect(writeText).toHaveBeenLastCalledWith(value);
    }
    writeText.mockRejectedValue(new Error('denied'));
    await user.click(screen.getByRole('button', { name: i18n.t('score_attack.create.copy_value', { label: i18n.t('score_attack.create.admin_token') }) }));
    expect(await screen.findByText(i18n.t('settings.logs.copy_failed'))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: i18n.t('common.close') }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
